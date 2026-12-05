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
  pickConsensusTransaction,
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
  /** Seller, for a paid input; the other party, for any other outflow. */
  counterparty?: string;
}

export interface ChainExpenses {
  accountId: string;
  fromTimestamp?: string;
  paidInputs: ChainExpense[];
  networkFees: ChainExpense[];
  otherOutflows: ChainExpense[];
  paidInputsTotal: string;
  networkFeesTotal: string;
  otherOutflowsTotal: string;
}

/**
 * Mirror consensus time just before the earliest recorded entry. The row is
 * written after the transaction reaches consensus, so the bound sits two
 * minutes earlier and the query is inclusive.
 */
export function earliestEntryTimestamp(timestamps: (string | undefined)[]): string | undefined {
  const nums = timestamps
    .map((t) => (t ? Date.parse(t) : NaN))
    .filter((n) => Number.isFinite(n));
  if (nums.length === 0) return undefined;
  const earliest = Math.min(...nums) - 120_000;
  const seconds = Math.floor(earliest / 1000);
  const nanos = (earliest % 1000) * 1_000_000;
  return `${seconds}.${String(nanos).padStart(9, "0")}`;
}

/** Parent records only, one per transaction id, SUCCESS preferred. */
export function parentRecords(txs: MirrorTransaction[]): MirrorTransaction[] {
  const byId = new Map<string, MirrorTransaction[]>();
  for (const tx of txs) {
    if ((tx.nonce ?? 0) !== 0) continue;
    const id = tx.transaction_id;
    if (!id) continue;
    const group = byId.get(id) ?? [];
    group.push(tx);
    byId.set(id, group);
  }
  const out: MirrorTransaction[] = [];
  for (const group of byId.values()) {
    const picked = pickConsensusTransaction(group);
    if (picked && picked.result === "SUCCESS") out.push(picked);
  }
  return out;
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
  counterparty?: string,
): ChainExpense {
  return {
    kind,
    amount: amount.toString(),
    transactionId: tx.transaction_id,
    txUrl: hashscanTxUrl(tx.transaction_id),
    consensusTimestamp: tx.consensus_timestamp,
    ...(counterparty ? { counterparty } : {}),
  };
}

/**
 * Split one parent transaction into the HBAR that left `accountId`.
 * The network fee comes from `feePaidBy`. What remains of the account's net
 * debit is a payment: to a known input seller, or to someone else.
 */
export function classifyDebit(
  tx: MirrorTransaction,
  accountId: string,
  sellers: ReadonlySet<string>,
): ChainExpense[] {
  if ((tx.nonce ?? 0) !== 0) return [];
  if (tx.result !== "SUCCESS") return [];
  const net = netByAccount(tx);
  const accountNet = net.get(accountId) ?? 0n;
  if (accountNet >= 0n) return [];

  const fee = feePaidBy(tx, accountId);
  const out: ChainExpense[] = [];
  if (fee > 0n) out.push(item("networkFee", fee, tx));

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
    out.push(item(kind, share, tx, credit.account));
    remaining -= share;
  }
  if (remaining > 0n) out.push(item("otherOutflow", remaining, tx));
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

export function summarizeExpenses(accountId: string, items: ChainExpense[], fromTimestamp?: string): ChainExpenses {
  const paidInputs = items.filter((i) => i.kind === "paidInput");
  const networkFees = items.filter((i) => i.kind === "networkFee");
  const otherOutflows = items.filter((i) => i.kind === "otherOutflow");
  return {
    accountId,
    fromTimestamp,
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
 * `fromTimestamp` overrides the default (the caller passes the earliest
 * ledger entry's consensus time, or omits it to read the whole history).
 */
export async function readChainExpenses(
  accountId: string,
  opts: { fromTimestamp?: string; sellers?: ReadonlySet<string>; maxPages?: number } = {},
): Promise<ChainExpenses> {
  const sellers = opts.sellers ?? configuredInputSellers();
  const txs = await accountTransactionsAll(accountId, {
    fromTimestamp: opts.fromTimestamp,
    maxPages: opts.maxPages,
  });
  const items = parentRecords(txs).flatMap((tx) => classifyDebit(tx, accountId, sellers));
  return summarizeExpenses(accountId, items, opts.fromTimestamp);
}
