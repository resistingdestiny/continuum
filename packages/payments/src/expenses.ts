/**
 * Expenses read from the business account's own chain history, not only from
 * purchases this process happened to record. Credits are ignored: revenue is
 * classified elsewhere. Child records (nonce > 0) are ignored so a parent and
 * its children are never counted twice.
 */
import { hashscanTxUrl } from "@continuum/shared";
import { configuredInputSellers } from "./config.ts";
import {
  accountTransactionsAll,
  feePaidBy,
  mirrorTxId,
  pickConsensusTransaction,
  txPayerAccount,
  type MirrorTransaction,
} from "./mirror.ts";

export type ExpenseKind = "paidInput" | "networkFee" | "otherOutflow";

export interface ChainExpense {
  kind: ExpenseKind;
  /** Tinybars that left the business account for this item. */
  amount: string;
  transactionId: string;
  txUrl: string;
  consensusTimestamp?: string;
  /** Consensus result of the parent record (`SUCCESS`, or the failure name). */
  result?: string;
  /** Account the debit left. Set so a guardian fee can be told from a business fee. */
  account?: string;
  /** Seller, for a paid input; the other party, for any other outflow. */
  counterparty?: string;
}

export interface ChainExpenses {
  accountId: string;
  /** Inclusive lower bound, when one was requested. Absent means the whole history. */
  fromTimestamp?: string;
  /** `fromTimestamp`, or `"full history"` when no bound was set. */
  window: string;
  /** True when the mirror page cap was hit and more pages remain. */
  truncated: boolean;
  /** Transaction pages fetched to build this view. */
  pages: number;
  paidInputs: ChainExpense[];
  networkFees: ChainExpense[];
  otherOutflows: ChainExpense[];
  paidInputsTotal: string;
  networkFeesTotal: string;
  otherOutflowsTotal: string;
}

/**
 * One parent per transaction id and consensus time. A payer can reuse a
 * valid-start, so the timestamp is part of the key. `@` and dash forms of the
 * same id collapse. A failed parent is kept: its fee was still paid.
 */
export function parentKey(tx: MirrorTransaction): string {
  return `${mirrorTxId(tx.transaction_id)}|${tx.consensus_timestamp ?? ""}`;
}

export function parentRecords(txs: MirrorTransaction[]): MirrorTransaction[] {
  const byKey = new Map<string, MirrorTransaction[]>();
  for (const tx of txs) {
    if ((tx.nonce ?? 0) !== 0) continue;
    if (!tx.transaction_id) continue;
    const key = parentKey(tx);
    const group = byKey.get(key) ?? [];
    group.push(tx);
    byKey.set(key, group);
  }
  const out: MirrorTransaction[] = [];
  for (const group of byKey.values()) {
    const picked = pickConsensusTransaction(group);
    if (picked) out.push(picked);
  }
  return out;
}

/** Both id forms (`0.0.x@s.n` and `0.0.x-s-n`) collapse to the mirror form. */
export function recordedKeys(ids: Iterable<string>): Set<string> {
  const keys = new Set<string>();
  for (const id of ids) if (id) keys.add(mirrorTxId(id));
  return keys;
}

function netByAccount(tx: MirrorTransaction): Map<string, bigint> {
  const net = new Map<string, bigint>();
  for (const t of tx.transfers ?? []) {
    if (t.is_approval) continue;
    net.set(t.account, (net.get(t.account) ?? 0n) + BigInt(t.amount));
  }
  return net;
}

function item(
  kind: ExpenseKind,
  amount: bigint,
  tx: MirrorTransaction,
  accountId: string,
  counterparty?: string,
): ChainExpense {
  return {
    kind,
    amount: amount.toString(),
    transactionId: tx.transaction_id,
    txUrl: hashscanTxUrl(tx.transaction_id),
    consensusTimestamp: tx.consensus_timestamp,
    result: tx.result,
    account: accountId,
    ...(counterparty ? { counterparty } : {}),
  };
}

/**
 * Fee this account paid. When it is the transaction-id payer, the fee is
 * `charged_tx_fee` even if the account's net HBAR went up (it paid the fee
 * and received a larger credit). Any other account keeps the transfer share,
 * which is what a relayed EVM call charges the signer.
 */
