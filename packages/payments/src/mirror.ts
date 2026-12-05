/**
 * Mirror node reads. Every confirmation of money movement comes from here (or a
 * receipt), never from a caller's claim. Hedera transaction ids travel in the
 * SDK form `0.0.x@seconds.nanos`; the mirror node and HashScan want
 * `0.0.x-seconds-nanos`.
 */
import { env } from "@continuum/shared";

export interface MirrorTransfer {
  account: string;
  amount: number; // tinybars, negative = debit
  is_approval?: boolean;
}
export interface MirrorTransaction {
  transaction_id: string; // 0.0.x@seconds.nanos
  result: string; // "SUCCESS" etc
  name?: string;
  nonce?: number;
  consensus_timestamp?: string;
  charged_tx_fee?: number;
  transfers?: MirrorTransfer[];
  token_transfers?: { token_id: string; account: string; amount: number; is_approval?: boolean }[];
}
export interface TransactionListPage {
  transactions?: MirrorTransaction[];
  links?: { next?: string | null };
}

/** `0.0.x@s.n` -> `0.0.x-1-2` (mirror node URL form). */
export function mirrorTxId(txId: string): string {
  return txId.replace("@", "-").replace(/\.(\d+)$/, "-$1");
}

/** The fee-payer account id out of either transaction id form (`@` or dash). */
export function txPayerAccount(txId: string): string {
  return txId.split("@")[0].split("-")[0];
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`mirror node ${res.status} for ${url}`);
  return (await res.json()) as T;
}

/**
 * The record that decides a transaction's outcome: the parent (nonce 0). Child records (nonce > 0,
 * e.g. an auto-created account) never stand in for it; among duplicate parents a SUCCESS wins.
 */
export function pickConsensusTransaction(all: MirrorTransaction[]): MirrorTransaction | undefined {
  const parents = all.filter((t) => (t.nonce ?? 0) === 0);
  return parents.find((t) => t.result === "SUCCESS") ?? parents[0];
}

/** One transaction by id, or undefined when the mirror node does not know it (yet). */
export async function getTransaction(txId: string): Promise<MirrorTransaction | undefined> {
  return pickConsensusTransaction(await getTransactionBatch(txId));
}

/** All nonces (parent + children) of a transaction id. */
export async function getTransactionBatch(txId: string): Promise<MirrorTransaction[]> {
  const base = env.mirrorNodeUrl().replace(/\/+$/, "");
  const res = await fetch(`${base}/api/v1/transactions/${mirrorTxId(txId)}`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`mirror node ${res.status} for transaction ${txId}`);
  const body = (await res.json()) as TransactionListPage;
  return body.transactions ?? [];
}

export interface MirrorAccount {
  account: string;
  evm_address?: string;
  alias?: string;
  created_timestamp?: string;
  balance?: { balance: number };
}

/** Account info by id, alias or EVM address; undefined when unknown. */
export async function getAccount(idOrAddress: string): Promise<MirrorAccount | undefined> {
  const base = env.mirrorNodeUrl().replace(/\/+$/, "");
  const res = await fetch(`${base}/api/v1/accounts/${encodeURIComponent(idOrAddress)}`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`mirror node ${res.status} for account ${idOrAddress}`);
  return (await res.json()) as MirrorAccount;
}

const createdAtCache = new Map<string, string>();

/**
 * Consensus time the account was created, cached after a successful read.
 * A failed read is not cached. Used as the start of an unbounded history so
 * the walk does not page through years before the account existed.
 */
export async function accountCreatedTimestamp(accountId: string): Promise<string | undefined> {
  const cached = createdAtCache.get(accountId);
  if (cached) return cached;
  const account = await getAccount(accountId);
  const created = account?.created_timestamp;
  if (created) createdAtCache.set(accountId, created);
  return created;
}

/** Transactions touching an account, oldest first (bounded, one page). */
export async function accountTransactions(
  accountId: string,
  opts: { order?: "asc" | "desc"; limit?: number } = {},
): Promise<MirrorTransaction[]> {
  const page = await accountTransactionsPage(accountId, opts);
  return page.transactions ?? [];
}

/**
 * One page of an account's transactions. `links.next` is the mirror node's
 * continuation path; pass it back as `next` to walk the rest.
 */
