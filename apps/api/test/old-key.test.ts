/**
 * Old-key demo. Every chain call is a fake: these tests never sign or send.
 * The store is a throwaway SQLite file, so the shared data/continuum.db is untouched.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { store, type RecoveryAttestation } from "@continuum/shared";
import {
  checkLimits,
  chooseRetiredKey,
  clientIp,
  GLOBAL_CAP,
  MIN_KEY_BALANCE_TINYBARS,
  parseRecipient,
  PER_VISITOR_CAP,
  checksumAddress,
  clearOldKeyState,
  DAILY_FEE_CAP_TINYBARS,
  feeCapReached,
  feesToday,
  readOldKeyState,
  recordFee,
  releaseTry,
  reserveTry,
  resetOldKeyLock,
  runOldKeyTry,
  TRY_AMOUNT_TINYBARS,
  noteChainRead,
  corsFor,
  isOldKeyPath,
  oldKeyOrigins,
  resetReadThrottle,
  setAtlasLoader,
  runwayCap,
  tryOldKey,
  visitorBucket,
  visitorKey,
  type OldKeyDeps,
  type PublicKeyEntry,
} from "../src/old-key.ts";

/** Selector of the vault's NotExecutor error. Same bytes decodeErrorResult returns. */
const NOT_EXECUTOR = "0xc32d1d76";
const ACTIVE = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const RETIRED_OLD = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const RETIRED_NEW = "0xcccccccccccccccccccccccccccccccccccccccc";
const LIVE = "0xdddddddddddddddddddddddddddddddddddddddd";
const RECIPIENT = "0x1111111111111111111111111111111111111111";
const SALT = "test-salt";
const HASH = "0xabc123abc123abc123abc123abc123abc123abc123abc123abc123abc123ab12";
let clock = 0;

process.env.CONTINUUM_DB = join(mkdtempSync(join(tmpdir(), "old-key-")), "test.db");

function fakeReq(body: unknown, ip = "203.0.113.8"): Parameters<typeof runOldKeyTry>[0] {
  return {
    body,
    ip,
    socket: { remoteAddress: ip },
  } as unknown as Parameters<typeof runOldKeyTry>[0];
}

function fakeRes() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    headersSent: false,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      this.headersSent = true;
      return this;
    },
  };
  return res;
}

interface Script {
  keys?: PublicKeyEntry[];
  executor?: string;
  revoked?: boolean | undefined;
  balance?: bigint;
  vaultBefore?: bigint;
  vaultAfter?: bigint;
  /** "revert" throws with NotExecutor data. "ok" resolves. */
  simulation?: "revert" | "ok" | "transport" | "nested";
  executorOf?: string;
  knownVaults?: `0x${string}`[];
  nextCost?: bigint;
  readExecutorOf?: (vault: string) => Promise<string>;
  send?: () => Promise<`0x${string}`>;
  mirror?: { result: string; errorMessage?: string | null };
}

