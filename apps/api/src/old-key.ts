/**
 * POST /api/demo/try-old-key: a judge picks any address, and a key Continuum has
 * already replaced tries to send 1 HBAR from Atlas's vault to it. The vault
 * refuses on chain. The judge opens the reverted transaction on HashScan.
 *
 * The retired key's own account pays the fee. That fee is Atlas's, not Continuum's,
 * so this route never writes a payment record.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Request, Response } from "express";
import {
  env,
  hashscanTxUrl,
  HEDERA_TESTNET,
  store,
  type RecoveryAttestation,
  type TxRef,
} from "@continuum/shared";
import { decodeVaultRevert, VAULT_ABI } from "@continuum/recovery";

/** 0x-prefixed hex. Declared locally so this file does not import viem. */
export type Hex = `0x${string}`;
export type Address = `0x${string}`;
import { sanitize } from "./jobs.ts";

/** 1 HBAR. Below the vault's per-transaction limit, so a revert is about the key or the recipient. */
export const TRY_AMOUNT_TINYBARS = HEDERA_TESTNET.tinybarsPerHbar;

/** The old key's account must hold at least this much, or the fee cannot be paid. */
export const MIN_KEY_BALANCE_TINYBARS = HEDERA_TESTNET.tinybarsPerHbar / 2n;

export const COOLDOWN_MS = 15_000;
export const PER_VISITOR_CAP = 3;
/** Hard ceiling. The live cap is the smaller of this and what the key can pay. */
export const GLOBAL_CAP = 30;
/** Tinybars counted per try when sizing the daily cap to the key's balance. */
export const FEE_PER_TRY_TINYBARS = (7n * HEDERA_TESTNET.tinybarsPerHbar) / 100n;
/** Left on the key so the last allowed try can still pay its fee. */
export const KEY_RESERVE_TINYBARS = HEDERA_TESTNET.tinybarsPerHbar / 2n;
/** How often one visitor bucket may reach the chain reads. */
export const READ_INTERVAL_MS = 15_000;
/** How many chain-read requests the route accepts per minute, all visitors. */
export const READS_PER_MINUTE = 10;
/** How long a refusal that did not send may be reused. */
export const ELIGIBILITY_TTL_MS = 60_000;

/**
 * Vaults this endpoint may call. The live Atlas vault is used only when it is
 * in this list. Edit the list in a reviewed commit when the vault is replaced.
 */
export const TRY_OLD_KEY_VAULTS = ["0xaa371836a5af0f049e32be72ddeb81a865610b4a"] as const;

/**
 * Extra vaults whose executor() must be checked before a key is used.
 * Deployments on disk are added at runtime. A read error on any of them refuses.
 */
export const KNOWN_VAULTS = [
  "0xaa371836a5af0f049e32be72ddeb81a865610b4a",
  "0x8eea840badea6049e5161079515c22669c5356a9",
  "0xfb5995f10ba5e4307e9a6b381cdd710573b9d439",
  "0x077128e0f8ac3c09e3a54352f9c86ab0446870c8",
  "0xd2ae0c51bd7643e1f362aacda1bbb90e07cfbefb",
  "0x9da0326f5c0daa304145a1ade110941b1365d64b",
] as const;

/**
 * Gas limit for the attempt. A NotExecutor revert on the pinned vault used
 * 30,661 gas (mirror node, 2026-12-05). 40,000 is that figure plus about 30%.
 * Hedera charges most of the limit, so the cap stays tight.
 */
export const TRY_GAS_LIMIT = 40_000n;

/** Fees these attempts may pay in one UTC day, in tinybars (3 HBAR). */
export const DAILY_FEE_CAP_TINYBARS = 3n * HEDERA_TESTNET.tinybarsPerHbar;
/** Counted when a sent attempt's fee cannot be read: 0.1 HBAR, above any measured attempt. */
const FEE_FALLBACK_TINYBARS = HEDERA_TESTNET.tinybarsPerHbar / 10n;

const STATE_ID = "old-key-try";
const SALT_ID = "old-key-try-salt";

export interface PublicKeyEntry {
  address: string;
  status: "active" | "retired" | "leaked";
  current: boolean;
}

export interface ChosenKey {
  address: string;
  /** ISO time the attestation that replaced this key was issued, when one is stored. */
  replacedAt?: string;
  attestationId?: string;
}

