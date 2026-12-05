/**
 * Mirror node read helpers (Hedera testnet). Read-only; used by the verifier and the
 * attestation service so they can re-check chain facts independently.
 *
 * The base URL is injectable so a browser can call the public mirror node without
 * reading process.env. When omitted, the server default (env, else the public testnet
 * mirror) is used, which is the previous behaviour.
 */
/** Public Hedera testnet mirror. Same default env.mirrorNodeUrl() falls back to. */
export const DEFAULT_MIRROR_URL = "https://testnet.mirrornode.hedera.com";

export interface MirrorClient {
  /** Origin only, no trailing slash. Example: https://testnet.mirrornode.hedera.com */
  baseUrl: string;
}

/**
 * Server default, set by the package root (index.ts) from env.mirrorNodeUrl().
 * This file does not import @continuum/shared: a browser bundle of the public
 * mirror helpers must not pull node:fs, node:sqlite or node:crypto.
 * When unset, the public testnet mirror is used, which is also env's fallback.
 */
let serverMirrorUrl: string | undefined;

export function configureMirrorUrl(url: string): void {
  serverMirrorUrl = url.replace(/\/$/, "");
}

export function defaultMirror(): MirrorClient {
  return { baseUrl: mirrorBase() };
}

function mirrorBase(mirror?: MirrorClient): string {
  return (mirror?.baseUrl ?? serverMirrorUrl ?? DEFAULT_MIRROR_URL).replace(/\/$/, "");
}

export interface MirrorContractResult {
  result: string; // "SUCCESS" or a failure label such as "CONTRACT_REVERT_EXECUTED"
  error_message?: string | null;
  from: string;
  to: string;
  hash: string;
  amount?: number;
  gas_used?: number;
  timestamp: string;
  logs?: MirrorLog[];
}

export interface MirrorLog {
  address: string;
  contract_id: string;
  data: string;
  topics: string[];
}

export interface MirrorTopicMessage {
  sequence_number: number;
  consensus_timestamp: string;
  message: string; // base64 encoded
  topic_id: string;
  payer_account_id?: string;
}

export interface MirrorContractLog extends MirrorLog {
  timestamp: string;
  transaction_hash: string;
}

/** All logs for a contract, optionally from a consensus timestamp onward (paginated). */
export async function getContractLogs(
  idOrEvm: string,
  opts: { timestampGte?: string; mirror?: MirrorClient } = {},
): Promise<MirrorContractLog[]> {
  let path = `/api/v1/contracts/${encodeURIComponent(idOrEvm)}/results/logs?order=asc&limit=100` +
    (opts.timestampGte ? `&timestamp=gte:${opts.timestampGte}` : "");
  const logs: MirrorContractLog[] = [];
  while (path) {
    const res = await mirrorGet<{ logs: MirrorContractLog[]; links?: { next?: string | null } }>(path, {
      retries: 2,
      delayMs: 1_000,
      mirror: opts.mirror,
    });
    logs.push(...res.logs);
    path = res.links?.next ?? "";
  }
  return logs;
}

/** HTS token balances of an account/contract. */
export async function getAccountTokens(
  idOrEvm: string,
  opts: { mirror?: MirrorClient } = {},
): Promise<{ tokenId: string; balance: bigint }[]> {
  const res = await mirrorGet<{ tokens: { token_id: string; balance: number | string }[] }>(
    `/api/v1/accounts/${encodeURIComponent(idOrEvm)}/tokens`,
    { mirror: opts.mirror },
  );
  return res.tokens.map((t) => ({ tokenId: t.token_id, balance: BigInt(t.balance) }));
}

/** Token metadata (symbol, decimals). Returns undefined when the mirror node has no such token. */
export async function getTokenInfo(
  idOrEvm: string,
  opts: { mirror?: MirrorClient } = {},
): Promise<{ tokenId: string; symbol: string; decimals: number } | undefined> {
  try {
    const res = await mirrorGet<{ token_id: string; symbol: string; decimals: string | number }>(
      `/api/v1/tokens/${encodeURIComponent(idOrEvm)}`,
      { retries: 1, delayMs: 0, mirror: opts.mirror },
    );
    return { tokenId: res.token_id, symbol: res.symbol, decimals: Number(res.decimals) };
  } catch {
    return undefined;
  }
}

export interface MirrorTransfer {
  account: string;
  amount: number;
}

