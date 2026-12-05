/**
 * Incoming HBAR from a fixture history. No network.
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { MirrorTransaction } from "../src/mirror.ts";
import { incomingCredit, readChainRevenue, selectCredits } from "../src/revenue.ts";

const BUSINESS = "0.0.5001";
const GUARDIAN = "0.0.6001";
const PAYER = "0.0.7777";
const SELLER = "0.0.4242";

function tx(partial: Partial<MirrorTransaction> & { transaction_id: string }): MirrorTransaction {
  return { result: "SUCCESS", nonce: 0, ...partial };
}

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

test("a truncated history is reported", async () => {
  const view = await readChainRevenue(BUSINESS, { transactions: [], truncated: true });
  assert.equal(view.truncated, true);
  assert.equal(view.total, "0");
  assert.equal(view.unrecordedCount, 0);
});