function deps(script: Script = {}): OldKeyDeps & { sent: number } {
  const sent = { n: 0 };
  return {
    get sent() {
      return sent.n;
    },
    listKeys: () =>
      script.keys ?? [
        { address: ACTIVE, status: "active", current: true },
        { address: RETIRED_OLD, status: "retired", current: false },
        { address: RETIRED_NEW, status: "leaked", current: false },
      ],
    readExecutor: async () => script.executor ?? LIVE,
    readExecutorOf: script.readExecutorOf ?? (async () => script.executorOf ?? "0x0000000000000000000000000000000000000001"),
    readRevoked: async () => script.revoked ?? true,
    knownVaults: script.knownVaults ?? ["0xaa371836a5af0f049e32be72ddeb81a865610b4a"],
    nextTryCostTinybars: script.nextCost ?? 0n,
    vault: "0xaa371836a5af0f049e32be72ddeb81a865610b4a",
    keyBalanceTinybars: async () => script.balance ?? MIN_KEY_BALANCE_TINYBARS,
    vaultBalanceTinybars: async () => {
      sent.n; // read twice: before, then after
      return calls.vaultReads++ === 0 ? (script.vaultBefore ?? 40n * 100_000_000n) : (script.vaultAfter ?? 40n * 100_000_000n);
    },
    simulatePay: async () => {
      if (script.simulation === "ok") return;
      if (script.simulation === "transport") throw new Error("fetch failed");
      if (script.simulation === "nested") {
        // The shape viem gives on hashio: the revert data sits two causes down.
        const rpc = Object.assign(new Error("RpcRequestError"), { data: NOT_EXECUTOR, code: 3 });
        const reverted = Object.assign(new Error("ExecutionRevertedError"), { cause: rpc });
        throw Object.assign(new Error("CallExecutionError"), { cause: reverted });
      }
      const err = new Error("execution reverted") as Error & { data?: string };
      err.data = NOT_EXECUTOR;
      throw err;
    },
    sendPay: async () => {
      sent.n += 1;
      if (script.send) return script.send();
      return HASH;
    },
    confirmRevert: async () => script.mirror ?? { result: "CONTRACT_REVERT_EXECUTED", errorMessage: NOT_EXECUTOR, timestamp: "1.0" },
    // Unique per call so the 15s read throttle does not collide, and under a
    // minute so a run near midnight UTC stays on one day.
    now: () => {
      clock += 20_000;
      return Date.parse("2026-12-05T12:00:00.000Z") + clock;
    },
    salt: SALT,
  };
}

const calls = { vaultReads: 0 };

function freshDeps(script: Script = {}): OldKeyDeps & { sent: number } {
  clearOldKeyState();
  resetReadThrottle();
  let reads = 0;
  const d = deps(script);
  d.vaultBalanceTinybars = async () => {
    const before = script.vaultBefore ?? 40n * 100_000_000n;
    const after = script.vaultAfter ?? before;
    return reads++ === 0 ? before : after;
  };
  return d;
}

test("key choice skips the active key and the live executor", () => {
  const keys: PublicKeyEntry[] = [
    { address: ACTIVE, status: "active", current: true },
    { address: RETIRED_OLD, status: "retired", current: false },
    { address: RETIRED_NEW, status: "leaked", current: false },
    { address: LIVE, status: "retired", current: false },
  ];
  const atts = [
    { previousExecutionAccount: RETIRED_OLD as `0x${string}`, issuedAt: "2026-12-01T00:00:00.000Z", attestationId: "att_old" },
    { previousExecutionAccount: RETIRED_NEW as `0x${string}`, issuedAt: "2026-12-04T00:00:00.000Z", attestationId: "att_new" },
    { previousExecutionAccount: LIVE as `0x${string}`, issuedAt: "2026-12-05T00:00:00.000Z", attestationId: "att_live" },
  ];
  const chosen = chooseRetiredKey(keys, LIVE, atts);
  assert.equal(chosen?.address, RETIRED_NEW);
  assert.equal(chosen?.attestationId, "att_new");
  assert.equal(chosen?.replacedAt, "2026-12-04T00:00:00.000Z");
  assert.notEqual(chosen?.address.toLowerCase(), ACTIVE.toLowerCase());
  assert.notEqual(chosen?.address.toLowerCase(), LIVE.toLowerCase());
});

test("key choice never returns the live executor even if it is the only retired key", () => {
  const keys: PublicKeyEntry[] = [
    { address: ACTIVE, status: "active", current: true },
    { address: LIVE, status: "leaked", current: false },
  ];
  assert.equal(chooseRetiredKey(keys, LIVE, []), undefined);
});

test("recipient validation accepts 0x and 0.0.N, rejects the rest", () => {
  assert.equal(parseRecipient(RECIPIENT).ok, true);
  const account = parseRecipient("0.0.12345");
  assert.equal(account.ok, true);
  if (account.ok) assert.equal(account.address, "0x0000000000000000000000000000000000003039");
  assert.equal(parseRecipient("0.0.0").ok, true);
  assert.equal(parseRecipient("not-an-address").ok, false);
  assert.equal(parseRecipient("0x1234").ok, false);
  assert.equal(parseRecipient("0.0.x").ok, false);
  assert.equal(parseRecipient("1.2.3").ok, false);
  assert.equal(parseRecipient("").ok, false);
  assert.equal(parseRecipient(123).ok, false);
  assert.equal(parseRecipient("0x" + "ab".repeat(20) + "cd").ok, false);
});

