/**
 * Hedera mirror node reads. Read-only, no keys involved. Used by posture
 * assessment (vault contract results) and by the generic account assessment.
 */
import { env } from "@continuum/shared";

export interface ContractResult {
  hash: string;
  from: string;
  to: string;
  result: string; // "SUCCESS" or an error like "CONTRACT_REVERTED"
  timestamp: string; // seconds.nanos
  gas_used?: number;
  error_message?: string | null;
}

export interface AccountInfo {
  account: string; // 0.0.x
  evm_address?: string | null;
  balance?: { balance: number; timestamp?: string };
  key?: { _type?: string; key?: string } | null;
  max_automatic_token_associations?: number | null;
  receiver_sig_required?: boolean | null;
  staked_account_id?: string | null;
  staked_node_id?: number | null;
  memo?: string;
  deleted?: boolean;
}

export interface CryptoAllowance {
  spender: string;
  amount: number;
  timestamp?: { from?: string; to?: string | null };
}
export interface TokenAllowance {
  spender: string;
  token_id: string;
  amount: number;
}

export interface MirrorTransaction {
  transaction_id: string;
  consensus_timestamp: string;
  result: string;
  name?: string;
  transfers?: { account: string; amount: number }[];
}

const ACCOUNT_ID = /^0\.0\.\d+$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** Hedera account id (0.0.N) or 20-byte EVM address. Rejects anything else before it hits a URL. */
export function assertMirrorId(id: string, label: string): string {
  const trimmed = id.trim();
  if (ACCOUNT_ID.test(trimmed) || EVM_ADDRESS.test(trimmed)) return trimmed;
  throw new Error(`${label} is not a Hedera account id (0.0.N) or an EVM address: ${JSON.stringify(id).slice(0, 80)}`);
}

async function mirrorGet<T>(path: string): Promise<T> {
  const url = `${env.mirrorNodeUrl()}${path}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Mirror node ${res.status} for ${path}`);
  return (await res.json()) as T;
}

/** Latest contract call results, newest first. Accepts an EVM address or 0.0.x id. */
export async function getContractResults(contract: string, limit = 25): Promise<ContractResult[]> {
  const id = assertMirrorId(contract, "contract");
  const data = await mirrorGet<{ results?: ContractResult[] }>(
    `/api/v1/contracts/${id}/results?order=desc&limit=${limit}`,
  );
  return data.results ?? [];
}

export async function getAccount(idOrEvm: string): Promise<AccountInfo> {
  return mirrorGet<AccountInfo>(`/api/v1/accounts/${assertMirrorId(idOrEvm, "account")}`);
}

export async function getCryptoAllowances(accountId: string): Promise<CryptoAllowance[]> {
  const id = assertMirrorId(accountId, "account");
  const data = await mirrorGet<{ allowances?: CryptoAllowance[] }>(
    `/api/v1/accounts/${id}/allowances/crypto?limit=100`,
  );
  return (data.allowances ?? []).filter((a) => a.amount > 0);
}

export async function getTokenAllowances(accountId: string): Promise<TokenAllowance[]> {
  const id = assertMirrorId(accountId, "account");
  const data = await mirrorGet<{ allowances?: TokenAllowance[] }>(
    `/api/v1/accounts/${id}/allowances/tokens?limit=100`,
  );
  return (data.allowances ?? []).filter((a) => a.amount > 0);
}

/** Latest transactions touching an account, newest first. */
export async function getAccountTransactions(accountId: string, limit = 25): Promise<MirrorTransaction[]> {
  const id = assertMirrorId(accountId, "account");
  const data = await mirrorGet<{ transactions?: MirrorTransaction[] }>(
    `/api/v1/transactions?account.id=${id}&order=desc&limit=${limit}`,
  );
  return data.transactions ?? [];
}

/** Failed contract calls initiated by `executorEvm` (lowercase 0x) in the recent results. */
export function failedResultsFrom(results: ContractResult[], executorEvm: string): ContractResult[] {
  const exec = executorEvm.toLowerCase();
  return results.filter((r) => r.from?.toLowerCase() === exec && r.result !== "SUCCESS");
}

/** Sum of tinybar outflows from `accountId` within the last `windowSeconds`. */
export function recentOutflowTinybars(
  txs: MirrorTransaction[],
  accountId: string,
  windowSeconds: number,
  nowSec = Date.now() / 1000,
): bigint {
  let sum = 0n;
  for (const tx of txs) {
    const ts = Number(tx.consensus_timestamp);
    if (!Number.isFinite(ts) || nowSec - ts > windowSeconds) continue;
    for (const t of tx.transfers ?? []) {
      if (t.account === accountId && t.amount < 0) sum += BigInt(-t.amount);
    }
  }
  return sum;
}