export function feeFor(tx: MirrorTransaction, accountId: string): bigint {
  const payer = txPayerAccount(tx.transaction_id ?? "");
  if (payer === accountId && typeof tx.charged_tx_fee === "number") return BigInt(tx.charged_tx_fee);
  return feePaidBy(tx, accountId);
}

/** Network fees in a chain view that left one account. Same total the ledger and reconcile report. */
export function feesByAccount(chain: ChainExpenses, accountId: string | undefined): string {
  if (!accountId) return "0";
  return chain.networkFees
    .filter((item) => item.account === accountId)
    .reduce((acc, item) => acc + BigInt(item.amount), 0n)
    .toString();
}

/**
 * Split one parent transaction into the HBAR that left `accountId`.
 * The network fee comes from `feeFor`. What remains of the account's net
 * debit is a payment: to a known input seller, or to someone else.
 */
export function classifyDebit(
  tx: MirrorTransaction,
  accountId: string,
  sellers: ReadonlySet<string>,
): ChainExpense[] {
  if ((tx.nonce ?? 0) !== 0) return [];
  const fee = feeFor(tx, accountId);
  // A failed transaction still charges a fee. It moved no value, so the fee is
  // the only thing that left the account.
  if (tx.result !== "SUCCESS") return fee > 0n ? [item("networkFee", fee, tx, accountId)] : [];
  const net = netByAccount(tx);
  const accountNet = net.get(accountId) ?? 0n;

  const out: ChainExpense[] = [];
  if (fee > 0n) out.push(item("networkFee", fee, tx, accountId));
  // A net credit is not a value outflow. The fee, if this account paid it, was
  // already recorded above.
  if (accountNet >= 0n) return out;

  // Net debit already includes the fee. The rest is value that left the account.
  const value = -accountNet - fee;
  if (value <= 0n) return out;

  const credits: { account: string; amount: bigint }[] = [];
  for (const [account, amount] of net) {
    if (account === accountId || amount <= 0n) continue;
    // Fee-account credits are the fee itself, already counted.
    if (fee > 0n && isSystemFeeCredit(account)) continue;
    credits.push({ account, amount });
  }
  // Largest credit first, so a seller paid alongside a dust change still matches.
  credits.sort((a, b) => (a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : 0));

  let remaining = value;
  for (const credit of credits) {
    if (remaining <= 0n) break;
    const share = credit.amount < remaining ? credit.amount : remaining;
    const kind: ExpenseKind = sellers.has(credit.account) ? "paidInput" : "otherOutflow";
    out.push(item(kind, share, tx, accountId, credit.account));
    remaining -= share;
  }
  if (remaining > 0n) out.push(item("otherOutflow", remaining, tx, accountId));
  return out;
}

/** Fee and staking accounts. Value sent to one of these is a fee, not a payment. */
function isSystemFeeCredit(account: string): boolean {
  const m = /^0\.0\.(\d+)$/.exec(account);
  return !!m && Number(m[1]) < 1000;
}

function total(items: ChainExpense[]): string {
  return items.reduce((acc, i) => acc + BigInt(i.amount), 0n).toString();
}

export function summarizeExpenses(
  accountId: string,
  items: ChainExpense[],
  fromTimestamp?: string,
  truncated = false,
  pages = 0,
): ChainExpenses {
  const paidInputs = items.filter((i) => i.kind === "paidInput");
  const networkFees = items.filter((i) => i.kind === "networkFee");
  const otherOutflows = items.filter((i) => i.kind === "otherOutflow");
  return {
    accountId,
    fromTimestamp,
    window: fromTimestamp ?? "full history",
    truncated,
    pages,
    paidInputs,
    networkFees,
    otherOutflows,
    paidInputsTotal: total(paidInputs),
    networkFeesTotal: total(networkFees),
    otherOutflowsTotal: total(otherOutflows),
  };
}