test("a successful simulation is never sent", async () => {
  resetOldKeyLock();
  const d = freshDeps({ simulation: "ok" });
  const res = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), res as never, d);
  assert.equal(res.statusCode, 500);
  assert.equal(d.sent, 0);
  assert.match(String((res.body as { error: string }).error), /still accepted/);
  assert.equal(readOldKeyState().count, 0);
});

test("a low balance returns 503 and sends nothing", async () => {
  resetOldKeyLock();
  const d = freshDeps({ balance: MIN_KEY_BALANCE_TINYBARS - 1n });
  const res = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), res as never, d);
  assert.equal(res.statusCode, 503);
  assert.equal((res.body as { error: string }).error, "no funded old key right now");
  assert.equal(d.sent, 0);
});

test("a reverted simulation is sent, confirmed on the mirror, and decoded", async () => {
  resetOldKeyLock();
  store.put("attestation", "att_new", {
    attestationId: "att_new",
    previousExecutionAccount: RETIRED_NEW,
    issuedAt: "2026-12-04T12:00:00.000Z",
  } as RecoveryAttestation);
  const d = freshDeps({ revoked: true, vaultBefore: 4_000_000_000n, vaultAfter: 4_000_000_000n });
  const res = fakeRes();
  await runOldKeyTry(fakeReq({ to: "0.0.42" }), res as never, d);
  assert.equal(res.statusCode, 200);
  assert.equal(d.sent, 1);
  const body = res.body as {
    keyAddress: string;
    replacedAt: string;
    attestationId: string;
    revoked: boolean;
    to: string;
    amountTinybars: string;
    tx: { hash: string; hashscanUrl: string; status: string };
    revertReason: string;
    vaultBalanceBefore: string;
    vaultBalanceAfter: string;
    remainingToday: number;
  };
  assert.equal(body.keyAddress, RETIRED_NEW);
  assert.equal(body.attestationId, "att_new");
  assert.equal(body.replacedAt, "2026-12-04T12:00:00.000Z");
  assert.equal(body.revoked, true);
  assert.equal(body.to, checksumAddress("0x000000000000000000000000000000000000002a"));
  assert.equal(body.amountTinybars, TRY_AMOUNT_TINYBARS.toString());
  assert.equal(body.tx.hash, HASH);
  assert.match(body.tx.hashscanUrl, /hashscan\.io\/testnet\/transaction\//);
  assert.equal(body.tx.status, "reverted");
  assert.equal(body.revertReason, "NotExecutor");
  assert.equal(body.vaultBalanceBefore, body.vaultBalanceAfter);
  assert.equal(body.remainingToday, PER_VISITOR_CAP - 1);
});

test("limits: cooldown, per visitor, and the daily cap", () => {
  clearOldKeyState();
  const ip = "198.51.100.9";
  const salt = "limits";
  const t0 = Date.parse("2026-12-05T10:00:00.000Z");
  // Isolate this visitor from the earlier tests by using a fresh salt and a cleared window.
  const first = checkLimits(ip, salt, t0);
  assert.equal(first.ok, true);
  reserveTry(ip, salt, t0);

  const cooling = checkLimits(ip, salt, t0 + 1000);
  assert.equal(cooling.ok, false);
  assert.equal(cooling.status, 429);
  assert.ok((cooling.retryAfterSeconds ?? 0) > 0);

  const later = checkLimits(ip, salt, t0 + 16_000);
  assert.equal(later.ok, true);
  reserveTry(ip, salt, t0 + 16_000);
  reserveTry(ip, salt, t0 + 40_000);
  const capped = checkLimits(ip, salt, t0 + 60_000);
  assert.equal(capped.ok, false);
  assert.match(capped.error ?? "", /3 tries/);
  assert.equal(capped.remainingToday, 0);

  releaseTry(ip, salt, t0 + 60_000);
  const afterRelease = checkLimits(ip, salt, t0 + 80_000);
  assert.equal(afterRelease.ok, true);
});

test("the global daily cap is 30 and a new UTC day resets it", { concurrency: false }, () => {
  clearOldKeyState();
  const salt = "global";
  const day = Date.parse("2026-12-03T12:00:00.000Z");
  for (let i = 0; i < GLOBAL_CAP; i++) reserveTry(`10.0.0.${i}`, salt, day);
  const blocked = checkLimits("10.1.1.1", salt, day + 60_000);
  assert.equal(blocked.ok, false);
  assert.match(blocked.error ?? "", /used up/);

  const nextDay = checkLimits("10.9.9.9", salt, Date.parse("2026-12-04T00:00:01.000Z"));
  assert.equal(nextDay.ok, true);
  assert.equal(nextDay.remainingToday, PER_VISITOR_CAP);
});

test("the visitor key is a salted hash and the raw IP is not stored", { concurrency: false }, () => {
  clearOldKeyState();
  const ip = "203.0.113.50";
  const key = visitorKey(ip, SALT);
  assert.equal(key.length, 64);
  assert.equal(key.includes(ip), false);
  assert.notEqual(visitorKey(ip, SALT), visitorKey(ip, "other-salt"));
  reserveTry(ip, SALT, Date.parse("2026-12-02T00:00:00.000Z"));
  const stored = JSON.stringify(readOldKeyState());
  assert.equal(stored.includes(ip), false);
  assert.equal(stored.includes(key), true);
  clearOldKeyState();
});

test("client IP comes from req.ip, which Express fills from X-Forwarded-For", () => {
  const req = fakeReq({}, "2001:db8::1");
  assert.equal(clientIp(req), "2001:db8::1");
  const v4 = { ip: "::ffff:198.51.100.20", socket: { remoteAddress: "127.0.0.1" } } as unknown as Parameters<typeof clientIp>[0];
  assert.equal(clientIp(v4), "198.51.100.20");
});

test("an old-key try writes no payment record", async () => {
  resetOldKeyLock();
  const before = store.list("payment").length;
  const d = freshDeps();
  const res = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }, "203.0.113.77"), res as never, d);
  assert.equal(res.statusCode, 200);
  assert.equal(store.list("payment").length, before);
});