export interface OldKeyDeps {
  listKeys(): PublicKeyEntry[];
  /** Live vault executor(). Compared in lowercase; never the key we send with. */
  readExecutor(): Promise<string>;
  /** Live isRevoked(key) on the pinned vault. A throw or a false answer refuses. */
  readRevoked(key: Address): Promise<boolean>;
  /** executor() of one known vault. A throw refuses the attempt. */
  readExecutorOf(vault: Address): Promise<string>;
  /** Vaults whose executor() must be checked. Tests pass a short list. */
  knownVaults?: Address[];
  /** Mirror-node charged fee of an attempt, in tinybars. */
  chargedFeeTinybars?(hash: Hex): Promise<bigint>;
  /**
   * Optional override of the hard daily ceiling (30). The key's balance is a
   * separate check: one more try must still be payable.
   */
  dailyCap?: number;
  /** Tinybars one more try costs right now. Tests pass this; the live route reads gas price. */
  nextTryCostTinybars?: bigint;
  /** Test hook around the fee write. The live route uses recordFee. */
  writeFee?(tinybars: bigint, now: number): void;
  keyBalanceTinybars(address: string): Promise<bigint>;
  vaultBalanceTinybars(): Promise<bigint>;
  /**
   * eth_call the exact pay() the old key would send. Resolves on success.
   * Rejects (with revert data when the node returned it) when the call reverts.
   */
  simulatePay(key: Address, to: Address, amountTinybars: bigint): Promise<void>;
  /**
   * Send the same pay() with forceSend. The caller has already seen the simulation revert.
   * Returns the transaction hash. Must not record a Continuum payment.
   */
  sendPay(key: Address, to: Address, amountTinybars: bigint): Promise<Hex>;
  /**
   * Mirror-node confirmation. Must report CONTRACT_REVERT_EXECUTED before we call this a refusal.
   * errorMessage is the raw revert hex the decoder understands.
   */
  confirmRevert(hash: Hex): Promise<{ result: string; errorMessage?: string | null; timestamp?: string }>;
  now?: () => number;
  /** Salt for the visitor hash. Tests pass a fixed value; the route persists a random one. */
  salt?: string;
  /** Configured Atlas vault. Tests pass it; the route reads ATLAS_VAULT_ADDRESS. */
  vault?: string;
}

interface VisitorCount {
  day: string;
  count: number;
}

interface OldKeyState {
  lastStart: number;
  day: string;
  count: number;
  visitors: Record<string, VisitorCount>;
  /** Tinybars of fees these attempts paid on `day`, from the mirror node. */
  feesTinybars?: string;
}

function emptyState(): OldKeyState {
  return { lastStart: 0, day: "", count: 0, visitors: {} };
}

export function readOldKeyState(): OldKeyState {
  const stored = store.get<Partial<OldKeyState>>("kv", STATE_ID);
  if (!stored) return emptyState();
  return {
    lastStart: typeof stored.lastStart === "number" ? stored.lastStart : 0,
    day: typeof stored.day === "string" ? stored.day : "",
    count: typeof stored.count === "number" ? stored.count : 0,
    visitors: stored.visitors && typeof stored.visitors === "object" ? stored.visitors : {},
    feesTinybars: typeof stored.feesTinybars === "string" ? stored.feesTinybars : "0",
  };
}

function writeOldKeyState(state: OldKeyState): void {
  store.put("kv", STATE_ID, state);
}

/** One salted hash per process, persisted so a restart does not reshuffle visitor buckets. */
export function visitorSalt(): string {
  const existing = store.get<{ salt: string }>("kv", SALT_ID);
  if (existing?.salt) return existing.salt;
  const salt = createHash("sha256").update(`${Date.now()}:${Math.random()}`).digest("hex");
  store.put("kv", SALT_ID, { salt });
  return salt;
}

/**
 * The app sits behind a proxy. Express derives req.ip from X-Forwarded-For only
 * when trust proxy is set; the first hop is the client, later hops are proxies.
 */
export function clientIp(req: Request): string {
  const ip = req.ip || req.socket?.remoteAddress || "";
  return ip.replace(/^::ffff:/, "");
}

/**
 * What the visitor cap counts. IPv4 stays one address. IPv6 is the /64, so
 * addresses in one network prefix share one bucket. An IPv4-mapped address
 * is unwrapped first.
 */
export function visitorBucket(ip: string): string {
  const bare = ip.trim().toLowerCase().replace(/^::ffff:/, "");
  if (bare.includes(".")) return bare;
  const groups = expandIpv6(bare);
  if (!groups) return bare;
  return groups.slice(0, 4).join(":");
}

function expandIpv6(ip: string): string[] | undefined {
  const halves = ip.split("::");
  if (halves.length > 2) return undefined;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if ([...head, ...tail].some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return undefined;
  const missing = 8 - head.length - tail.length;
  if (missing < 0) return undefined;
  const groups = [...head, ...Array(missing).fill("0"), ...tail];
  if (groups.length !== 8) return undefined;
  return groups.map((g) => g.padStart(4, "0"));
}

/** Salted hash of the visitor bucket. The raw address is never stored. */
export function visitorKey(ip: string, salt: string): string {
  return createHash("sha256").update(`${salt}:${visitorBucket(ip)}`).digest("hex");
}

/**
 * Tries the key can still pay for. 0.07 HBAR per try, after a reserve, and
 * never above the hard ceiling.
 */
export function runwayCap(balanceTinybars: bigint, ceiling = GLOBAL_CAP): number {
  if (balanceTinybars <= KEY_RESERVE_TINYBARS) return 0;
  const affordable = Number((balanceTinybars - KEY_RESERVE_TINYBARS) / FEE_PER_TRY_TINYBARS);
  return Math.max(0, Math.min(ceiling, affordable));
}

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * 0x + 40 hex, or a Hedera account id 0.0.N converted to its long-zero address.
 * Anything else is rejected.
 */
/**
 * EIP-55 checksum. Keccak-256 of the lowercase hex, no 0x prefix.
 * The round function is the standard 24-round permutation.
 */
export function checksumAddress(address: string): Address {
  const hex = address.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(hex)) throw new Error("not an address");
  const digest = keccak256(Buffer.from(hex, "utf8"));
  let out = "0x";
  for (let i = 0; i < 40; i++) {
    out += Number(digest[i >> 1] >> ((1 - (i & 1)) * 4) & 0xf) >= 8 ? hex[i].toUpperCase() : hex[i];
  }
  return out as Address;
}