/** Sellers already named by recorded paid-input entries, plus the config list. */
export function inputSellersFrom(payees: string[]): Set<string> {
  const sellers = configuredInputSellers();
  for (const id of payees) {
    if (/^\d+\.\d+\.\d+$/.test(id)) sellers.add(id);
  }
  return sellers;
}

/**
 * Read the business account's transactions and classify every HBAR debit.
 * No `fromTimestamp` means the account's whole history.
 */
export async function readChainExpenses(
  accountId: string,
  opts: { fromTimestamp?: string; sellers?: ReadonlySet<string>; maxPages?: number } = {},
): Promise<ChainExpenses> {
  const sellers = opts.sellers ?? configuredInputSellers();
  const history = await accountTransactionsAll(accountId, {
    fromTimestamp: opts.fromTimestamp,
    maxPages: opts.maxPages,
  });
  const items = parentRecords(history.transactions).flatMap((tx) => classifyDebit(tx, accountId, sellers));
  return summarizeExpenses(accountId, items, opts.fromTimestamp, history.truncated, history.pages);
}

/** Value moving between the two accounts is not an expense of the pair. Fees stay. */
function outsideThePair(items: ChainExpense[], otherId: string | undefined): ChainExpense[] {
  if (!otherId) return items;
  return items.filter((item) => item.kind === "networkFee" || item.counterparty !== otherId);
}

/**
 * Business account plus guardian. Guardian fees are added; value that left the
 * guardian is an other outflow, never a paid input. A transfer from one of the
 * two accounts to the other is dropped (the fee on it still counts). Each
 * item keeps `account`.
 */
export function combineAccountExpenses(business: ChainExpenses, guardian?: ChainExpenses): ChainExpenses {
  const otherId = guardian && guardian.accountId !== business.accountId ? guardian.accountId : undefined;
  const fees = [...business.networkFees];
  const paid = outsideThePair(business.paidInputs, otherId);
  const other = outsideThePair(business.otherOutflows, otherId);
  if (otherId && guardian) {
    fees.push(...guardian.networkFees);
    other.push(
      ...outsideThePair(guardian.otherOutflows, business.accountId),
      ...outsideThePair(guardian.paidInputs, business.accountId).map((item) => ({
        ...item,
        kind: "otherOutflow" as const,
      })),
    );
  }
  const summary = summarizeExpenses(
    business.accountId,
    [...paid, ...fees, ...other],
    business.fromTimestamp,
    business.truncated || (guardian?.truncated ?? false),
    business.pages + (guardian && guardian.accountId !== business.accountId ? guardian.pages : 0),
  );
  return { ...summary, window: business.window };
}

const CHAIN_CACHE_MS = 60_000;
const chainCache = new Map<string, { at: number; value: ChainExpenses }>();
const chainInflight = new Map<string, Promise<ChainExpenses>>();

/** One key for the cache and the in-flight map: account, window, sellers, page cap. */
export function chainCacheKey(
  accountId: string,
  opts: { fromTimestamp?: string; sellers?: ReadonlySet<string>; maxPages?: number } = {},
): string {
  const sellers = opts.sellers ? [...opts.sellers].sort().join(",") : "";
  return `${accountId}|${opts.fromTimestamp ?? ""}|${sellers}|${opts.maxPages ?? ""}`;
}

/**
 * Same read as `readChainExpenses`, reused for 60 seconds per account and
 * window. A failed read is not stored, so the next call tries again.
 */
export async function loadChainExpenses(
  accountId: string,
  opts: { fromTimestamp?: string; sellers?: ReadonlySet<string>; maxPages?: number } = {},
): Promise<ChainExpenses> {
  const key = chainCacheKey(accountId, opts);
  const hit = chainCache.get(key);
  if (hit && Date.now() - hit.at < CHAIN_CACHE_MS) return hit.value;
  const pending = chainInflight.get(key);
  if (pending) return pending;
  const job = readChainExpenses(accountId, opts).then(
    (value) => {
      chainCache.set(key, { at: Date.now(), value });
      chainInflight.delete(key);
      return value;
    },
    (err: unknown) => {
      chainInflight.delete(key);
      throw err;
    },
  );
  chainInflight.set(key, job);
  return job;
}