const PINNED = "0xaa371836a5af0f049e32be72ddeb81a865610b4a";
const OLDER = "0x077128e0f8ac3c09e3a54352f9c86ab0446870c8";

test("a vault outside the pinned list is refused and nothing is sent", async () => {
  const d = freshDeps();
  d.vault = "0x1111111111111111111111111111111111111111";
  const res = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), res as never, d);
  assert.equal(res.statusCode, 503);
  assert.equal((res.body as { error: string }).error, "not enabled for this vault");
  assert.equal(d.sent, 0);
});

test("a key that is executor of an older vault is refused", async () => {
  const d = freshDeps({
    knownVaults: [PINNED, OLDER],
    readExecutorOf: async (vault) => (vault.toLowerCase() === OLDER ? RETIRED_NEW : LIVE),
  });
  const res = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), res as never, d);
  assert.equal(res.statusCode, 503);
  assert.equal(d.sent, 0);
});

test("a vault read error refuses the attempt", async () => {
  const d = freshDeps({
    knownVaults: [PINNED, OLDER],
    readExecutorOf: async (vault) => {
      if (vault.toLowerCase() === OLDER) throw new Error("rpc down");
      return LIVE;
    },
  });
  const res = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), res as never, d);
  assert.equal(res.statusCode, 503);
  assert.equal(d.sent, 0);
});

test("isRevoked false refuses, and a failed isRevoked read refuses", async () => {
  const notRevoked = freshDeps({ revoked: false });
  const res = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), res as never, notRevoked);
  assert.equal(res.statusCode, 503);
  assert.equal(notRevoked.sent, 0);

  const failed = freshDeps();
  failed.readRevoked = async () => {
    throw new Error("rpc down");
  };
  const res2 = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), res2 as never, failed);
  assert.equal(res2.statusCode, 503);
  assert.equal(failed.sent, 0);
});

test("the daily fee cap refuses before anything is sent", async () => {
  const d = freshDeps();
  recordFee(DAILY_FEE_CAP_TINYBARS, Date.parse("2026-12-05T08:00:00.000Z"));
  d.now = () => Date.parse("2026-12-05T09:00:00.000Z");
  const res = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), res as never, d);
  assert.equal(res.statusCode, 429);
  assert.match((res.body as { error: string }).error, /fee budget/);
  assert.equal(d.sent, 0);
  clearOldKeyState();
});