const KECCAK_RC = [
  1n, 0x8082n, 0x800000000000808an, 0x8000000080008000n, 0x808bn, 0x80000001n, 0x8000000080008081n,
  0x8000000000008009n, 0x8an, 0x88n, 0x80008009n, 0x8000000an, 0x8000808bn, 0x800000000000008bn,
  0x8000000000008089n, 0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n, 0x800an,
  0x800000008000000an, 0x8000000080008081n, 0x8000000000008080n, 0x80000001n, 0x8000000080008008n,
];
const KECCAK_ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];

function keccak256(data: Buffer): Buffer {
  const rate = 136;
  const s = new Array<bigint>(25).fill(0n);
  const padded = Buffer.alloc(Math.ceil((data.length + 1) / rate) * rate);
  data.copy(padded);
  padded[data.length] = 0x01;
  padded[padded.length - 1] |= 0x80;
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) s[i] ^= padded.readBigUInt64LE(off + i * 8);
    for (let round = 0; round < 24; round++) {
      const c = [0, 1, 2, 3, 4].map((x) => s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20]);
      for (let i = 0; i < 25; i++) s[i] ^= c[(i + 4) % 5] ^ rol(c[(i + 1) % 5], 1);
      const b = new Array<bigint>(25);
      for (let i = 0; i < 25; i++) {
        const x = i % 5;
        const y = (i - x) / 5;
        b[y + ((2 * x + 3 * y) % 5) * 5] = rol(s[i], KECCAK_ROT[i]);
      }
      for (let i = 0; i < 25; i++) {
        const x = i % 5;
        const y = (i - x) / 5;
        s[i] = b[i] ^ (~b[((x + 1) % 5) + y * 5] & b[((x + 2) % 5) + y * 5]);
      }
      s[0] ^= KECCAK_RC[round];
    }
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) out.writeBigUInt64LE(s[i], i * 8);
  return out;
}

function rol(x: bigint, n: number): bigint {
  const s = BigInt(n % 64);
  return s === 0n ? x : ((x << s) | (x >> (64n - s))) & 0xffffffffffffffffn;
}

/** Shape check only. The handler checksums a valid address before returning it. */
export function parseRecipient(raw: unknown): { ok: true; address: Address } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "to must be a 0x address or a 0.0.N account id" };
  const to = raw.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(to)) return { ok: true, address: to.toLowerCase() as Address };
  const account = /^0\.0\.(\d{1,10})$/.exec(to);
  if (account) return { ok: true, address: `0x${BigInt(account[1]).toString(16).padStart(40, "0")}` as Address };
  return { ok: false, error: "to must be a 0x address (40 hex digits) or a 0.0.N account id" };
}

/** The live Atlas vault, used only when it is in TRY_OLD_KEY_VAULTS. */
export function pinnedVault(configured: string | undefined, allowed: readonly string[] = TRY_OLD_KEY_VAULTS): Address | undefined {
  if (!configured || !/^0x[0-9a-fA-F]{40}$/.test(configured)) return undefined;
  const hit = allowed.find((v) => sameAddress(v, configured));
  return hit ? (hit.toLowerCase() as Address) : undefined;
}

/** Addresses named `vault` or `address` in packages star deployments JSON files. */
export function vaultsFromDeployments(root = env.repoRoot): string[] {
  const found: string[] = [];
  let packages: string[] = [];
  try {
    packages = readdirSync(join(root, "packages"));
  } catch {
    return found;
  }
  for (const pkg of packages) {
    let files: string[] = [];
    try {
      files = readdirSync(join(root, "packages", pkg, "deployments")).filter((f) => f.endsWith(".json"));
    } catch {
      continue;
    }
    for (const file of files) {
      try {
        const json = JSON.parse(readFileSync(join(root, "packages", pkg, "deployments", file), "utf8")) as unknown;
        collectVaultFields(json, found);
      } catch {
        // A deployment file that cannot be read still leaves the fixed list in place.
      }
    }
  }
  return found;
}

function collectVaultFields(value: unknown, out: string[]): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectVaultFields(item, out);
    return;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if ((key === "vault" || key === "address") && typeof child === "string" && /^0x[0-9a-fA-F]{40}$/.test(child)) {
      out.push(child.toLowerCase());
    } else {
      collectVaultFields(child, out);
    }
  }
}

/** Every vault whose current executor must not be the key we send with. */
export function vaultsToCheck(configured: string | undefined, fromDisk: readonly string[] = []): Address[] {
  const all = [...KNOWN_VAULTS, ...fromDisk, ...(configured ? [configured] : [])];
  const seen = new Set<string>();
  const out: Address[] = [];
  for (const raw of all) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) continue;
    const lower = raw.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(lower as Address);
  }
  return out;
}

export interface ExecutorCheck {
  ok: boolean;
  /** Set when a vault read failed. The caller must refuse. */
  error?: string;
  /** The vault whose executor() is this key, when one is. */
  executorOf?: string;
}

/**
 * Refuse a key that is executor() of any known vault. A read error on any
 * vault refuses too: a missing answer is not a clear answer.
 */