export interface MirrorTransaction {
  transaction_id: string;
  name?: string;
  result: string; // e.g. "SUCCESS"
  consensus_timestamp: string;
  transfers?: MirrorTransfer[];
  transaction_hash?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** GET a mirror node path with retries (mirror node lags a few seconds behind consensus). */
export async function mirrorGet<T>(
  path: string,
  opts: { retries?: number; delayMs?: number; mirror?: MirrorClient } = {},
): Promise<T> {
  const retries = opts.retries ?? 6;
  const delayMs = opts.delayMs ?? 2_000;
  const url = `${mirrorBase(opts.mirror)}${path}`;
  let lastErr: Error | undefined;
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, { headers: { accept: "application/json" } });
      if (res.status === 404) {
        lastErr = new Error(`mirror node 404 for ${path}`);
        await sleep(delayMs);
        continue;
      }
      if (!res.ok) throw new Error(`mirror node ${res.status} for ${path}: ${await res.text()}`);
      return (await res.json()) as T;
    } catch (err) {
      lastErr = err as Error;
      await sleep(delayMs);
    }
  }
  throw lastErr ?? new Error(`mirror node fetch failed for ${path}`);
}

/** Fetch a contract result by EVM tx hash (0x...) or Hedera transaction id. */
export function getContractResult(txHashOrId: string, opts: { mirror?: MirrorClient } = {}): Promise<MirrorContractResult> {
  return mirrorGet<MirrorContractResult>(`/api/v1/contracts/results/${encodeURIComponent(txHashOrId)}`, opts);
}

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/**
 * Vault a document does not name, taken from the rotation transaction's `to` on the mirror.
 * Used by both verifiers. The browser check reads the same mirror field through its own recorded fetch.
 */
export async function vaultFromRotationTx(
  txHashOrId: string,
  opts: { mirror?: MirrorClient } = {},
): Promise<string | undefined> {
  const to = (await getContractResult(txHashOrId, opts)).to;
  return to && EVM_ADDRESS.test(to) ? to : undefined;
}

export async function getHederaTransaction(txId: string, opts: { mirror?: MirrorClient } = {}): Promise<MirrorTransaction> {
  const res = await mirrorGet<{ transactions: MirrorTransaction[] }>(
    `/api/v1/transactions/${encodeURIComponent(txId)}`,
    opts,
  );
  const tx = res.transactions[0];
  if (!tx) throw new Error(`mirror node returned no transaction for ${txId}`);
  return tx;
}

/** Resolve an EVM address or account id to a `0.0.x` account id (needed for transfer queries). */
export async function getAccountId(idOrEvm: string, opts: { mirror?: MirrorClient } = {}): Promise<string> {
  if (/^0\.0\.\d+$/.test(idOrEvm)) return idOrEvm;
  const res = await mirrorGet<{ account: string }>(`/api/v1/accounts/${encodeURIComponent(idOrEvm)}`, opts);
  if (!res.account) throw new Error(`mirror node returned no account id for ${idOrEvm}`);
  return res.account;
}

export interface BalanceSnapshot {
  /** Balance in tinybars right after the bound, with the in-window transfers applied. */
  balance: bigint;
  /** Effective time of the returned balance: the bound itself once transfers were applied. */
  timestamp: string;
  /** The underlying balance snapshot's own consensus time (at or before the bound). */
  snapshotTimestamp?: string;
  /** HBAR transfers between the snapshot and the bound that were summed into the balance. */
  transfersApplied?: number;
}

/**
 * HBAR balance of an account right after a consensus-time bound. The mirror's balance
 * snapshots are periodic, so a snapshot in (bound, next movement) usually does not exist;
 * instead take the latest snapshot AT OR BEFORE the bound (the mirror returns the latest
 * match in the window, not the first), then replay the account's own successful HBAR
 * transfers in (snapshot, bound] from /api/v1/transactions. The vault pays no fees, so a
 * failed transaction never moves its balance and is not summed.
 */
export async function getBalanceSnapshot(
  idOrEvm: string,
  timestamp: string,
  opts: { mirror?: MirrorClient } = {},
): Promise<BalanceSnapshot> {
  const accountId = await getAccountId(idOrEvm, opts);
  const res = await mirrorGet<{ timestamp: string | null; balances: { account: string; balance: number | string }[] }>(
    `/api/v1/balances?account.id=${encodeURIComponent(accountId)}` +
      `&timestamp=${encodeURIComponent(`lte:${timestamp}`)}`,
    opts,
  );
  const row = res.balances.find((b) => b.account === accountId);
  if (!row || !res.timestamp) throw new Error(`mirror returned no balance row for ${accountId} at or before ${timestamp}`);
  const transfers = await getAccountTransfers(accountId, {
    timestampGt: res.timestamp,
    timestampLte: timestamp,
    mirror: opts.mirror,
  });
  let balance = BigInt(row.balance);
  let applied = 0;
  for (const t of transfers) {
    if (t.result !== "SUCCESS") continue;
    balance += t.amount;
    applied++;
  }
  return { balance, timestamp, snapshotTimestamp: res.timestamp, transfersApplied: applied };
}