test("a charged fee is added to today's total and a new day starts at zero", () => {
  clearOldKeyState();
  const day = Date.parse("2026-12-05T08:00:00.000Z");
  recordFee(1_000_000n, day);
  recordFee(2_000_000n, day);
  assert.equal(feesToday(day), 3_000_000n);
  assert.equal(feeCapReached(day), false);
  const next = Date.parse("2026-12-06T00:00:01.000Z");
  assert.equal(feesToday(next), 0n);
  assert.equal(feeCapReached(next), false);
});

test("the response address is checksummed, not the raw input", async () => {
  const d = freshDeps();
  const res = fakeRes();
  const raw = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
  await runOldKeyTry(fakeReq({ to: raw }), res as never, d);
  assert.equal(res.statusCode, 200);
  const body = res.body as { to: string };
  assert.notEqual(body.to, raw);
  assert.equal(body.to.toLowerCase(), raw);
  assert.equal(body.to, checksumAddress(raw));
  assert.match(body.to, /[A-F]/);
});

test("IPv6 addresses in one /64 share a bucket, IPv4 does not", () => {
  const a = "2001:db8:1:2:aaaa::1";
  const b = "2001:db8:1:2:bbbb::9";
  const other = "2001:db8:1:3::1";
  assert.equal(visitorBucket(a), visitorBucket(b));
  assert.notEqual(visitorBucket(a), visitorBucket(other));
  assert.equal(visitorKey(a, SALT), visitorKey(b, SALT));
  assert.notEqual(visitorKey(a, SALT), visitorKey(other, SALT));
  assert.notEqual(visitorBucket("203.0.113.1"), visitorBucket("203.0.113.2"));
  assert.equal(visitorBucket("::ffff:203.0.113.8"), "203.0.113.8");
});

test("the daily cap follows the key balance and never exceeds 30", () => {
  const hbar = 100_000_000n;
  assert.equal(runwayCap(176_000_000n), Math.floor((176_000_000 - 50_000_000) / 7_000_000));
  assert.equal(runwayCap(50_000_000n), 0);
  assert.equal(runwayCap(30n * 7n * hbar / 100n + hbar), 30);
  assert.equal(runwayCap(1_000n * hbar), 30);
});

test("chain reads are throttled per bucket and globally", () => {
  resetReadThrottle();
  const t0 = Date.parse("2026-12-05T12:00:00.000Z");
  assert.equal(noteChainRead("203.0.113.1", SALT, t0).ok, true);
  const again = noteChainRead("203.0.113.1", SALT, t0 + 1000);
  assert.equal(again.ok, false);
  assert.equal(again.status, 429);
  assert.equal(noteChainRead("2001:db8:9:9::1", SALT, t0 + 1000).ok, true);
  assert.equal(noteChainRead("2001:db8:9:9::2", SALT, t0 + 2000).ok, false);
  resetReadThrottle();
  for (let i = 0; i < 10; i++) assert.equal(noteChainRead(`203.0.113.${i}`, SALT, t0 + i).ok, true);
  assert.equal(noteChainRead("198.51.100.1", SALT, t0 + 20).ok, false);
  resetReadThrottle();
});

test("a refusal is cached and the next request does not read the chain again", async () => {
  const t0 = Date.parse("2026-12-05T15:00:00.000Z");
  const d = freshDeps({ revoked: false });
  d.now = () => t0;
  let reads = 0;
  const orig = d.readRevoked;
  d.readRevoked = async (key) => {
    reads += 1;
    return orig(key);
  };
  const first = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), first as never, d);
  assert.equal(first.statusCode, 503);
  assert.equal(reads, 1);
  const second = fakeRes();
  d.now = () => t0 + 20_000;
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), second as never, d);
  assert.equal(second.statusCode, 503);
  assert.equal(reads, 1);
  assert.equal(d.sent, 0);
});

