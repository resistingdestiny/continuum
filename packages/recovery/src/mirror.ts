/**
 * Mirror node read helpers (Hedera testnet). Read-only; used by the verifier and the
 * attestation service so they can re-check chain facts independently.
 */
import { env } from "@continuum/shared";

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
export async function getContractLogs(idOrEvm: string, opts: { timestampGte?: string } = {}): Promise<MirrorContractLog[]> {
  let path = `/api/v1/contracts/${encodeURIComponent(idOrEvm)}/results/logs?order=asc&limit=100` +
    (opts.timestampGte ? `&timestamp=gte:${opts.timestampGte}` : "");
  const logs: MirrorContractLog[] = [];
  while (path) {
    const res = await mirrorGet<{ logs: MirrorContractLog[]; links?: { next?: string | null } }>(path, { retries: 2, delayMs: 1_000 });
    logs.push(...res.logs);
    path = res.links?.next ?? "";
  }
  return logs;
}

/** HTS token balances of an account/contract. */
export async function getAccountTokens(idOrEvm: string): Promise<{ tokenId: string; balance: bigint }[]> {
  const res = await mirrorGet<{ tokens: { token_id: string; balance: number | string }[] }>(
    `/api/v1/accounts/${encodeURIComponent(idOrEvm)}/tokens`,
  );
  return res.tokens.map((t) => ({ tokenId: t.token_id, balance: BigInt(t.balance) }));
}

/** Token metadata (symbol, decimals). Returns undefined when the mirror node has no such token. */
export async function getTokenInfo(idOrEvm: string): Promise<{ tokenId: string; symbol: string; decimals: number } | undefined> {
  try {
    const res = await mirrorGet<{ token_id: string; symbol: string; decimals: string | number }>(
      `/api/v1/tokens/${encodeURIComponent(idOrEvm)}`,
      { retries: 1, delayMs: 0 },
    );
    return { tokenId: res.token_id, symbol: res.symbol, decimals: Number(res.decimals) };
  } catch {
    return undefined;
  }
}

export interface MirrorTransaction {
  transaction_id: string;
  result: string; // e.g. "SUCCESS"
  consensus_timestamp: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** GET a mirror node path with retries (mirror node lags a few seconds behind consensus). */
export async function mirrorGet<T>(path: string, opts: { retries?: number; delayMs?: number } = {}): Promise<T> {
  const retries = opts.retries ?? 6;
  const delayMs = opts.delayMs ?? 2_000;
  const url = `${env.mirrorNodeUrl()}${path}`;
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
export function getContractResult(txHashOrId: string): Promise<MirrorContractResult> {
  return mirrorGet<MirrorContractResult>(`/api/v1/contracts/results/${encodeURIComponent(txHashOrId)}`);
}

export async function getHederaTransaction(txId: string): Promise<MirrorTransaction> {
  const res = await mirrorGet<{ transactions: MirrorTransaction[] }>(
    `/api/v1/transactions/${encodeURIComponent(txId)}`,
  );
  const tx = res.transactions[0];
  if (!tx) throw new Error(`mirror node returned no transaction for ${txId}`);
  return tx;
}

export function getTopicMessage(topicId: string, sequenceNumber: number): Promise<MirrorTopicMessage> {
  return mirrorGet<MirrorTopicMessage>(`/api/v1/topics/${topicId}/messages/${sequenceNumber}`);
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
export async function getBalanceTinybars(idOrEvm: string): Promise<bigint> {
  const res = await mirrorGet<{ balance: { balance: number | string } }>(
    `/api/v1/accounts/${encodeURIComponent(idOrEvm)}`,
  );
  return BigInt(res.balance.balance);
}
