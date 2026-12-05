/**
 * Incoming HBAR to the business account, read from its mirror history since
 * the account was created. A credit counts as external only when it matches a
 * recorded payment the recheck classed external. A credit with no recorded
 * payment is unrecorded, never external and never demo. Demo is a recorded
 * payment the recheck did not class external. Credits from the guardian, and
 * HBAR coming back from an account we paid, are left out.
 */
import { hashscanAccountUrl, hashscanTxUrl } from "@continuum/shared";
import { feeFor, parentRecords, recordedKeys } from "./expenses.ts";
import {
  loadAccountHistory,
  mirrorTxId,
  txPayerAccount,
  type AccountHistorySource,
  type MirrorTransaction,
} from "./mirror.ts";

export interface IncomingCredit {
  transactionId: string;
  txUrl: string;
  /** Tinybars that landed in the account. */
  amount: string;
  /** Account that sent the HBAR, when a debit names it. */
  payer?: string;
  /** True only when this credit matches a recorded external payment. */
  external: boolean;
  /** True when no recorded payment matches this credit. */
  unrecorded: boolean;
}

export interface ChainRevenue {
  accountId: string;
  accountUrl: string;
  truncated: boolean;
  external: string;
  /** Recorded payments the recheck did not class external. */
  demo: string;
  /** external + demo + unrecordedAmount. That is recorded + unrecorded. */
  total: string;
  unrecordedCount: number;
  unrecordedAmount: string;
  credits: IncomingCredit[];
}

export interface CreditSource {
  transactionId: string;
  amount: bigint;
  payer?: string;
}

function netByAccount(tx: MirrorTransaction): Map<string, bigint> {
  const net = new Map<string, bigint>();
  for (const t of tx.transfers ?? []) {
    if (t.is_approval) continue;
    net.set(t.account, (net.get(t.account) ?? 0n) + BigInt(t.amount));
  }
  return net;
}

/**
 * HBAR received by `accountId` on one parent. The amount starts as the net
 * credit. When this account is the transaction payer, the fee it paid is added
 * back, so the credit is the amount sent rather than the amount after the fee.
 * The payer is the other account with the largest debit.
 */
export function incomingCredit(tx: MirrorTransaction, accountId: string): CreditSource | undefined {
  if ((tx.nonce ?? 0) !== 0 || tx.result !== "SUCCESS") return undefined;
  const balances = netByAccount(tx);
  const landed = balances.get(accountId) ?? 0n;
  if (landed <= 0n) return undefined;
  const paidFee = txPayerAccount(tx.transaction_id ?? "") === accountId ? feeFor(tx, accountId) : 0n;
  const received = landed + paidFee;
  let payer: string | undefined;
  let largest = 0n;
  for (const [account, net] of balances) {
    if (account === accountId || net >= 0n) continue;
    const debit = -net;
    if (debit > largest) {
      largest = debit;
      payer = account;
    }
  }
  return { transactionId: tx.transaction_id, amount: received, payer };
}

/** Credits that count as received. Guardian credits and refunds of our outflows are left out. */
export function selectCredits(
  txs: MirrorTransaction[],
  accountId: string,
  opts: { excludePayers?: ReadonlySet<string>; outflowPayees?: ReadonlySet<string> } = {},
): CreditSource[] {
  const exclude = opts.excludePayers ?? new Set<string>();
  const refunds = opts.outflowPayees ?? new Set<string>();
  const out: CreditSource[] = [];
  for (const tx of parentRecords(txs)) {
    // The create transaction is the opening balance, not HBAR received afterwards.
    if (tx.name === "CRYPTOCREATEACCOUNT") continue;
    const credit = incomingCredit(tx, accountId);
    if (!credit) continue;
    if (credit.payer && (exclude.has(credit.payer) || refunds.has(credit.payer))) continue;
    out.push(credit);
  }
  return out;
}

/**
 * Read incoming HBAR and split it. External is only a credit whose transaction
 * id is in `recordedExternalIds` (a recorded payment the recheck classed
 * external). A credit with no recorded payment is unrecorded, never external
 * and never demo. Any other matched credit stays demo. Pass `transactions` to
 * skip the mirror. No `fromTimestamp` starts at the account's creation, same
 * as expenses.
 */
export async function readChainRevenue(
  accountId: string,
  opts: {
    fromTimestamp?: string;
    maxPages?: number;
    guardianId?: string;
    outflowPayees?: ReadonlySet<string>;
    recordedIds?: Iterable<string>;
    /** Transaction ids of recorded revenue the recheck still classes external. */
    recordedExternalIds?: Iterable<string>;
    /** Shared with the expense read so both classify the same history. */
    history?: AccountHistorySource;
    transactions?: MirrorTransaction[];
    truncated?: boolean;
  } = {},
): Promise<ChainRevenue> {
  let txs = opts.transactions;
  let truncated = opts.truncated ?? false;
  if (!txs) {
    const source = opts.history ?? { load: loadAccountHistory };
    const history = await source.load(accountId, {
      fromTimestamp: opts.fromTimestamp,
      maxPages: opts.maxPages,
    });
    txs = history.transactions;
    truncated = history.truncated;
  }
  const exclude = new Set<string>();
  if (opts.guardianId) exclude.add(opts.guardianId);
  const sources = selectCredits(txs, accountId, {
    excludePayers: exclude,
    outflowPayees: opts.outflowPayees,
  });
  const known = recordedKeys(opts.recordedIds ?? []);
  const recordedExternal = recordedKeys(opts.recordedExternalIds ?? []);
  const credits: IncomingCredit[] = [];
  let external = 0n;
  let demo = 0n;
  let unrecordedCount = 0;
  let unrecordedAmount = 0n;
  for (const source of sources) {
    const key = mirrorTxId(source.transactionId);
    const matched = known.has(key);
    // External only when this credit is a recorded payment the recheck classed external.
    const isExternal = matched && recordedExternal.has(key);
    const unrecorded = !matched;
    if (isExternal) external += source.amount;
    else if (matched) demo += source.amount;
    else {
      unrecordedCount++;
      unrecordedAmount += source.amount;
    }
    credits.push({
      transactionId: source.transactionId,
      txUrl: hashscanTxUrl(source.transactionId),
      amount: source.amount.toString(),
      ...(source.payer ? { payer: source.payer } : {}),
      external: isExternal,
      unrecorded,
    });
  }
  return {
    accountId,
    accountUrl: hashscanAccountUrl(accountId),
    truncated,
    external: external.toString(),
    demo: demo.toString(),
    total: (external + demo + unrecordedAmount).toString(),
    unrecordedCount,
    unrecordedAmount: unrecordedAmount.toString(),
    credits,
  };
}