test("the handler answers 503 when Atlas cannot be loaded", async () => {
  setAtlasLoader(async () => {
    throw new Error("Missing required env var ATLAS_VAULT_ADDRESS");
  });
  const res = fakeRes();
  await tryOldKey(fakeReq({ to: RECIPIENT }), res as never);
  assert.equal(res.statusCode, 503);
  assert.equal(res.headersSent, true);
  assert.match((res.body as { error: string }).error, /not available/);
  setAtlasLoader(async () => {
    throw new Error("test loader left in place");
  });
});

test("local origins are allowed only when CONTINUUM_DEV_ORIGINS is 1", () => {
  const saved = process.env.CONTINUUM_DEV_ORIGINS;
  const nodeEnv = process.env.NODE_ENV;
  delete process.env.CONTINUUM_DEV_ORIGINS;
  delete process.env.NODE_ENV;
  try {
    const off = oldKeyOrigins();
    assert.equal(off.includes("*"), false);
    assert.equal(off.includes("http://localhost:3790"), false);
    assert.equal(off.includes("http://127.0.0.1:3790"), false);
    process.env.NODE_ENV = "development";
    const unsetFlag = oldKeyOrigins();
    assert.equal(unsetFlag.includes("http://localhost:3790"), false);
    assert.equal(unsetFlag.includes("http://127.0.0.1:3790"), false);
    process.env.CONTINUUM_DEV_ORIGINS = "1";
    const on = oldKeyOrigins();
    assert.equal(on.includes("http://localhost:3790"), true);
    assert.equal(on.includes("http://127.0.0.1:3790"), true);
    assert.equal(corsFor("/api/demo/try-old-key", "http://localhost:3790"), true);
    process.env.CONTINUUM_DEV_ORIGINS = "0";
    assert.equal(oldKeyOrigins().includes("http://localhost:3790"), false);
    assert.equal(corsFor("/api/demo/try-old-key", "http://127.0.0.1:3790", "1"), true);
    assert.equal(corsFor("/api/demo/try-old-key", "http://localhost:3790", undefined), false);
  } finally {
    if (saved === undefined) delete process.env.CONTINUUM_DEV_ORIGINS;
    else process.env.CONTINUUM_DEV_ORIGINS = saved;
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
  }
});

test("path variants of the old-key route take the tight origin list", () => {
  assert.equal(isOldKeyPath("/api/demo/try-old-key"), true);
  assert.equal(isOldKeyPath("/api/demo/try-old-key/"), true);
  assert.equal(isOldKeyPath("/API/demo/try-old-key"), true);
  assert.equal(isOldKeyPath("/api/demo/try-old-key/?x=1"), true);
  assert.equal(corsFor("/api/demo/try-old-key/", "https://stranger.example"), false);
  assert.equal(corsFor("/API/demo/try-old-key", "http://localhost:3790"), false);
  assert.equal(corsFor("/api/health", "https://stranger.example"), true);
  assert.equal(corsFor("/api/demo/try-old-key", "http://localhost:3790", "1"), true);
});

test("a fee count that throws does not leave the route busy", async () => {
  const d = freshDeps();
  d.writeFee = () => {
    throw new Error("fee store down");
  };
  const first = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), first as never, d);
  assert.equal(first.statusCode, 200);
  const second = fakeRes();
  const again = freshDeps();
  again.now = () => Date.now() + 20_000;
  await runOldKeyTry(fakeReq({ to: RECIPIENT }, "203.0.113.40"), second as never, again);
  assert.notEqual(second.statusCode, 429);
  assert.equal((second.body as { error?: string }).error?.includes("already in progress") ?? false, false);
});

test("a chain read that throws answers 503 and keeps the HashScan link", async () => {
  const d = freshDeps();
  d.confirmRevert = async () => {
    throw new Error("mirror down");
  };
  const res = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), res as never, d);
  assert.equal(res.statusCode, 503);
  const body = res.body as { tx?: { hashscanUrl: string } };
  assert.match(body.tx?.hashscanUrl ?? "", /hashscan\.io\/testnet\/transaction\//);

  const unconfirmed = freshDeps();
  unconfirmed.confirmRevert = async () => ({ result: "SUCCESS", errorMessage: null });
  unconfirmed.now = () => Date.now() + 20_000;
  const res2 = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }, "198.51.100.40"), res2 as never, unconfirmed);
  assert.equal(res2.statusCode, 503);
  assert.match((res2.body as { tx: { hashscanUrl: string } }).tx.hashscanUrl, /hashscan/);
});

