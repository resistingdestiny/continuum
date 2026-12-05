/**
 * Incoming HBAR from a fixture history. No network.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createAccountHistoryWalk, type MirrorTransaction } from "../src/mirror.ts";
import { classifyDebit, readChainExpenses } from "../src/expenses.ts";
import { chainHistoryStart } from "../src/ledger.ts";
import { incomingCredit, readChainRevenue, selectCredits } from "../src/revenue.ts";

const BUSINESS = "0.0.5001";
const GUARDIAN = "0.0.6001";
const PAYER = "0.0.7777";
const SELLER = "0.0.4242";

function tx(partial: Partial<MirrorTransaction> & { transaction_id: string }): MirrorTransaction {
  return { result: "SUCCESS", nonce: 0, ...partial };
}

test("a credit the account itself paid includes the fee already counted as an expense", () => {
  const selfPaid = tx({
    transaction_id: "0.0.5001-1796465406-463407843",
    name: "CRYPTOTRANSFER",
    charged_tx_fee: 442_105,
    transfers: [
      { account: "0.0.802", amount: 442_105 },
      { account: BUSINESS, amount: 99_557_895 },
      { account: "0.0.9002", amount: -100_000_000 },
    ],
  });
  const credit = incomingCredit(selfPaid, BUSINESS);
  assert.equal(credit?.amount, 100_000_000n);
  assert.equal(credit?.payer, "0.0.9002");
  const fee = classifyDebit(selfPaid, BUSINESS, new Set([SELLER])).find((item) => item.kind === "networkFee");
  assert.equal(fee?.amount, "442105");
  // The fee is in the credit and in expenses once each, not subtracted twice.
  assert.equal((credit?.amount ?? 0n) - BigInt(fee?.amount ?? "0"), 99_557_895n);
});

test("a credit is the amount that landed, paid by the largest debit", () => {
  const payment = tx({
    transaction_id: "0.0.7777-1700000001-000000000",
    charged_tx_fee: 100_000,
    transfers: [
      { account: PAYER, amount: -1_000_000 },
      { account: BUSINESS, amount: 900_000 },
      { account: "0.0.98", amount: 100_000 },
    ],
  });
  const credit = incomingCredit(payment, BUSINESS);
  assert.equal(credit?.amount, 900_000n);
  assert.equal(credit?.payer, PAYER);
});

test("the account creation credit is the opening balance, not revenue", () => {
  const created = tx({
    transaction_id: "0.0.10348741@1.000000000",
    name: "CRYPTOCREATEACCOUNT",
    transfers: [
      { account: "0.0.10348741", amount: -3_000_000_000 },
      { account: BUSINESS, amount: 3_000_000_000 },
    ],
  });
  assert.equal(selectCredits([created], BUSINESS).length, 0);
});

test("guardian credits and refunds of our outflows are left out", () => {
  const fromGuardian = tx({
    transaction_id: "0.0.6001@1.000000000",
    transfers: [
      { account: GUARDIAN, amount: -5_000_000 },
      { account: BUSINESS, amount: 5_000_000 },
    ],
  });
  const refund = tx({
    transaction_id: "0.0.4242@2.000000000",
    transfers: [
      { account: SELLER, amount: -50_000 },
      { account: BUSINESS, amount: 50_000 },
    ],
  });
  const paid = tx({
    transaction_id: "0.0.7777@3.000000000",
    transfers: [
      { account: PAYER, amount: -2_000_000 },
      { account: BUSINESS, amount: 2_000_000 },
    ],
  });
  const kept = selectCredits([fromGuardian, refund, paid], BUSINESS, {
    excludePayers: new Set([GUARDIAN]),
    outflowPayees: new Set([SELLER]),
  });
  assert.equal(kept.length, 1);
  assert.equal(kept[0]?.payer, PAYER);
  assert.equal(kept[0]?.amount, 2_000_000n);
});

test("a recorded external payment is external; an unknown sender is unrecorded", async () => {
  const recordedDemo = tx({
    transaction_id: "0.0.7777@4.000000000",
    transfers: [
      { account: PAYER, amount: -1_000_000 },
      { account: BUSINESS, amount: 1_000_000 },
    ],
  });
  const recordedExternal = tx({
    transaction_id: "0.0.9001@6.000000000",
    transfers: [
      { account: "0.0.9001", amount: -3_000_000 },
      { account: BUSINESS, amount: 3_000_000 },
    ],
  });
  const unknown = tx({
    transaction_id: "0.0.8888-5-000000000",
    transfers: [
      { account: "0.0.8888", amount: -1_000_000 },
      { account: BUSINESS, amount: 1_000_000 },
    ],
  });
  const view = await readChainRevenue(BUSINESS, {
    transactions: [recordedDemo, recordedExternal, unknown],
    recordedIds: ["0.0.7777@4.000000000", "0.0.9001@6.000000000"],
    recordedExternalIds: ["0.0.9001@6.000000000"],
  });
  assert.equal(view.external, "3000000");
  assert.equal(view.demo, "1000000");
  assert.equal(view.unrecordedCount, 1);
  assert.equal(view.unrecordedAmount, "1000000");
  assert.equal(view.total, "5000000");
  assert.equal(view.credits.find((c) => c.payer === "0.0.8888")?.external, false);
  assert.equal(view.credits.find((c) => c.payer === "0.0.8888")?.unrecorded, true);
  assert.equal(view.accountUrl.includes("/account/0.0.5001"), true);
  // chain = recorded + unrecorded
  const recorded = BigInt(view.external) + BigInt(view.demo);
  assert.equal(recorded + BigInt(view.unrecordedAmount), BigInt(view.total));
});

test("a facilitator dust credit with no recorded payment is unrecorded, never external", async () => {
  const FACILITATOR = "0.0.7162784";
  const dust = tx({
    transaction_id: `${FACILITATOR}@7.000000001`,
    charged_tx_fee: 50_000,
    transfers: [
      { account: FACILITATOR, amount: -50_001 },
      { account: BUSINESS, amount: 1 },
      { account: "0.0.98", amount: 50_000 },
    ],
  });
  const view = await readChainRevenue(BUSINESS, { transactions: [dust] });
  assert.equal(view.external, "0");
  assert.equal(view.demo, "0");
  assert.equal(view.unrecordedCount, 1);
  assert.equal(view.unrecordedAmount, "1");
  assert.equal(view.credits[0]?.payer, FACILITATOR);
  assert.equal(view.credits[0]?.external, false);
  assert.equal(view.total, "1");
});

test("one ledger read walks each account once, and a second read uses the cache", async () => {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("/api/v1/accounts/")) {
      return new Response(JSON.stringify({ account: BUSINESS, created_timestamp: "1.0" }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        transactions: [
          tx({
            transaction_id: "0.0.7777@8.000000000",
            transfers: [
              { account: PAYER, amount: -2_000_000 },
              { account: BUSINESS, amount: 2_000_000 },
            ],
          }),
        ],
        links: { next: null },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  const previousFrom = process.env.LEDGER_EXPENSE_FROM;
  try {
    process.env.LEDGER_EXPENSE_FROM = "1700000000.000000000";
    const from = chainHistoryStart();
    assert.equal(from, "1700000000.000000000");
    const history = createAccountHistoryWalk();
    const [businessExpenses, , revenue] = await Promise.all([
      readChainExpenses(BUSINESS, { fromTimestamp: from, sellers: new Set([SELLER]), history }),
      readChainExpenses(GUARDIAN, { fromTimestamp: from, sellers: new Set([SELLER]), history }),
      readChainRevenue(BUSINESS, { fromTimestamp: from, history }),
    ]);
    const txCalls = calls.filter((u) => u.includes("/api/v1/transactions"));
    assert.equal(txCalls.length, 2);
    assert.equal(txCalls.filter((u) => u.includes(`account.id=${BUSINESS}`)).length, 1);
    assert.equal(txCalls.filter((u) => u.includes(`account.id=${GUARDIAN}`)).length, 1);
    assert.equal(
      txCalls.every((u) => u.includes("timestamp=gte%3A1700000000.000000000") || u.includes("timestamp=gte:1700000000.000000000")),
      true,
    );
    assert.equal(revenue.total, "2000000");
    assert.equal(businessExpenses.pages, 1);

    const before = calls.length;
    await Promise.all([
      readChainExpenses(BUSINESS, { fromTimestamp: from, sellers: new Set([SELLER]), history }),
      readChainRevenue(BUSINESS, { fromTimestamp: from, history }),
      readChainExpenses(GUARDIAN, { fromTimestamp: from, sellers: new Set([SELLER]), history }),
    ]);
    assert.equal(calls.length, before, "a second read inside the cache window makes no mirror calls");

    delete process.env.LEDGER_EXPENSE_FROM;
    assert.equal(chainHistoryStart(), undefined);
    const open = createAccountHistoryWalk();
    const start = calls.length;
    await Promise.all([
      readChainExpenses(BUSINESS, { fromTimestamp: chainHistoryStart(), sellers: new Set([SELLER]), history: open }),
      readChainRevenue(BUSINESS, { fromTimestamp: chainHistoryStart(), history: open }),
    ]);
    const opened = calls.slice(start).filter((u) => u.includes("/api/v1/transactions"));
    // Unset means the same start for both. The walk itself begins at account creation.
    assert.equal(opened.length, 1);
    assert.equal(opened[0]?.includes("timestamp=gte%3A1.0") || opened[0]?.includes("timestamp=gte:1.0"), true);
  } finally {
    globalThis.fetch = original;
    if (previousFrom === undefined) delete process.env.LEDGER_EXPENSE_FROM;
    else process.env.LEDGER_EXPENSE_FROM = previousFrom;
  }
});

test("a truncated history is reported", async () => {
  const view = await readChainRevenue(BUSINESS, { transactions: [], truncated: true });
  assert.equal(view.truncated, true);
  assert.equal(view.total, "0");
  assert.equal(view.unrecordedCount, 0);
});

test("a pinned request view keeps its first walk even after the shared cache expires", async () => {
  const { pinnedHistory } = await import("../src/mirror.ts");
  let loads = 0;
  const shared = {
    load: async () => {
      loads++;
      return { transactions: [], truncated: false, pages: loads };
    },
  };
  const request = pinnedHistory(shared);
  const a = await request.load("0.0.1", { fromTimestamp: "1" });
  const b = await request.load("0.0.1", { fromTimestamp: "1" });
  assert.equal(loads, 1);
  assert.equal(a, b);
  await request.load("0.0.1", { fromTimestamp: "2" });
  assert.equal(loads, 2, "another window is its own walk");
  const next = pinnedHistory(shared);
  await next.load("0.0.1", { fromTimestamp: "1" });
  assert.equal(loads, 3, "a new request goes back to the shared source");
});
