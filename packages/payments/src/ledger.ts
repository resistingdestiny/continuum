/**
 * Revenue/cost ledger. Payments are stored as PaymentRecord docs keyed by their
 * Hedera transaction id (insertOnce gives replay protection). Whether revenue
 * counts as external is decided by classifyCounterparty() (see classify.ts),
 * which fails closed: anything unverified is demo, never external. Chain
 * external is narrower: only a credit that matches one of those recorded
 * payments. Unmatched chain credits are unrecorded.
 */
import {
  env,
  hashscanTxUrl,
  nowIso,
  store,
  PaymentRecord as PaymentRecordSchema,
  type Ledger,
  type LedgerSummary,
  type PaymentRecord,
} from "@continuum/shared";
import { HBAR_ASSET, HBAR_DECIMALS } from "./config.ts";
import { classifyCounterparty } from "./classify.ts";
import {
  createAccountHistoryWalk,
  pinnedHistory,
  getTransaction,
  mirrorTxId,
  networkFeesPaidBy,
  txPayerAccount,
  type AccountHistorySource,
  type MirrorTransaction,
} from "./mirror.ts";
import {
  combineAccountExpenses,
  feesByAccount,
  inputSellersFrom,
  loadChainExpenses,
  recordedKeys,
  type ChainExpense,
  type ChainExpenses,
} from "./expenses.ts";
import { readChainRevenue, type ChainRevenue } from "./revenue.ts";

