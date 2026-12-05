/**
 * Chain-history expenses. Mirror responses are fixtures; nothing is fetched.
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { MirrorTransaction } from "../src/mirror.ts";
import { classifyDebit, combineAccountExpenses, feesByAccount, parentRecords, recordedKeys, summarizeExpenses } from "../src/expenses.ts";
import { accountTransactionsAll, mirrorTxId } from "../src/mirror.ts";

const BUSINESS = "0.0.5001";
const SELLER = "0.0.4242";
const OTHER = "0.0.8888";

function tx(partial: Partial<MirrorTransaction> & { transaction_id: string }): MirrorTransaction {
  return { result: "SUCCESS", nonce: 0, ...partial };
}

test("a transfer to a known seller is a paid input, and the fee is separate", () => {
  const payment = tx({
    transaction_id: "0.0.7162784@1700000001.000000000",
    name: "CRYPTOTRANSFER",
    charged_tx_fee: 120000,
    consensus_timestamp: "1700000001.100000000",
    transfers: [
      { account: BUSINESS, amount: -2_500_000 },
      { account: SELLER, amount: 2_500_000 },
      { account: "0.0.7162784", amount: -120_000 },
      { account: "0.0.98", amount: 100_000 },
      { account: "0.0.3", amount: 20_000 },
    ],
  });
  const items = classifyDebit(payment, BUSINESS, new Set([SELLER]));
  assert.deepEqual(
    items.map((i) => i.kind),
    ["paidInput"],
  );
  assert.equal(items[0]?.amount, "2500000");
  assert.equal(items[0]?.counterparty, SELLER);
  assert.equal(items[0]?.txUrl.includes("hashscan.io/testnet/transaction/"), true);
});

test("a relayed EVM call fee is a network fee, not an other outflow", () => {
  const relayed = tx({
    transaction_id: "0.0.7314364@1796467000.000000001",
    name: "ETHEREUMTRANSACTION",
    charged_tx_fee: 12_232_032,
    transfers: [
      { account: BUSINESS, amount: -12_232_032 },
      { account: "0.0.802", amount: 12_232_032 },
    ],
  });
  const items = classifyDebit(relayed, BUSINESS, new Set([SELLER]));
  assert.equal(items.length, 1);
  assert.equal(items[0]?.kind, "networkFee");
  assert.equal(items[0]?.amount, "12232032");
});

test("a top-up transfer is an other outflow, with the counterparty", () => {
  const topup = tx({
    transaction_id: "0.0.5001@1700000002.000000000",
    name: "CRYPTOTRANSFER",
    charged_tx_fee: 80_000,
    transfers: [
      { account: BUSINESS, amount: -1_000_000 - 80_000 },
      { account: OTHER, amount: 1_000_000 },
      { account: "0.0.98", amount: 70_000 },
      { account: "0.0.3", amount: 10_000 },
    ],
  });
  const items = classifyDebit(topup, BUSINESS, new Set([SELLER]));
  const fee = items.find((i) => i.kind === "networkFee");
  const rest = items.find((i) => i.kind === "otherOutflow");
  assert.equal(fee?.amount, "80000");
  assert.equal(rest?.amount, "1000000");
  assert.equal(rest?.counterparty, OTHER);
});

test("a credit is ignored", () => {
  const credit = tx({
    transaction_id: "0.0.7777@1700000003.000000000",
    transfers: [
      { account: "0.0.7777", amount: -5_000_000 },
      { account: BUSINESS, amount: 5_000_000 },
    ],
  });
  assert.deepEqual(classifyDebit(credit, BUSINESS, new Set()), []);
});

test("a child record is not classified, so a parent plus child is not double counted", () => {
  const parent = tx({
    transaction_id: "0.0.5001@1700000004.000000000",
    nonce: 0,
    transfers: [
      { account: BUSINESS, amount: -2_000_000 },
      { account: SELLER, amount: 2_000_000 },
    ],
  });
  const child = tx({
    transaction_id: "0.0.5001@1700000004.000000000",
    nonce: 1,
    transfers: [
      { account: BUSINESS, amount: -2_000_000 },
      { account: SELLER, amount: 2_000_000 },
    ],
  });
  assert.deepEqual(classifyDebit(child, BUSINESS, new Set([SELLER])), []);
  const parents = parentRecords([child, parent, child]);
  assert.equal(parents.length, 1);
  const items = parents.flatMap((t) => classifyDebit(t, BUSINESS, new Set([SELLER])));
  assert.equal(items.length, 1);
  assert.equal(items[0]?.amount, "2000000");
  const summary = summarizeExpenses(BUSINESS, items);
  assert.equal(summary.paidInputsTotal, "2000000");
  assert.equal(summary.paidInputs.length, 1);
});

test("pagination follows links.next and keeps order", async () => {
  const seen: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const u = String(url);
    seen.push(u);
    if (!u.includes("links.next")) {
      return new Response(
        JSON.stringify({
          transactions: [tx({ transaction_id: "0.0.1@1.000000000", consensus_timestamp: "1.0" })],
          links: { next: "/api/v1/transactions?account.id=0.0.5001&links.next=1" },
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        transactions: [tx({ transaction_id: "0.0.1@2.000000000", consensus_timestamp: "2.0" })],
        links: { next: null },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  try {
    const all = await accountTransactionsAll(BUSINESS, { fromTimestamp: "0.0" });
    assert.equal(all.truncated, false);
    assert.equal(all.pages, 2);
    assert.equal(all.transactions.length, 2);
    assert.equal(all.transactions[0]?.transaction_id, "0.0.1@1.000000000");
    assert.equal(all.transactions[1]?.transaction_id, "0.0.1@2.000000000");
    assert.equal(seen.length, 2);
    assert.equal(seen[0]?.includes("order=asc"), true);
    assert.equal(seen[0]?.includes("timestamp=gte%3A0.0") || seen[0]?.includes("timestamp=gte:0.0"), true);
    assert.equal(seen[1]?.includes("links.next=1"), true);
  } finally {
    globalThis.fetch = original;
  }
});

test("a fee payer whose net HBAR rose still counts charged_tx_fee", () => {
  const received = tx({
    transaction_id: "0.0.5001@1796465406.463407843",
    name: "CRYPTOTRANSFER",
    charged_tx_fee: 442_105,
    transfers: [
      { account: "0.0.802", amount: 442_105 },
      { account: BUSINESS, amount: 99_557_895 },
      { account: "0.0.9002", amount: -100_000_000 },
    ],
  });
  const items = classifyDebit(received, BUSINESS, new Set([SELLER]));
  assert.equal(items.length, 1);
  assert.equal(items[0]?.kind, "networkFee");
  assert.equal(items[0]?.amount, "442105");
  assert.equal(items[0]?.account, BUSINESS);
});

test("a fee paid by another account is not this account's expense", () => {
  // A reverted vault call charges the signer. Continuum's ledger only reads the
  // business account and the guardian, so a fee paid by some other account
  // (Atlas's retired key, a judge, anyone else) never appears here.
  const other = "0.0.9002";
  const reverted = tx({
    transaction_id: `${other}@1700000099.000000000`,
    result: "CONTRACT_REVERT_EXECUTED",
    charged_tx_fee: 50_000,
    transfers: [
      { account: other, amount: -50_000 },
      { account: "0.0.98", amount: 50_000 },
    ],
  });
  assert.deepEqual(classifyDebit(reverted, BUSINESS, new Set([SELLER])), []);
  const theirs = classifyDebit(reverted, other, new Set([SELLER]));
  assert.equal(theirs.length, 1);
  assert.equal(theirs[0]?.account, other);
  assert.notEqual(theirs[0]?.account, BUSINESS);
});

test("a dash-form chain id matches an at-form stored id", () => {
  const chainId = "0.0.5001-1796465406-463407843";
  const storedId = "0.0.5001@1796465406.463407843";
  assert.equal(mirrorTxId(chainId), mirrorTxId(storedId));
  const known = recordedKeys([storedId]);
  assert.equal(known.has(mirrorTxId(chainId)), true);
  const fee = tx({
    transaction_id: chainId,
    charged_tx_fee: 1000,
    transfers: [
      { account: BUSINESS, amount: -1000 },
      { account: "0.0.98", amount: 1000 },
    ],
  });
  const items = classifyDebit(fee, BUSINESS, new Set());
  assert.equal(known.has(mirrorTxId(items[0]?.transactionId ?? "")), true);
});

test("the same valid-start at two consensus times is two parents", () => {
  const a = tx({ transaction_id: "0.0.5001@10.000000001", consensus_timestamp: "10.100" });
  const b = tx({ transaction_id: "0.0.5001-10-000000001", consensus_timestamp: "11.200" });
  assert.equal(parentRecords([a, b]).length, 2);
  assert.equal(parentRecords([a, { ...a, transaction_id: "0.0.5001-10-000000001" }]).length, 1);
});

test("fees grouped by account match the chain view total", () => {
  const received = tx({
    transaction_id: "0.0.5001@1796465406.463407843",
    name: "CRYPTOTRANSFER",
    charged_tx_fee: 442_105,
    transfers: [
      { account: "0.0.802", amount: 442_105 },
      { account: BUSINESS, amount: 99_557_895 },
      { account: "0.0.9002", amount: -100_000_000 },
    ],
  });
  const plain = tx({
    transaction_id: "0.0.6001@1.000000000",
    charged_tx_fee: 80_000,
    transfers: [
      { account: "0.0.6001", amount: -80_000 },
      { account: "0.0.98", amount: 80_000 },
    ],
  });
  const business = summarizeExpenses(BUSINESS, classifyDebit(received, BUSINESS, new Set()));
  const guardian = summarizeExpenses("0.0.6001", classifyDebit(plain, "0.0.6001", new Set()));
  const both = combineAccountExpenses(business, guardian);
  assert.equal(feesByAccount(both, BUSINESS), "442105");
  assert.equal(feesByAccount(both, "0.0.6001"), "80000");
  assert.equal(BigInt(feesByAccount(both, BUSINESS)) + BigInt(feesByAccount(both, "0.0.6001")), BigInt(both.networkFeesTotal));
});

test("a transfer between the business account and the guardian is not an outflow", () => {
  const topup = tx({
    transaction_id: "0.0.5001@3.000000000",
    charged_tx_fee: 50_000,
    transfers: [
      { account: BUSINESS, amount: -1_050_000 },
      { account: "0.0.6001", amount: 1_000_000 },
      { account: "0.0.98", amount: 50_000 },
    ],
  });
  const business = summarizeExpenses(BUSINESS, classifyDebit(topup, BUSINESS, new Set([SELLER])));
  const guardian = summarizeExpenses("0.0.6001", classifyDebit(topup, "0.0.6001", new Set([SELLER])));
  assert.equal(business.otherOutflowsTotal, "1000000");
  const both = combineAccountExpenses(business, guardian);
  assert.equal(both.otherOutflowsTotal, "0");
  assert.equal(both.networkFeesTotal, "50000");
  assert.equal(both.paidInputsTotal, "0");
});

test("guardian fees are added and guardian value is an other outflow", () => {
  const business = summarizeExpenses(BUSINESS, [
    { kind: "networkFee", amount: "100", transactionId: "0.0.1@1.0", txUrl: "https://hashscan.io/testnet/transaction/a", account: BUSINESS },
    { kind: "paidInput", amount: "50", transactionId: "0.0.1@2.0", txUrl: "https://hashscan.io/testnet/transaction/b", account: BUSINESS, counterparty: SELLER },
  ]);
  const guardian = summarizeExpenses("0.0.6001", [
    { kind: "networkFee", amount: "30", transactionId: "0.0.9@1.0", txUrl: "https://hashscan.io/testnet/transaction/c", account: "0.0.6001" },
    { kind: "otherOutflow", amount: "7", transactionId: "0.0.9@2.0", txUrl: "https://hashscan.io/testnet/transaction/d", account: "0.0.6001", counterparty: OTHER },
  ]);
  const both = combineAccountExpenses(business, guardian);
  assert.equal(both.networkFeesTotal, "130");
  assert.equal(both.paidInputsTotal, "50");
  assert.equal(both.otherOutflowsTotal, "7");
  assert.deepEqual(both.networkFees.map((i) => i.account), [BUSINESS, "0.0.6001"]);
});

test("a failed call paid by the account counts its fee once and nothing else", () => {
  const failed = tx({
    transaction_id: "0.0.5001@1700000099.000000000",
    result: "CONTRACT_REVERT_EXECUTED",
    name: "CONTRACTCALL",
    charged_tx_fee: 150_000,
    transfers: [
      { account: BUSINESS, amount: -150_000 },
      { account: SELLER, amount: 0 },
      { account: "0.0.98", amount: 120_000 },
      { account: "0.0.3", amount: 30_000 },
    ],
  });
  // A duplicate failed parent must still be one record, and its fee once.
  const parents = parentRecords([failed, { ...failed }]);
  assert.equal(parents.length, 1);
  const items = parents.flatMap((t) => classifyDebit(t, BUSINESS, new Set([SELLER])));
  assert.equal(items.length, 1);
  assert.equal(items[0]?.kind, "networkFee");
  assert.equal(items[0]?.amount, "150000");
  const summary = summarizeExpenses(BUSINESS, items);
  assert.equal(summary.networkFeesTotal, "150000");
  assert.equal(summary.paidInputsTotal, "0");
  assert.equal(summary.otherOutflowsTotal, "0");
  assert.equal(summary.window, "full history");
});

test("stopping at the page cap with a next link is marked truncated", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        transactions: [tx({ transaction_id: "0.0.1@1.000000000" })],
        links: { next: "/api/v1/transactions?account.id=0.0.5001&page=2" },
      }),
      { status: 200 },
    )) as typeof fetch;
  try {
    const all = await accountTransactionsAll(BUSINESS, { maxPages: 1 });
    assert.equal(all.truncated, true);
    assert.equal(all.pages, 1);
    assert.equal(all.transactions.length, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test("totals add paid inputs, fees and other outflows separately", () => {
  const sellerPay = tx({
    transaction_id: "0.0.9@1.000000000",
    transfers: [
      { account: BUSINESS, amount: -100 },
      { account: SELLER, amount: 100 },
    ],
  });
  const otherPay = tx({
    transaction_id: "0.0.9@2.000000000",
    transfers: [
      { account: BUSINESS, amount: -40 },
      { account: OTHER, amount: 40 },
    ],
  });
  const items = [sellerPay, otherPay].flatMap((t) => classifyDebit(t, BUSINESS, new Set([SELLER])));
  const summary = summarizeExpenses(BUSINESS, items, "1.0");
  assert.equal(summary.paidInputsTotal, "100");
  assert.equal(summary.otherOutflowsTotal, "40");
  assert.equal(summary.networkFeesTotal, "0");
  assert.equal(summary.paidInputs[0]?.counterparty, SELLER);
  assert.equal(summary.otherOutflows[0]?.counterparty, OTHER);
});