export async function accountTransactionsPage(
  accountId: string,
  opts: { order?: "asc" | "desc"; limit?: number; timestamp?: string; next?: string } = {},
): Promise<TransactionListPage> {
  const base = env.mirrorNodeUrl().replace(/\/+$/, "");
  if (opts.next) {
    const path = opts.next.startsWith("http") ? opts.next : `${base}${opts.next.startsWith("/") ? "" : "/"}${opts.next}`;
    return getJson<TransactionListPage>(path);
  }
  const params = new URLSearchParams({
    "account.id": accountId,
    order: opts.order ?? "asc",
    limit: String(opts.limit ?? 100),
  });
  if (opts.timestamp) params.set("timestamp", `gte:${opts.timestamp}`);
  return getJson<TransactionListPage>(`${base}/api/v1/transactions?${params}`);
}

export interface AccountHistory {
  transactions: MirrorTransaction[];
  /** True when a next page remained after the page cap. The list is then incomplete. */
  truncated: boolean;
  /** Transaction pages fetched for this read. */
  pages: number;
}

/**
 * Every transaction touching an account, oldest first, following `links.next`.
 * `fromTimestamp` is an inclusive lower bound (`seconds.nanos`). Pages are
 * capped so a busy account cannot turn one read into an unbounded crawl.
 * `truncated` is set when the cap is hit while `links.next` is still present.
 */
export async function accountTransactionsAll(
  accountId: string,
  opts: { fromTimestamp?: string; pageSize?: number; maxPages?: number } = {},
): Promise<AccountHistory> {
  const transactions: MirrorTransaction[] = [];
  let next: string | undefined;
  const maxPages = opts.maxPages ?? 50;
  // No explicit bound: start at creation. Nothing before that belongs to the account.
  let from = opts.fromTimestamp;
  if (!from) from = await accountCreatedTimestamp(accountId).catch(() => undefined);
  let pages = 0;
  for (let page = 0; page < maxPages; page++) {
    pages++;
    const body = await accountTransactionsPage(accountId, {
      order: "asc",
      limit: opts.pageSize ?? 100,
      timestamp: next ? undefined : from,
      next,
    });
    transactions.push(...(body.transactions ?? []));
    const link = body.links?.next;
    if (!link) return { transactions, truncated: false, pages };
    next = link;
  }
  return { transactions, truncated: true, pages };
}

const HISTORY_CACHE_MS = 45_000;
const historyCache = new Map<string, { at: number; value: AccountHistory }>();
const historyInflight = new Map<string, Promise<AccountHistory>>();

export function historyCacheKey(
  accountId: string,
  opts: { fromTimestamp?: string; pageSize?: number; maxPages?: number } = {},
): string {
  return `${accountId}|${opts.fromTimestamp ?? ""}|${opts.pageSize ?? ""}|${opts.maxPages ?? ""}`;
}

/** Something that can load an account's history. A request walk or the timed cache. */
export interface AccountHistorySource {
  load(
    accountId: string,
    opts?: { fromTimestamp?: string; pageSize?: number; maxPages?: number },
  ): Promise<AccountHistory>;
}

/**
 * One walk per account and window, reused for 45 seconds. Concurrent callers
 * share the in-flight promise. A failed read is not stored. A ledger request
 * uses one of these for expenses and incoming credits, so both classify the
 * same pages and a later request inside the window does not walk again.
 */
export function createAccountHistoryWalk(ttlMs = HISTORY_CACHE_MS): AccountHistorySource {
  const local = new Map<string, { at: number; value: AccountHistory }>();
  const inflight = new Map<string, Promise<AccountHistory>>();
  return {
    load(accountId, opts = {}) {
      const key = historyCacheKey(accountId, opts);
      const hit = local.get(key);
      if (hit && Date.now() - hit.at < ttlMs) return Promise.resolve(hit.value);
      const pending = inflight.get(key);
      if (pending) return pending;
      const job = accountTransactionsAll(accountId, opts).then(
        (value) => {
          local.set(key, { at: Date.now(), value });
          inflight.delete(key);
          return value;
        },
        (err: unknown) => {
          inflight.delete(key);
          throw err;
        },
      );
      inflight.set(key, job);
      return job;
    },
  };
}

/**
 * A per-request view over a shared source: the first load of each account and window
 * is reused for the rest of the request, so expenses and revenue classify the same
 * pages even if the shared cache expires between their two reads.
 */