export const ledger: Ledger = {
  async record(p: PaymentRecord): Promise<void> {
    store.put("payment", p.paymentId, PaymentRecordSchema.parse(p));
  },
  async list(filter?: { direction?: "revenue" | "expense" }): Promise<PaymentRecord[]> {
    const all = store.list<PaymentRecord>("payment", { limit: 1000 });
    // One entry per (direction, transaction): the gate may store a settled payment under both the
    // payload tx id and the facilitator's tx id, and that must never count twice.
    const seen = new Set<string>();
    const unique = all.filter((p) => {
      const k = `${p.direction}:${p.transactionId || p.paymentId}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    return filter?.direction ? unique.filter((p) => p.direction === filter.direction) : unique;
  },
};

function sum(records: PaymentRecord[], pred: (p: PaymentRecord) => boolean): bigint {
  return records.reduce((acc, p) => (pred(p) && p.settlementStatus === "settled" ? acc + BigInt(p.amount) : acc), 0n);
}

/**
 * Network fees Continuum itself pays: the business account (HCS submits, local
 * facilitator fee payments) plus the guardian account (freeze/revoke/rotate).
 * Read live from the mirror node; "0" when the mirror node is unreachable.
 */
async function ownNetworkFeesTinybars(): Promise<bigint> {
  const accounts = [env.opt("CONTINUUM_ACCOUNT_ID"), env.opt("CONTINUUM_GUARDIAN_ACCOUNT_ID")].filter(
    (a): a is string => !!a,
  );
  let total = 0n;
  for (const a of accounts) total += await networkFeesPaidBy(a);
  return total;
}

/**
 * Re-classify revenue entries currently marked external, so a late
 * markBuilderAccount (or a corrected provenance read) moves them back to demo.
 * Classification results are cached in the store, so this is cheap after the
 * first pass; a record that flips is updated in place.
 */
async function recheckExternalRevenue(entries: PaymentRecord[]): Promise<PaymentRecord[]> {
  const out: PaymentRecord[] = [];
  for (const p of entries) {
    if (p.direction !== "revenue" || !p.externalCounterparty) {
      out.push(p);
      continue;
    }
    const cls = await classifyCounterparty(p.customerAccount);
    if (cls.external) {
      out.push(p);
      continue;
    }
    const corrected: PaymentRecord = {
      ...p,
      externalCounterparty: false,
      counterpartyLabel: `reclassified: ${cls.reason}`,
    };
    store.put("payment", p.paymentId, corrected);
    out.push(corrected);
  }
  return out;
}

/**
 * Window for the chain read. Expenses and incoming credits use this same start.
 * Default is the account's whole history. `LEDGER_EXPENSE_FROM` (or an explicit
 * override) narrows both. Unset means from the beginning for both.
 */
export function chainHistoryStart(override?: string): string | undefined {
  if (override) return override;
  const from = process.env.LEDGER_EXPENSE_FROM?.trim();
  return from ? from : undefined;
}

/**
 * Expenses from the chain history of the business account and the guardian.
 * Paid inputs are HBAR the business account sent to a known seller. Network
 * fees are both accounts' fee shares. Value that left the guardian is an
 * other outflow. Recorded entries stay on the summary so a purchase can still
 * be linked to its local record.
 */
export async function chainExpenseView(
  entries: PaymentRecord[],
  opts: { fromTimestamp?: string; history?: AccountHistorySource } = {},
): Promise<ChainExpenses | undefined> {
  const accountId = env.opt("CONTINUUM_ACCOUNT_ID");
  if (!accountId) return undefined;
  const fromTimestamp = chainHistoryStart(opts.fromTimestamp);
  const sellers = inputSellersFrom(
    entries
      .filter((p) => p.direction === "expense" && p.serviceType === "external_input")
      .map((p) => p.serviceProviderAccount),
  );
  const business = await loadChainExpenses(accountId, { fromTimestamp, sellers, history: opts.history });
  const guardianId = env.opt("CONTINUUM_GUARDIAN_ACCOUNT_ID");
  if (!guardianId || guardianId === accountId) return business;
  const guardian = await loadChainExpenses(guardianId, { fromTimestamp, sellers, history: opts.history });
  return combineAccountExpenses(business, guardian);
}

/** Payees of recorded expenses, plus the guardian. Credits from them are not revenue. */
function outflowPayees(entries: PaymentRecord[], guardianId: string | undefined): Set<string> {
  const payees = new Set<string>();
  if (guardianId) payees.add(guardianId);
  for (const p of entries) {
    if (p.direction === "expense" && /^\d+\.\d+\.\d+$/.test(p.serviceProviderAccount)) {
      payees.add(p.serviceProviderAccount);
    }
  }
  return payees;
}

/**
 * Incoming HBAR since the business account was created. External only when the
 * credit matches a recorded payment this recheck still classes external.
 * Unmatched credits are unrecorded, never external. Guardian credits and
 * refunds of our own outflows are left out.
 */
export async function chainRevenueView(
  entries: PaymentRecord[],
  extraPayees?: Iterable<string>,
  history?: AccountHistorySource,
  fromTimestamp?: string,
): Promise<ChainRevenue | undefined> {
  const accountId = env.opt("CONTINUUM_ACCOUNT_ID");
  if (!accountId) return undefined;
  const guardianId = env.opt("CONTINUUM_GUARDIAN_ACCOUNT_ID");
  const payees = outflowPayees(entries, guardianId);
  for (const id of extraPayees ?? []) if (/^\d+\.\d+\.\d+$/.test(id)) payees.add(id);
  const revenue = entries.filter((p) => p.direction === "revenue" && p.settlementStatus === "settled");
  return readChainRevenue(accountId, {
    fromTimestamp: chainHistoryStart(fromTimestamp),
    guardianId,
    outflowPayees: payees,
    recordedIds: revenue.flatMap((p) => [p.transactionId, p.paymentId]),
    recordedExternalIds: revenue
      .filter((p) => p.externalCounterparty)
      .flatMap((p) => [p.transactionId, p.paymentId]),
    history,
  });
}

/** One history walk for the process, so repeated ledger reads inside 45 s do not walk the mirror again. */
const sharedHistory = createAccountHistoryWalk();

export async function ledgerSummary(): Promise<LedgerSummary> {
  const entries = await recheckExternalRevenue(await ledger.list());
  let chain: ChainExpenses | undefined;
  let incoming: ChainRevenue | undefined;
  let feesNote: string | undefined;
  let source: "chain" | "recorded" = "recorded";
  // The shared walk is cached for 45 s across requests; the pinned view keeps this
  // request on one walk, so revenue and expenses classify the same pages.
  const history = pinnedHistory(sharedHistory);
  const fromTimestamp = chainHistoryStart();
  try {
    chain = await chainExpenseView(entries, { fromTimestamp, history });
    if (chain) source = "chain";
  } catch {
    feesNote = "mirror node unreachable; expenses taken from recorded entries only";
  }
  try {
    const paidTo = chain
      ? [...chain.paidInputs, ...chain.otherOutflows].map((item) => item.counterparty).filter((id): id is string => !!id)
      : [];
    incoming = await chainRevenueView(entries, paidTo, history, fromTimestamp);
  } catch {
    feesNote = feesNote ? `${feesNote}; incoming HBAR could not be read` : "incoming HBAR could not be read";
  }
  if (chain?.truncated) {
    const trunc = "expenses may be incomplete";
    feesNote = feesNote ? `${feesNote}; ${trunc}` : trunc;
  }
  let networkFees = chain?.networkFeesTotal;
  if (networkFees === undefined) {
    try {
      networkFees = (await ownNetworkFeesTinybars()).toString();
    } catch {
      networkFees = "0";
      feesNote ??= "mirror node unreachable; network fees not included";
    }
  }
  const summary: LedgerSummary & {
    expenses: LedgerSummary["expenses"] & {
      source: "chain" | "recorded";
      paidInputCount?: number;
      otherOutflows?: string;
      otherOutflowCount?: number;
      chain?: {
        paidInputs: ChainExpense[];
        networkFees: ChainExpense[];
        otherOutflows: ChainExpense[];
      };
    };
  } = {
    asOf: nowIso(),
    revenue: {
      external: sum(entries, (p) => p.direction === "revenue" && p.externalCounterparty).toString(),
      demo: sum(entries, (p) => p.direction === "revenue" && !p.externalCounterparty).toString(),
      ...(incoming
        ? {
            chain: {
              external: incoming.external,
              demo: incoming.demo,
              total: incoming.total,
              unrecordedCount: incoming.unrecordedCount,
              unrecordedAmount: incoming.unrecordedAmount,
              truncated: incoming.truncated,
              accountUrl: incoming.accountUrl,
            },
          }
        : {}),
    },
    expenses: {
      source,
      paidInputs: chain?.paidInputsTotal ?? sum(entries, (p) => p.direction === "expense").toString(),
      networkFees,
      ...(chain
        ? {
            paidInputCount: chain.paidInputs.length,
            otherOutflows: chain.otherOutflowsTotal,
            otherOutflowCount: chain.otherOutflows.length,
            window: chain.window,
            chain: {
              paidInputs: chain.paidInputs,
              networkFees: chain.networkFees,
              otherOutflows: chain.otherOutflows,
            },
          }
        : {}),
    },
    asset: "HBAR",
    assetDecimals: HBAR_DECIMALS,
    entries,
  };
  if (feesNote) {
    (summary as unknown as Record<string, unknown>).note = feesNote;
  }
  return summary;
}

export interface ReconcileMismatch {
  paymentId: string;
  check: string;
  expected: string;
  actual: string;
}
/** A chain debit with no local ledger entry. Reported, not a failure. */
export interface UnrecordedDebit {
  transactionId: string;
  txUrl: string;
  kind: ChainExpense["kind"];
  amount: string;
  /** Account the debit left (business or guardian). */
  account?: string;
  counterparty?: string;
}

export interface ChainReadStatus {
  ok: boolean;
  error?: string;
  truncated: boolean;
}

export interface ReconcileReport {
  checkedAt: string;
  mirrorNode: string;
  recordsChecked: number;
  settled: number;
  mismatches: ReconcileMismatch[];
  /** Records whose mirror-node read failed (timeout, 5xx): neither confirmed nor counted as missing. */
  unreadable: { paymentId: string; error: string }[];
  /** Chain debits of the business or guardian account with no local ledger entry. */
  unrecorded: UnrecordedDebit[];
  /** Whether the chain-history read that feeds `unrecorded` succeeded. */
  chainRead: ChainReadStatus;
  networkFeesTinybars: { continuum: string; guardian: string };
  ok: boolean;
}

function checkTransfers(
  tx: MirrorTransaction,
  p: PaymentRecord,
  mismatches: ReconcileMismatch[],
): void {
  const push = (check: string, expected: string, actual: string) =>
    mismatches.push({ paymentId: p.paymentId, check, expected, actual });
  if (tx.result !== "SUCCESS") push("success", "SUCCESS", tx.result);
  if (p.asset === "HBAR" || p.asset === HBAR_ASSET) {
    // The mirror node returns net per-account amounts. When an account is also
    // the transaction's fee payer (local facilitator mode), its net includes
    // the network fee; adjust the expectation instead of false-mismatching.
    const feePayer = txPayerAccount(tx.transaction_id ?? "");
    const fee = BigInt(tx.charged_tx_fee ?? 0);
    const net = new Map<string, bigint>();
    for (const t of tx.transfers ?? []) {
      if (t.is_approval) continue;
      net.set(t.account, (net.get(t.account) ?? 0n) + BigInt(t.amount));
    }
    const expect = (account: string, amount: bigint): bigint =>
      amount - (account === feePayer ? fee : 0n);
    const amount = BigInt(p.amount);
    const payerNet = net.get(p.customerAccount);
    const payeeNet = net.get(p.serviceProviderAccount);
    if (payerNet === undefined) push("payer debit", `-${p.amount} from ${p.customerAccount}`, "no transfer from payer");
    else if (payerNet !== expect(p.customerAccount, -amount)) push("payer debit", expect(p.customerAccount, -amount).toString(), payerNet.toString());
    if (payeeNet === undefined) push("payee credit", `+${p.amount} to ${p.serviceProviderAccount}`, "no transfer to payee");
    else if (payeeNet !== expect(p.serviceProviderAccount, amount)) push("payee credit", expect(p.serviceProviderAccount, amount).toString(), payeeNet.toString());
  } else {
    const transfers = (tx.token_transfers ?? []).filter((t) => t.token_id === p.asset && !t.is_approval);
    const debit = transfers.find((t) => t.account === p.customerAccount);
    const credit = transfers.find((t) => t.account === p.serviceProviderAccount);
    if (!debit || debit.amount !== -Number(p.amount)) push("payer token debit", `-${p.amount} of ${p.asset}`, JSON.stringify(debit ?? null));
    if (!credit || credit.amount !== Number(p.amount)) push("payee token credit", `+${p.amount} of ${p.asset}`, JSON.stringify(credit ?? null));
  }
}

/**
 * Apply a mirror-node read to a stored record. A pending payment that the
 * mirror node now shows as SUCCESS is upgraded to settled (so a timed-out
 * confirmation still lands in the books). A pending payment the mirror node
 * shows as failed is marked failed. A record the mirror node does not know
 * yet is left as-is.
 */
export function applyMirrorConfirmation(p: PaymentRecord, tx: MirrorTransaction | undefined): PaymentRecord {
  if (!tx || p.settlementStatus === "settled" || p.settlementStatus === "failed") return p;
  if (tx.result === "SUCCESS") {
    const upgraded: PaymentRecord = {
      ...p,
      settlementStatus: "settled",
      memo: p.memo ? `${p.memo}; confirmed by reconcile` : "confirmed by reconcile",
    };
    store.put("payment", p.paymentId, upgraded);
    return upgraded;
  }
  const failed: PaymentRecord = {
    ...p,
    settlementStatus: "failed",
    memo: p.memo ? `${p.memo}; on-chain result ${tx.result}` : `on-chain result ${tx.result}`,
  };
  store.put("payment", p.paymentId, failed);
  return failed;
}

/**
 * Re-check every settled and pending ledger record against the mirror node:
 * the tx exists, succeeded, and moves exactly the recorded amount from payer
 * to payee. Pending records are upgraded when the mirror node confirms them,
 * so a settle whose confirmation timed out is not lost. Also totals
 * Continuum's own network fees (business + guardian accounts).
 */
export async function reconcile(): Promise<ReconcileReport> {
  const entries = (await ledger.list()).filter(
    (p) => p.settlementStatus === "settled" || p.settlementStatus === "pending",
  );
  const mismatches: ReconcileMismatch[] = [];
  let settled = 0;
  const unreadable: { paymentId: string; error: string }[] = [];
  for (const raw of entries) {
    let tx: MirrorTransaction | undefined;
    try {
      tx = await getTransaction(raw.transactionId);
    } catch (e) {
      // A failed read says nothing about the payment; keep it apart from "not found".
      unreadable.push({ paymentId: raw.paymentId, error: e instanceof Error ? e.message.slice(0, 160) : "mirror read failed" });
      continue;
    }
    const p = applyMirrorConfirmation(raw, tx);
    if (!tx && p.settlementStatus === "pending") {
      // Still invisible. Not a mismatch: the background poller and the next
      // reconcile pass will try again. The tx id stays usable for a retry.
      continue;
    }
    if (!tx) {
      mismatches.push({ paymentId: p.paymentId, check: "mirror node has transaction", expected: p.transactionId, actual: "not found" });
      continue;
    }
    if (p.settlementStatus !== "settled") {
      mismatches.push({ paymentId: p.paymentId, check: "success", expected: "SUCCESS", actual: tx.result });
      continue;
    }
    settled++;
    checkTransfers(tx, p, mismatches);
  }
  const continuum = env.opt("CONTINUUM_ACCOUNT_ID");
  const guardian = env.opt("CONTINUUM_GUARDIAN_ACCOUNT_ID");
  // Chain debits with no local entry are reported, never treated as a failure.
  // `ok` stays about recorded entries matching what the chain shows. A failed
  // chain read is visible on `chainRead` rather than looking like a clean match.
  // Fees come from that same view, grouped by account, so they match /api/ledger.
  let unrecorded: UnrecordedDebit[] = [];
  let chainRead: ChainReadStatus = { ok: false, truncated: false, error: "no business account" };
  let chain: ChainExpenses | undefined;
  if (continuum) {
    try {
      chain = await chainExpenseView(entries, { history: pinnedHistory(sharedHistory), fromTimestamp: chainHistoryStart() });
      if (chain) {
        chainRead = { ok: true, truncated: chain.truncated };
        const known = recordedKeys(entries.flatMap((p) => [p.transactionId, p.paymentId]));
        unrecorded = [...chain.paidInputs, ...chain.networkFees, ...chain.otherOutflows]
          .filter((d) => !known.has(mirrorTxId(d.transactionId)))
          .map((d) => ({
            transactionId: d.transactionId,
            txUrl: d.txUrl,
            kind: d.kind,
            amount: d.amount,
            ...(d.account ? { account: d.account } : {}),
            ...(d.counterparty ? { counterparty: d.counterparty } : {}),
          }));
      } else {
        chainRead = { ok: false, truncated: false, error: "no business account" };
      }
    } catch (e) {
      chainRead = {
        ok: false,
        truncated: false,
        error: e instanceof Error ? e.message.slice(0, 160) : "chain read failed",
      };
    }
  }
  const fees = chain
    ? { continuum: feesByAccount(chain, continuum), guardian: feesByAccount(chain, guardian) }
    : {
        continuum: continuum ? (await networkFeesPaidBy(continuum).catch(() => 0n)).toString() : "0",
        guardian: guardian ? (await networkFeesPaidBy(guardian).catch(() => 0n)).toString() : "0",
      };
  return {
    checkedAt: nowIso(),
    mirrorNode: env.mirrorNodeUrl(),
    recordsChecked: entries.length,
    settled,
    mismatches,
    unreadable,
    unrecorded,
    chainRead,
    networkFeesTinybars: fees,
    ok: mismatches.length === 0 && unreadable.length === 0,
  };
}

export function paymentTxUrl(transactionId: string): string {
  return hashscanTxUrl(transactionId);
}
