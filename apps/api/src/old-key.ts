/**
 * POST /api/demo/try-old-key: a judge picks any address, and a key Continuum has
 * already replaced tries to send 1 HBAR from Atlas's vault to it. The vault
 * refuses on chain. The judge opens the reverted transaction on HashScan.
 *
 * The retired key's own account pays the fee. That fee is Atlas's, not Continuum's,
 * so this route never writes a payment record.
 */
import { createHash } from "node:crypto";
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
export const GLOBAL_CAP = 30;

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
  /** Live isRevoked(key), when the vault exposes it. Undefined when the read fails. */
  readRevoked?(key: Address): Promise<boolean | undefined>;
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

/** Salted hash of the client IP. The raw address is never stored. */
export function visitorKey(ip: string, salt: string): string {
  return createHash("sha256").update(`${salt}:${ip}`).digest("hex");
}

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * 0x + 40 hex, or a Hedera account id 0.0.N converted to its long-zero address.
 * Anything else is rejected.
 */
export function parseRecipient(raw: unknown): { ok: true; address: Address } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "to must be a 0x address or a 0.0.N account id" };
  const to = raw.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(to)) return { ok: true, address: to as Address };
  const account = /^0\.0\.(\d{1,10})$/.exec(to);
  if (account) {
    const n = BigInt(account[1]);
    return { ok: true, address: `0x${n.toString(16).padStart(40, "0")}` as Address };
  }
  return { ok: false, error: "to must be a 0x address (40 hex digits) or a 0.0.N account id" };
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
export function checkLimits(ip: string, salt: string, now = Date.now()): LimitDecision {
  const state = readOldKeyState();
  const today = utcDay(now);
  const countToday = state.day === today ? state.count : 0;
  const visitor = visitorKey(ip, salt);
  const mine = state.day === today ? state.visitors[visitor] : undefined;
  const mineToday = mine && mine.day === today ? mine.count : 0;
  const remainingToday = Math.max(0, PER_VISITOR_CAP - mineToday);

  if (countToday >= GLOBAL_CAP) {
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
  writeOldKeyState({ lastStart: now, day: today, count, visitors });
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

/** Test hook: the in-process lock does not survive a crashed handler. */
export function resetOldKeyLock(): void {
  running = false;
}

/** Test hook: drop persisted counts so one test does not spend another's budget. */
export function clearOldKeyState(): void {
  writeOldKeyState(emptyState());
  running = false;
}

function revertHex(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const e = err as { data?: unknown; cause?: { data?: unknown }; raw?: unknown };
  const data = e.data ?? e.cause?.data ?? e.raw;
  return typeof data === "string" && data.startsWith("0x") ? data : undefined;
}

function reasonFrom(errorMessage: string | null | undefined, fallbackHex?: string): string {
  const decoded = decodeVaultRevert(errorMessage) ?? decodeVaultRevert(fallbackHex);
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

  const now = deps.now?.() ?? Date.now();
  const salt = deps.salt ?? visitorSalt();
  const ip = clientIp(req);

  if (running) {
    res.status(429).json({ error: "A try is already in progress. Wait for it to finish.", remainingToday: checkLimits(ip, salt, now).remainingToday });
    return;
  }
  const limits = checkLimits(ip, salt, now);
  if (!limits.ok) {
    res.status(429).json({
      error: limits.error,
      retryAfterSeconds: limits.retryAfterSeconds,
      remainingToday: limits.remainingToday,
    });
    return;
  }

  running = true;
  let reserved = false;
  try {
    const keys = deps.listKeys();
    const liveExecutor = await deps.readExecutor();
    const chosen = chooseRetiredKey(keys, liveExecutor, loadAttestations());
    if (!chosen) {
      res.status(503).json({ error: "No replaced key is available right now." });
      return;
    }
    if (sameAddress(chosen.address, liveExecutor)) {
      console.error(`[old-key] refused to use ${chosen.address}: it is the vault's current executor`);
      res.status(500).json({ error: "Refused: the only candidate is the vault's current executor." });
      return;
    }

    const balance = await deps.keyBalanceTinybars(chosen.address);
    if (balance < MIN_KEY_BALANCE_TINYBARS) {
      res.status(503).json({ error: "no funded old key right now" });
      return;
    }

    let revoked: boolean | undefined;
    if (deps.readRevoked) {
      try {
        revoked = await deps.readRevoked(chosen.address as Address);
      } catch (e) {
        console.warn("[old-key] isRevoked read failed:", sanitize(e instanceof Error ? e.message : String(e)));
      }
    }

    const vaultBalanceBefore = await deps.vaultBalanceTinybars();

    let simulationReverted = false;
    let simulationHex: string | undefined;
    try {
      await deps.simulatePay(chosen.address as Address, parsed.address, TRY_AMOUNT_TINYBARS);
    } catch (e) {
      simulationReverted = true;
      simulationHex = revertHex(e);
    }
    if (!simulationReverted) {
      console.error(
        `[old-key] REFUSED TO SEND: eth_call of pay() from replaced key ${chosen.address} to ${parsed.address} succeeded. A replaced key was still accepted.`,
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
      hash = await deps.sendPay(chosen.address as Address, parsed.address, TRY_AMOUNT_TINYBARS);
    } catch (e) {
      // Nothing reached the network, so the try is not spent.
      releaseTry(ip, salt, now);
      reserved = false;
      throw e;
    }
    const mirror = await deps.confirmRevert(hash);
    if (mirror.result !== "CONTRACT_REVERT_EXECUTED") {
      console.error(`[old-key] mirror result for ${hash} is ${mirror.result}, not CONTRACT_REVERT_EXECUTED`);
      res.status(502).json({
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
      to: parsed.address,
      amountTinybars: TRY_AMOUNT_TINYBARS.toString(),
      tx: { hash, hashscanUrl: tx.url, status: "reverted" as const },
      revertReason: reasonFrom(mirror.errorMessage, simulationHex),
      vaultBalanceBefore: vaultBalanceBefore.toString(),
      vaultBalanceAfter: vaultBalanceAfter.toString(),
      remainingToday,
    });
  } catch (e) {
    if (reserved) releaseTry(ip, salt, now);
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[old-key] failed:", sanitize(msg));
    if (!res.headersSent) res.status(502).json({ error: "The try could not be completed. Nothing was confirmed." });
  } finally {
    running = false;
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
      const { readVaultState } = await import("@continuum/contracts");
      const state = await readVaultState(env.req("ATLAS_VAULT_ADDRESS") as Address);
      return state.executor;
    },
    async readRevoked(key) {
      const { hederaClient } = await import("./chain.ts");
      const client = await hederaClient();
      return client.readContract({
        address: env.req("ATLAS_VAULT_ADDRESS") as Address,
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
      const { getAccountInfo } = await import("./chain.ts");
      const info = await getAccountInfo(env.req("ATLAS_VAULT_ADDRESS"));
      return info.balanceTinybars;
    },
    async simulatePay(key, to, amountTinybars) {
      const chain = await import("./chain.ts");
      const client = await chain.hederaClient();
      await client.call({
        account: key,
        to: env.req("ATLAS_VAULT_ADDRESS") as Address,
        data: await chain.payCalldata(to, amountTinybars),
      });
    },
    async sendPay(key, to, amountTinybars) {
      const { createAtlasExecutorClient } = await import("./chain.ts");
      const client = await createAtlasExecutorClient(liveAtlas().executorKeyOf(key));
      const ref = await client.pay(
        env.req("ATLAS_VAULT_ADDRESS") as `0x${string}`,
        to,
        amountTinybars,
        "try the old key (expected revert)",
        { forceSend: true },
      );
      const hash = ref.evmHash ?? ref.id;
      if (!hash.startsWith("0x")) throw new Error("send did not return an EVM hash");
      return hash as Hex;
    },
    async confirmRevert(hash) {
      const { getContractResult } = await import("./chain.ts");
      const result = await getContractResult(hash);
      return { result: result.result, errorMessage: result.error_message, timestamp: result.timestamp };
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

/** The HTTP handler. Loads Atlas only when a request arrives. */
export async function tryOldKey(req: Request, res: Response): Promise<void> {
  const mod = (await import("@continuum/customer-agent")) as {
    atlas: { keyInventory: () => PublicKeyEntry[]; executorKeyOf: (a: `0x${string}`) => Hex };
  };
  atlasHolder = mod.atlas;
  await runOldKeyTry(req, res, liveOldKeyDeps());
}