/**
 * HBAR transfers that touched an account, newest last. `timestampLt` is exclusive
 * (consensus timestamp strictly before the bound), `timestampLte` includes it,
 * `timestampGt` is exclusive in the other direction (strictly after the bound).
 * Amounts are tinybars.
 */
export async function getAccountTransfers(
  accountId: string,
  opts: { timestampLt?: string; timestampLte?: string; timestampGt?: string; mirror?: MirrorClient } = {},
): Promise<{ consensusTimestamp: string; amount: bigint; result: string }[]> {
  let path =
    `/api/v1/transactions?account.id=${encodeURIComponent(accountId)}&limit=100&order=asc` +
    (opts.timestampLt ? `&timestamp=lt:${opts.timestampLt}` : "") +
    (opts.timestampLte ? `&timestamp=lte:${opts.timestampLte}` : "") +
    (opts.timestampGt ? `&timestamp=gt:${opts.timestampGt}` : "");
  const out: { consensusTimestamp: string; amount: bigint; result: string }[] = [];
  while (path) {
    const res = await mirrorGet<{ transactions: MirrorTransaction[]; links?: { next?: string | null } }>(path, {
      retries: 2,
      delayMs: 1_000,
      mirror: opts.mirror,
    });
    for (const tx of res.transactions) {
      let amount = 0n;
      for (const t of tx.transfers ?? []) {
        if (t.account === accountId) amount += BigInt(t.amount);
      }
      if (amount !== 0n || (tx.transfers ?? []).some((t) => t.account === accountId)) {
        out.push({ consensusTimestamp: tx.consensus_timestamp, amount, result: tx.result });
      }
    }
    path = res.links?.next ?? "";
  }
  return out;
}

/** A Hedera topic id: shard.realm.num, nothing else. */
const TOPIC_ID = /^\d+\.\d+\.\d+$/;

/**
 * Mirror path for one topic message. Both segments are encoded. A sequence that is
 * not a positive safe integer, or a topic id that is not shard.realm.num, is refused
 * before any request is built.
 */
export function topicMessagePath(topicId: string, sequenceNumber: number): string {
  if (!TOPIC_ID.test(topicId)) {
    throw new Error(`topic id ${topicId} is not a Hedera topic id`);
  }
  if (typeof sequenceNumber !== "number" || !Number.isSafeInteger(sequenceNumber) || sequenceNumber < 1) {
    throw new Error(`sequence ${String(sequenceNumber)} is not a positive integer`);
  }
  return `/api/v1/topics/${encodeURIComponent(topicId)}/messages/${encodeURIComponent(String(sequenceNumber))}`;
}

export function getTopicMessage(
  topicId: string,
  sequenceNumber: number,
  opts: { mirror?: MirrorClient } = {},
): Promise<MirrorTopicMessage> {
  return mirrorGet<MirrorTopicMessage>(topicMessagePath(topicId, sequenceNumber), opts);
}

/** Wait until the mirror node shows an account (used after auto-creating a hollow account). */
export async function waitForAccount(idOrEvm: string, opts: { timeoutMs?: number; delayMs?: number } = {}): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const delayMs = opts.delayMs ?? 3_000;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await mirrorGet(`/api/v1/accounts/${encodeURIComponent(idOrEvm)}`, { retries: 1, delayMs: 0 });
      return;
    } catch {
      await sleep(delayMs);
    }
  }
  throw new Error(`mirror node did not show account ${idOrEvm} within ${timeoutMs}ms`);
}

/** HBAR balance of an account/contract in tinybars, read from the mirror node. */
export async function getBalanceTinybars(idOrEvm: string, opts: { mirror?: MirrorClient } = {}): Promise<bigint> {
  const res = await mirrorGet<{ balance: { balance: number | string } }>(
    `/api/v1/accounts/${encodeURIComponent(idOrEvm)}`,
    opts,
  );
  return BigInt(res.balance.balance);
}