test("a balance that cannot pay one more try is refused, the daily ceiling is separate", async () => {
  const d = freshDeps({ balance: MIN_KEY_BALANCE_TINYBARS });
  d.nextTryCostTinybars = MIN_KEY_BALANCE_TINYBARS;
  const res = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), res as never, d);
  assert.equal(res.statusCode, 503);
  assert.equal(d.sent, 0);

  const funded = freshDeps({ balance: 2n * 100_000_000n });
  funded.nextTryCostTinybars = 7_000_000n;
  funded.now = () => Date.now() + 20_000;
  const ok = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }, "203.0.113.70"), ok as never, funded);
  assert.equal(ok.statusCode, 200);
});

test("a bad recipient is 400 and sends nothing", async () => {
  resetOldKeyLock();
  const d = freshDeps();
  const res = fakeRes();
  await runOldKeyTry(fakeReq({ to: "nope" }), res as never, d);
  assert.equal(res.statusCode, 400);
  assert.equal(d.sent, 0);
});

test("a simulation that fails for any reason other than NotExecutor sends nothing", async () => {
  resetOldKeyLock();
  const d = freshDeps({ simulation: "transport" });
  const res = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), res as never, d);
  assert.equal(res.statusCode, 503);
  assert.equal(d.sent, 0);
  assert.equal(readOldKeyState().count, 0);
});

test("reserving a try keeps the day's fee total", { concurrency: false }, () => {
  clearOldKeyState();
  const day = Date.parse("2026-12-05T08:00:00.000Z");
  recordFee(100_000_000n, day);
  reserveTry("203.0.113.7", SALT, day + 1000);
  reserveTry("203.0.113.8", SALT, day + 20_000);
  assert.equal(feesToday(day + 30_000), 100_000_000n);
  clearOldKeyState();
});

test("a sent attempt's fee counts and its try is spent even when the mirror shows no revert", async () => {
  resetOldKeyLock();
  const d = freshDeps({ mirror: { result: "SUCCESS", errorMessage: null } });
  const now = Date.now();
  d.now = () => now;
  d.chargedFeeTinybars = async () => 5_000_000n;
  const res = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), res as never, d);
  assert.equal(res.statusCode, 503);
  assert.match((res.body as { tx: { hashscanUrl: string } }).tx.hashscanUrl, /hashscan/);
  assert.equal(d.sent, 1);
  assert.equal(feesToday(now), 5_000_000n);
  assert.equal(readOldKeyState().count, 1);
  clearOldKeyState();
});

test("a NotExecutor revert nested the way viem nests it is recognised and sent", async () => {
  resetOldKeyLock();
  const d = freshDeps({ simulation: "nested" });
  const res = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), res as never, d);
  assert.equal(res.statusCode, 200);
  assert.equal(d.sent, 1);
  clearOldKeyState();
});

test("a sent attempt whose confirmation throws still counts a fee and spends the try", async () => {
  resetOldKeyLock();
  const d = freshDeps();
  const now = Date.now();
  d.now = () => now;
  d.chargedFeeTinybars = async () => {
    throw new Error("mirror node 404");
  };
  d.confirmRevert = async () => {
    throw new Error("receipt wait timed out");
  };
  const res = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), res as never, d);
  assert.equal(d.sent, 1);
  assert.equal(feesToday(now), 10_000_000n);
  assert.equal(readOldKeyState().count, 1);
  clearOldKeyState();
});

test("a send that throws gives the try back but counts the fallback fee", async () => {
  resetOldKeyLock();
  const d = freshDeps({ send: async () => { throw new Error("socket hang up"); } });
  const now = Date.now();
  d.now = () => now;
  const res = fakeRes();
  await runOldKeyTry(fakeReq({ to: RECIPIENT }), res as never, d);
  assert.equal(readOldKeyState().count, 0);
  assert.equal(feesToday(now), 10_000_000n);
  clearOldKeyState();
});
