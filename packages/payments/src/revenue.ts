/**
 * Incoming HBAR to the business account, read from its mirror history since
 * the account was created. A payer counts as external only when the classifier
 * says so. Credits from the guardian, and HBAR coming back from an account we
 * paid, are left out.
 */
import { hashscanAccountUrl, hashscanTxUrl } from "@continuum/shared";
import { classifyCounterparty } from "./classify.ts";
import { parentRecords, recordedKeys } from "./expenses.ts";
import { loadAccountHistory, mirrorTxId, type MirrorTransaction } from "./mirror.ts";

export interface IncomingCredit {
  transactionId: string;
  txUrl: string;
  /** Tinybars that landed in the account. */
  amount: string;
  /** Account that sent the HBAR, when a debit names it. */
  payer?: string;
  external: boolean;
}

export interface ChainRevenue {
  accountId: string;
  accountUrl: string;
  truncated: boolean;
  external: string;
  demo: string;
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
 * HBAR that landed in `accountId` on one parent. The payer is the account with
 * the largest debit. A credit with no other debit has no payer.
 */
export function incomingCredit(tx: MirrorTransaction, accountId: string): CreditSource | undefined {
  if ((tx.nonce ?? 0) !== 0 || tx.result !== "SUCCESS") return undefined;
  const balances = netByAccount(tx);
  const landed = balances.get(accountId) ?? 0n;
  if (landed <= 0n) return undefined;
  let payer: string | undefined;
  let largest = 0n;
  for (const [account, amount] of balances) {
    if (account === accountId || amount >= 0n) continue;
    const debit = -amount;
    if (debit > largest) {
      largest = debit;
      payer = account;
    }
  }
  return { transactionId: tx.transaction_id, amount: landed, payer };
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
 * Read incoming HBAR and classify each payer. Pass `transactions` to skip the
 * mirror. No `fromTimestamp` starts at the account's creation, same as expenses.
 */
export async function readChainRevenue(
  accountId: string,
  opts: {
    fromTimestamp?: string;
    maxPages?: number;
    guardianId?: string;
    outflowPayees?: ReadonlySet<string>;
    recordedIds?: Iterable<string>;
    classify?: (payer: string) => Promise<{ external: boolean }>;
    transactions?: MirrorTransaction[];
    truncated?: boolean;
  } = {},
): Promise<ChainRevenue> {
  let txs = opts.transactions;
  let truncated = opts.truncated ?? false;
  if (!txs) {
    const history = await loadAccountHistory(accountId, {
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
  const classify = opts.classify ?? ((payer: string) => classifyCounterparty(payer));
  const known = recordedKeys(opts.recordedIds ?? []);
  const credits: IncomingCredit[] = [];
  let external = 0n;
  let demo = 0n;
  let unrecordedCount = 0;
  let unrecordedAmount = 0n;
  for (const source of sources) {
    let isExternal = false;
    if (source.payer) {
      try {
        isExternal = (await classify(source.payer)).external;
      } catch {
        isExternal = false;
      }
    }
    if (isExternal) external += source.amount;
    else demo += source.amount;
    if (!known.has(mirrorTxId(source.transactionId))) {
      unrecordedCount++;
      unrecordedAmount += source.amount;
    }
    credits.push({
      transactionId: source.transactionId,
      txUrl: hashscanTxUrl(source.transactionId),
      amount: source.amount.toString(),
      ...(source.payer ? { payer: source.payer } : {}),
      external: isExternal,
    });
  }
  return {
    accountId,
    accountUrl: hashscanAccountUrl(accountId),
    truncated,
    external: external.toString(),
    demo: demo.toString(),
    total: (external + demo).toString(),
    unrecordedCount,
    unrecordedAmount: unrecordedAmount.toString(),
    credits,
  };
}