export function pinnedHistory(source: AccountHistorySource): AccountHistorySource {
  const seen = new Map<string, Promise<AccountHistory>>();
  return {
    load(accountId, opts = {}) {
      const key = historyCacheKey(accountId, opts);
      let pending = seen.get(key);
      if (!pending) {
        pending = source.load(accountId, opts);
        seen.set(key, pending);
      }
      return pending;
    },
  };
}

/**
 * Process-wide history cache, same 45 second window and the same failure rule.
 * A ledger request should pass `createAccountHistoryWalk` instead, so one
 * request cannot mix two walks.
 */
export async function loadAccountHistory(
  accountId: string,
  opts: { fromTimestamp?: string; pageSize?: number; maxPages?: number } = {},
): Promise<AccountHistory> {
  const key = historyCacheKey(accountId, opts);
  const hit = historyCache.get(key);
  if (hit && Date.now() - hit.at < HISTORY_CACHE_MS) return hit.value;
  const pending = historyInflight.get(key);
  if (pending) return pending;
  const job = accountTransactionsAll(accountId, opts).then(
    (value) => {
      historyCache.set(key, { at: Date.now(), value });
      historyInflight.delete(key);
      return value;
    },
    (err: unknown) => {
      historyInflight.delete(key);
      throw err;
    },
  );
  historyInflight.set(key, job);
  return job;
}

/** Transactions at an exact consensus timestamp (used to find an account's creation record). */
export async function transactionsAtTimestamp(consensusTimestamp: string): Promise<MirrorTransaction[]> {
  const base = env.mirrorNodeUrl().replace(/\/+$/, "");
  const body = await getJson<TransactionListPage>(
    `${base}/api/v1/transactions?timestamp=${encodeURIComponent(consensusTimestamp)}`,
  );
  return body.transactions ?? [];
}

/** Poll until the transaction reaches consensus on the mirror node (or timeout). */
export async function waitForTransaction(txId: string, timeoutMs = 20_000): Promise<MirrorTransaction | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const tx = await getTransaction(txId).catch(() => undefined);
    if (tx) return tx;
    if (Date.now() > deadline) return undefined;
    await new Promise((r) => setTimeout(r, 1500));
  }
}

/**
 * Sum of network fees paid BY `accountId` (transactions where it is the fee
 * payer), over recent history. Bounded pagination so a busy account cannot
 * turn a ledger read into an unbounded crawl.
 */
/** System accounts that collect fees: node accounts, 0.0.98 and the 0.0.800-0.0.802 fee/reward accounts. */
function isFeeAccount(account: string): boolean {
  const m = /^0\.0\.(\d+)$/.exec(account);
  return !!m && Number(m[1]) < 1000;
}

/**
 * Fees one account actually paid in a transaction: the part of its debit that went to fee
 * accounts, after taking out what other (non-fee) accounts paid toward those fees. This holds for
 * a plain payer and for EVM calls sent through a JSON-RPC relay, where the relay pays a small part
 * and the signer pays the gas. Attributions across accounts never add up to more than the fee.
 */
export function feePaidBy(tx: MirrorTransaction, accountId: string): bigint {
  let debit = 0n;
  let feeCredits = 0n;
  let othersDebits = 0n;
  for (const t of tx.transfers ?? []) {
    const amt = BigInt(t.amount);
    if (t.account === accountId) {
      if (amt < 0n) debit += -amt;
    } else if (isFeeAccount(t.account)) {
      if (amt > 0n) feeCredits += amt;
    } else if (amt < 0n) {
      othersDebits += -amt;
    }
  }
  const mine = feeCredits - othersDebits;
  if (mine <= 0n) return 0n;
  return debit < mine ? debit : mine;
}

export async function networkFeesPaidBy(accountId: string, maxPages = 5): Promise<bigint> {
  const base = env.mirrorNodeUrl().replace(/\/+$/, "");
  let url: string | null =
    `${base}/api/v1/transactions?account.id=${encodeURIComponent(accountId)}&limit=100&order=desc`;
  let total = 0n;
  for (let page = 0; page < maxPages && url; page++) {
    const body: TransactionListPage = await getJson<TransactionListPage>(url);
    for (const tx of body.transactions ?? []) total += feePaidBy(tx, accountId);
    const next: string | null | undefined = body.links?.next;
    url = next ? `${base}${next}` : null;
  }
  return total;
}