export async function keyIsExecutorSomewhere(
  key: string,
  vaults: readonly string[],
  readExecutor: (vault: string) => Promise<string>,
): Promise<ExecutorCheck> {
  for (const vault of vaults) {
    let executor: string;
    try {
      executor = await readExecutor(vault);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    if (sameAddress(executor, key)) return { ok: false, executorOf: vault };
  }
  return { ok: true };
}

/** Tinybars of fees already counted today. A new UTC day starts at zero. */
export function feesToday(now = Date.now()): bigint {
  const state = readOldKeyState();
  if (state.day !== utcDay(now)) return 0n;
  try {
    return BigInt(state.feesTinybars ?? "0");
  } catch {
    return 0n;
  }
}

/** True when another attempt would cross the daily fee cap. */
export function feeCapReached(now = Date.now(), cap = DAILY_FEE_CAP_TINYBARS): boolean {
  return feesToday(now) >= cap;
}

/** Add a mirror-node charged fee to today's total. Persisted with the other counts. */
export function recordFee(tinybars: bigint, now = Date.now()): bigint {
  const state = readOldKeyState();
  const today = utcDay(now);
  const prev = state.day === today ? feesToday(now) : 0n;
  const next = prev + tinybars;
  writeOldKeyState({
    ...state,
    day: today,
    count: state.day === today ? state.count : 0,
    visitors: state.day === today ? state.visitors : {},
    feesTinybars: next.toString(),
  });
  return next;
}

function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Most recently retired or leaked key whose address is not the vault's live executor.
 * "Most recent" is the attestation that names this key as previousExecutionAccount
 * with the latest issuedAt. Keys with no attestation keep their keystore order and
 * lose to any key that has one.
 */
export function chooseRetiredKey(
  keys: PublicKeyEntry[],
  liveExecutor: string,
  attestations: Pick<RecoveryAttestation, "previousExecutionAccount" | "issuedAt" | "attestationId">[],
): ChosenKey | undefined {
  const eligible = keys.filter(
    (k) => (k.status === "retired" || k.status === "leaked") && !sameAddress(k.address, liveExecutor),
  );
  if (eligible.length === 0) return undefined;

  const byAddress = new Map<string, { issuedAt: string; attestationId: string }>();
  const sorted = [...attestations].sort((a, b) => (a.issuedAt < b.issuedAt ? 1 : a.issuedAt > b.issuedAt ? -1 : 0));
  for (const att of sorted) {
    const addr = att.previousExecutionAccount.toLowerCase();
    if (!byAddress.has(addr)) byAddress.set(addr, { issuedAt: att.issuedAt, attestationId: att.attestationId });
  }

  const ranked = eligible.map((k, index) => {
    const att = byAddress.get(k.address.toLowerCase());
    return { key: k, index, replacedAt: att?.issuedAt, attestationId: att?.attestationId };
  });
  ranked.sort((a, b) => {
    if (a.replacedAt && b.replacedAt && a.replacedAt !== b.replacedAt) return a.replacedAt < b.replacedAt ? 1 : -1;
    if (a.replacedAt && !b.replacedAt) return -1;
    if (!a.replacedAt && b.replacedAt) return 1;
    return b.index - a.index;
  });
  const pick = ranked[0];
  return {
    address: pick.key.address,
    ...(pick.replacedAt ? { replacedAt: pick.replacedAt } : {}),
    ...(pick.attestationId ? { attestationId: pick.attestationId } : {}),
  };
}

function loadAttestations(): Pick<RecoveryAttestation, "previousExecutionAccount" | "issuedAt" | "attestationId">[] {
  return store.list<RecoveryAttestation>("attestation", { limit: 200 }).map((a) => ({
    previousExecutionAccount: a.previousExecutionAccount,
    issuedAt: a.issuedAt,
    attestationId: a.attestationId,
  }));
}

export interface LimitDecision {
  ok: boolean;
  status?: 429;
  error?: string;
  retryAfterSeconds?: number;
  /** Tries this visitor still has today, before this attempt. */
  remainingToday: number;
}

/**
 * One attempt at a time, 15s cooldown, 3 per visitor per UTC day, 30 per UTC day.
 * Counts live in the store, so a restart does not reset them. A refused attempt
 * does not consume a try.
 */
export function checkLimits(ip: string, salt: string, now = Date.now(), globalCap = GLOBAL_CAP): LimitDecision {
  const state = readOldKeyState();
  const today = utcDay(now);
  const countToday = state.day === today ? state.count : 0;
  const visitor = visitorKey(ip, salt);
  const mine = state.day === today ? state.visitors[visitor] : undefined;
  const mineToday = mine && mine.day === today ? mine.count : 0;
  const remainingToday = Math.max(0, PER_VISITOR_CAP - mineToday);

  if (countToday >= globalCap) {
    return {
      ok: false,
      status: 429,
      error: "Today's tries are used up. This resets at 00:00 UTC.",
      remainingToday,
    };
  }
  if (state.lastStart > 0 && now - state.lastStart < COOLDOWN_MS && countToday > 0) {
    const retryAfterSeconds = Math.ceil((state.lastStart + COOLDOWN_MS - now) / 1000);
    return {
      ok: false,
      status: 429,
      error: `One try at a time. Wait ${retryAfterSeconds}s and try again.`,
      retryAfterSeconds,
      remainingToday,
    };
  }
  if (mineToday >= PER_VISITOR_CAP) {
    return {
      ok: false,
      status: 429,
      error: "You have used your 3 tries for today. This resets at 00:00 UTC.",
      remainingToday: 0,
    };
  }
  return { ok: true, remainingToday };
}

/** Reserve a try. Call only after the limits pass and before anything is sent. */
export function reserveTry(ip: string, salt: string, now = Date.now()): number {
  const state = readOldKeyState();
  const today = utcDay(now);
  // A new UTC day starts from an empty book. Yesterday's rows must not carry over,
  // and yesterday's day must stay until this reservation actually happens.
  const carried = state.day === today ? state.visitors : {};
  const visitors: Record<string, VisitorCount> = {};
  for (const [key, value] of Object.entries(carried)) {
    if (value.day === today) visitors[key] = value;
  }
  const visitor = visitorKey(ip, salt);
  const mineToday = visitors[visitor]?.count ?? 0;
  visitors[visitor] = { day: today, count: mineToday + 1 };
  const count = (state.day === today ? state.count : 0) + 1;
  // Keep today's fee total: it is what the daily fee cap counts.
  const feesTinybars = state.day === today ? (state.feesTinybars ?? "0") : "0";
  writeOldKeyState({ lastStart: now, day: today, count, visitors, feesTinybars });
  return Math.max(0, PER_VISITOR_CAP - (mineToday + 1));
}

/** Give a reserved try back when we refused to send (simulation succeeded, or send never happened). */
export function releaseTry(ip: string, salt: string, now = Date.now()): void {
  const state = readOldKeyState();
  const today = utcDay(now);
  if (state.day !== today) return;
  const visitor = visitorKey(ip, salt);
  const mine = state.visitors[visitor];
  if (mine && mine.day === today && mine.count > 0) mine.count -= 1;
  writeOldKeyState({ ...state, lastStart: 0, count: Math.max(0, state.count - 1) });
}

let running = false;
const readTimes: number[] = [];
const bucketReadAt = new Map<string, number>();

export interface CachedEligibility {
  at: number;
  status: number;
  error: string;
}

const eligibilityCache = new Map<string, CachedEligibility>();

/** Test hook: drop the in-memory read throttle and eligibility cache. */
export function resetReadThrottle(): void {
  readTimes.length = 0;
  bucketReadAt.clear();
  eligibilityCache.clear();
}

/**
 * A request that is about to read the chain. One per 15s per visitor bucket,
 * and ten per minute overall. A refusal does not consume a try, so this is
 * what stops a burst of reads.
 */
export function noteChainRead(ip: string, salt: string, now = Date.now()): LimitDecision {
  const cutoff = now - 60_000;
  while (readTimes.length > 0 && readTimes[0] < cutoff) readTimes.shift();
  const bucket = visitorKey(ip, salt);
  const last = bucketReadAt.get(bucket) ?? 0;
  if (now - last < READ_INTERVAL_MS) {
    const retryAfterSeconds = Math.ceil((last + READ_INTERVAL_MS - now) / 1000);
    return {
      ok: false,
      status: 429,
      error: `Wait ${retryAfterSeconds}s before trying again.`,
      retryAfterSeconds,
      remainingToday: 0,
    };
  }
  if (readTimes.length >= READS_PER_MINUTE) {
    const retryAfterSeconds = Math.max(1, Math.ceil((readTimes[0] + 60_000 - now) / 1000));
    return {
      ok: false,
      status: 429,
      error: `Too many tries at once. Wait ${retryAfterSeconds}s.`,
      retryAfterSeconds,
      remainingToday: 0,
    };
  }
  readTimes.push(now);
  bucketReadAt.set(bucket, now);
  return { ok: true, remainingToday: 0 };
}

export function rememberEligibility(key: string, status: number, error: string, now = Date.now()): void {
  eligibilityCache.set(key.toLowerCase(), { at: now, status, error });
}

export function cachedEligibility(key: string, now = Date.now()): CachedEligibility | undefined {
  const hit = eligibilityCache.get(key.toLowerCase());
  if (!hit) return undefined;
  if (now - hit.at > ELIGIBILITY_TTL_MS) {
    eligibilityCache.delete(key.toLowerCase());
    return undefined;
  }
  return hit;
}

/** Test hook: the in-process lock does not survive a crashed handler. */
export function resetOldKeyLock(): void {
  running = false;
  resetReadThrottle();
}

/** Test hook: drop persisted counts so one test does not spend another's budget. */
export function clearOldKeyState(): void {
  writeOldKeyState(emptyState());
  running = false;
}

/** Count a sent attempt's fee, or the fallback when it cannot be read. Never throws. */
/**
 * Tinybars one more try costs: the gas limit times the current gas price,
 * converted from weibars. A read failure uses the measured fee so the check
 * still refuses a nearly empty key.
 */
async function nextTryCost(): Promise<bigint> {
  try {
    const { hederaClient } = await import("./chain.ts");
    const client = await hederaClient();
    const price = await client.getGasPrice();
    const weibars = TRY_GAS_LIMIT * price;
    return weibars / 10_000_000_000n;
  } catch (e) {
    console.error("[old-key] gas price unread, using the measured fee", e instanceof Error ? e.message : e);
    return FEE_PER_TRY_TINYBARS;
  }
}

async function countFee(deps: OldKeyDeps, hash: Hex, now: number): Promise<void> {
  let fee = FEE_FALLBACK_TINYBARS;
  try {
    if (deps.chargedFeeTinybars) fee = await deps.chargedFeeTinybars(hash);
  } catch (e) {
    console.error(`[old-key] fee read failed for ${hash}; counted ${FEE_FALLBACK_TINYBARS} tinybars`, e instanceof Error ? e.message : e);
  }
  try {
    if (deps.writeFee) deps.writeFee(fee, now);
    else recordFee(fee, now);
    if (feesToday(now) >= DAILY_FEE_CAP_TINYBARS) console.error(`[old-key] daily fee cap reached after ${hash}`);
  } catch (e) {
    console.error("[old-key] fee total was not stored", e instanceof Error ? e.message : e);
  }
}

/** Revert data from a viem error. viem nests it: CallExecutionError > ExecutionRevertedError > RpcRequestError.data. */
function revertHex(err: unknown): string | undefined {
  let cur: unknown = err;
  for (let depth = 0; depth < 8 && cur && typeof cur === "object"; depth++) {
    const e = cur as { data?: unknown; raw?: unknown; cause?: unknown };
    for (const data of [e.data, e.raw]) {
      if (typeof data === "string" && data.startsWith("0x")) return data;
    }
    cur = e.cause;
  }
  return undefined;
}

/** The reason the chain recorded. The simulation's reason is never reported as the result. */
function reasonFrom(errorMessage: string | null | undefined): string {
  const decoded = decodeVaultRevert(errorMessage);
  if (decoded) return decoded.errorName;
  if (errorMessage && /^0x[0-9a-fA-F]+$/.test(errorMessage)) return "the vault reverted";
  return errorMessage?.trim() || "the vault reverted";
}

export async function runOldKeyTry(req: Request, res: Response, deps: OldKeyDeps): Promise<void> {
  const parsed = parseRecipient(req.body?.to);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const to = checksumAddress(parsed.address);

  const vault = pinnedVault(deps.vault ?? env.opt("ATLAS_VAULT_ADDRESS"));
  if (!vault) {
    res.status(503).json({ error: "not enabled for this vault" });
    return;
  }

  const now = deps.now?.() ?? Date.now();
  const salt = deps.salt ?? visitorSalt();
  const ip = clientIp(req);

  if (feeCapReached(now)) {
    res.status(429).json({ error: "Today's fee budget for these tries is used up. This resets at 00:00 UTC." });
    return;
  }
  if (running) {
    res.status(429).json({ error: "A try is already in progress. Wait for it to finish.", remainingToday: checkLimits(ip, salt, now).remainingToday });
    return;
  }
  const limits = checkLimits(ip, salt, now, deps.dailyCap ?? GLOBAL_CAP);
  if (!limits.ok) {
    res.status(429).json({
      error: limits.error,
      retryAfterSeconds: limits.retryAfterSeconds,
      remainingToday: limits.remainingToday,
    });
    return;
  }

  const reads = noteChainRead(ip, salt, now);
  if (!reads.ok) {
    res.status(429).json({ error: reads.error, retryAfterSeconds: reads.retryAfterSeconds, remainingToday: limits.remainingToday });
    return;
  }

  running = true;
  let reserved = false;
  let sentHash: Hex | undefined;
  try {
    const keys = deps.listKeys();
    const liveExecutor = await deps.readExecutor();
    const chosen = chooseRetiredKey(keys, liveExecutor, loadAttestations());
    if (!chosen) {
      res.status(503).json({ error: "No replaced key is available right now." });
      return;
    }
    const cached = cachedEligibility(chosen.address, now);
    if (cached) {
      res.status(cached.status).json({ error: cached.error });
      return;
    }
    if (sameAddress(chosen.address, liveExecutor)) {
      console.error(`[old-key] refused to use ${chosen.address}: it is the vault's current executor`);
      res.status(500).json({ error: "Refused: the only candidate is the vault's current executor." });
      return;
    }

    const vaults = deps.knownVaults ?? vaultsToCheck(vault, vaultsFromDeployments());
    const check = await keyIsExecutorSomewhere(chosen.address, vaults, (v) => deps.readExecutorOf(v as Address));
    if (!check.ok) {
      const why = check.executorOf ? `it is executor of ${check.executorOf}` : "a vault read failed";
      console.error(`[old-key] refused ${chosen.address}: ${why}`);
      const error = "This key is not eligible. Nothing was sent.";
      rememberEligibility(chosen.address, 503, error, now);
      res.status(503).json({ error });
      return;
    }

    let revoked = false;
    try {
      revoked = await deps.readRevoked(chosen.address as Address);
    } catch (e) {
      console.error("[old-key] isRevoked read failed:", sanitize(e instanceof Error ? e.message : String(e)));
      res.status(503).json({ error: "This key is not eligible. Nothing was sent." });
      return;
    }
    if (!revoked) {
      console.error(`[old-key] refused ${chosen.address}: isRevoked is false on the pinned vault`);
      const error = "This key is not eligible. Nothing was sent.";
      rememberEligibility(chosen.address, 503, error, now);
      res.status(503).json({ error });
      return;
    }

    const balance = await deps.keyBalanceTinybars(chosen.address);
    if (balance < MIN_KEY_BALANCE_TINYBARS) {
      const error = "no funded old key right now";
      rememberEligibility(chosen.address, 503, error, now);
      res.status(503).json({ error });
      return;
    }
    // One more try must be payable from the live balance. The 30/day ceiling
    // is its own check above and does not shrink as the balance falls.
    const nextCost = deps.nextTryCostTinybars ?? (await nextTryCost());
    if (balance < nextCost + KEY_RESERVE_TINYBARS) {
      res.status(503).json({ error: "no funded old key right now" });
      return;
    }

    const vaultBalanceBefore = await deps.vaultBalanceTinybars();

    let simulationReverted = false;
    let simulationHex: string | undefined;
    try {
      await deps.simulatePay(chosen.address as Address, to, TRY_AMOUNT_TINYBARS);
    } catch (e) {
      simulationReverted = true;
      simulationHex = revertHex(e);
    }
    // Only the vault's own refusal of this key counts. A transport error, out of gas or a
    // revert for another reason is not evidence the vault refuses the key: send nothing.
    const simulated = simulationReverted ? decodeVaultRevert(simulationHex)?.errorName : undefined;
    if (simulationReverted && simulated !== "NotExecutor") {
      console.error(`[old-key] not sending: simulation did not revert with NotExecutor (${simulated ?? "no vault error decoded"})`);
      const error = "Could not confirm in advance that the vault refuses this key, so nothing was sent. Try again later.";
      rememberEligibility(chosen.address, 503, error, now);
      res.status(503).json({ error });
      return;
    }
    if (!simulationReverted) {
      console.error(
        `[old-key] REFUSED TO SEND: eth_call of pay() from replaced key ${chosen.address} to ${to} succeeded. A replaced key was still accepted.`,
      );
      res.status(500).json({
        error: "Refused to send: a replaced key was still accepted by the vault. Nothing was sent.",
        keyAddress: chosen.address,
      });
      return;
    }

    const remainingToday = reserveTry(ip, salt, now);
    reserved = true;

    let hash: Hex;
    try {
      // Returns once the transaction is submitted; confirmRevert below waits for it.
      hash = await deps.sendPay(chosen.address as Address, to, TRY_AMOUNT_TINYBARS);
      sentHash = hash;
    } catch (e) {
      // The visitor gets the try back, but the fee budget counts the fallback: a lost
      // response can hide a transaction that did reach the network.
      releaseTry(ip, salt, now);
      reserved = false;
      recordFee(FEE_FALLBACK_TINYBARS, now);
      throw e;
    }
    // Sent: the try is spent whatever happens next. The fee is counted in finally.
    reserved = false;
    const mirror = await deps.confirmRevert(hash);
    if (mirror.result !== "CONTRACT_REVERT_EXECUTED") {
      console.error(`[old-key] mirror result for ${hash} is ${mirror.result}, not CONTRACT_REVERT_EXECUTED`);
      res.status(503).json({
        error: `The mirror node has not confirmed a revert (result ${mirror.result || "unknown"}).`,
        tx: { hash, hashscanUrl: hashscanTxUrl(hash) },
        remainingToday,
      });
      return;
    }


    const vaultBalanceAfter = await deps.vaultBalanceTinybars();
    const tx: TxRef = {
      network: "hedera-testnet",
      id: hash,
      evmHash: hash,
      url: hashscanTxUrl(hash),
      status: "reverted",
      description: "replaced key tried to pay from the vault",
      ...(mirror.timestamp ? { consensusTimestamp: mirror.timestamp } : {}),
    };
    res.json({
      keyAddress: chosen.address,
      ...(chosen.replacedAt ? { replacedAt: chosen.replacedAt } : {}),
      ...(chosen.attestationId ? { attestationId: chosen.attestationId } : {}),
      ...(revoked !== undefined ? { revoked } : {}),
      to,
      amountTinybars: TRY_AMOUNT_TINYBARS.toString(),
      tx: { hash, hashscanUrl: tx.url, status: "reverted" as const },
      revertReason: reasonFrom(mirror.errorMessage),
      vaultBalanceBefore: vaultBalanceBefore.toString(),
      vaultBalanceAfter: vaultBalanceAfter.toString(),
      remainingToday,
    });
  } catch (e) {
    if (reserved) releaseTry(ip, salt, now);
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[old-key] failed:", sanitize(msg));
    if (!res.headersSent) {
      res.status(503).json({
        error: "The try could not be completed. Nothing was confirmed.",
        ...(sentHash ? { tx: { hash: sentHash, hashscanUrl: hashscanTxUrl(sentHash) } } : {}),
      });
    }
  } finally {
    try {
      if (sentHash) await countFee(deps, sentHash, now);
    } finally {
      running = false;
    }
  }
}

/** Live wiring. Imported only by the route, never by the unit tests. */
export function liveOldKeyDeps(): OldKeyDeps {
  return {
    listKeys() {
      // Loaded lazily so unit tests never open the keystore.
      return liveAtlas().keyInventory();
    },
    async readExecutor() {
      const vault = pinnedVault(env.opt("ATLAS_VAULT_ADDRESS"));
      if (!vault) throw new Error("not enabled for this vault");
      return this.readExecutorOf(vault);
    },
    async readExecutorOf(vault) {
      const { hederaClient } = await import("./chain.ts");
      const client = await hederaClient();
      const executor = await client.readContract({
        address: vault,
        abi: VAULT_ABI,
        functionName: "executor",
        args: [],
      });
      return String(executor);
    },
    async readRevoked(key) {
      const vault = pinnedVault(env.opt("ATLAS_VAULT_ADDRESS"));
      if (!vault) throw new Error("not enabled for this vault");
      const { hederaClient } = await import("./chain.ts");
      const client = await hederaClient();
      return client.readContract({
        address: vault,
        abi: VAULT_ABI,
        functionName: "isRevoked",
        args: [key],
      });
    },
    async keyBalanceTinybars(address) {
      const { getAccountInfo } = await import("./chain.ts");
      const info = await getAccountInfo(address);
      return info.balanceTinybars;
    },
    async vaultBalanceTinybars() {
      const vault = pinnedVault(env.opt("ATLAS_VAULT_ADDRESS"));
      if (!vault) throw new Error("not enabled for this vault");
      const { getAccountInfo } = await import("./chain.ts");
      const info = await getAccountInfo(vault);
      return info.balanceTinybars;
    },
    async simulatePay(key, to, amountTinybars) {
      const vault = pinnedVault(env.opt("ATLAS_VAULT_ADDRESS"));
      if (!vault) throw new Error("not enabled for this vault");
      const chain = await import("./chain.ts");
      const client = await chain.hederaClient();
      await client.call({
        account: key,
        to: vault,
        data: await chain.payCalldata(to, amountTinybars),
        gas: TRY_GAS_LIMIT,
      });
    },
    async sendPay(key, to, amountTinybars) {
      const vault = pinnedVault(env.opt("ATLAS_VAULT_ADDRESS"));
      if (!vault) throw new Error("not enabled for this vault");
      const { sendPay } = await import("./chain.ts");
      return sendPay({
        privateKey: liveAtlas().executorKeyOf(key),
        vault,
        to,
        amountTinybars,
        gas: TRY_GAS_LIMIT,
      });
    },
    async confirmRevert(hash) {
      const { getContractResult, waitForReceipt } = await import("./chain.ts");
      await waitForReceipt(hash);
      const result = await getContractResult(hash);
      return { result: result.result, errorMessage: result.error_message, timestamp: result.timestamp };
    },
    async chargedFeeTinybars(hash) {
      const { chargedFeeOf } = await import("./chain.ts");
      return chargedFeeOf(hash);
    },
  };
}

function liveAtlas(): { keyInventory: () => PublicKeyEntry[]; executorKeyOf: (a: `0x${string}`) => Hex } {
  // Synchronous inventory: the keystore reads a local file. The dynamic import is async,
  // so the route uses the already-loaded module via a cached require-style holder.
  if (!atlasHolder) throw new Error("atlas module not loaded");
  return atlasHolder;
}

let atlasHolder: { keyInventory: () => PublicKeyEntry[]; executorKeyOf: (a: `0x${string}`) => Hex } | undefined;

/** Test hook: replace the Atlas import so a throw can be checked without the process exiting. */
export function setAtlasLoader(loader: () => Promise<{ keyInventory: () => PublicKeyEntry[]; executorKeyOf: (a: Hex) => Hex }>): void {
  atlasLoader = loader;
}

let atlasLoader: () => Promise<{ keyInventory: () => PublicKeyEntry[]; executorKeyOf: (a: Hex) => Hex }> = async () => {
  const mod = (await import("@continuum/customer-agent")) as {
    atlas: { keyInventory: () => PublicKeyEntry[]; executorKeyOf: (a: Hex) => Hex };
  };
  return mod.atlas;
};

/** The HTTP handler. Loads Atlas only when a request arrives. A throw answers 503. */
export async function tryOldKey(req: Request, res: Response): Promise<void> {
  try {
    atlasHolder = await atlasLoader();
    await runOldKeyTry(req, res, liveOldKeyDeps());
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[old-key] handler failed:", sanitize(msg));
    if (!res.headersSent) res.status(503).json({ error: "The try is not available right now." });
  }
}

const OLD_KEY_PATH = "/api/demo/try-old-key";

/** Lowercase, no trailing slash. Express itself is loose about both. */
export function normalisePath(path: string): string {
  const noQuery = path.split("?")[0] ?? path;
  return noQuery.toLowerCase().replace(/\/+$/, "") || "/";
}

export function isOldKeyPath(path: string): boolean {
  return normalisePath(path) === OLD_KEY_PATH;
}

/** Origins allowed to call the old-key route from a browser. */
export function oldKeyOrigins(envName = process.env.NODE_ENV): string[] {
  const origins = new Set<string>();
  const pub = env.opt("PUBLIC_WEB_ORIGIN");
  if (pub) origins.add(pub.replace(/\/$/, ""));
  const api = env.publicApiBase();
  if (api) origins.add(api.replace(/\/$/, ""));
  if (envName !== "production" || env.opt("OLD_KEY_ALLOW_LOCAL") === "1") {
    origins.add("http://127.0.0.1:3790");
    origins.add("http://localhost:3790");
  }
  return [...origins];
}

/**
 * One CORS decision for the whole app. The old-key route allows only its own
 * origins. Every other route reflects the request origin. The path is
 * normalised first, so a trailing slash or different case still takes the
 * tight list.
 */
export function corsFor(path: string, origin: string | undefined, envName = process.env.NODE_ENV): boolean {
  if (!isOldKeyPath(path)) return true;
  if (!origin) return true;
  return oldKeyOrigins(envName).includes(origin.replace(/\/$/, ""));
}
