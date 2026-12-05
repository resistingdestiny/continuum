/**
 * Boundary checks for the payment gate, payer, ledger and mirror reader.
 * No network: the facilitator and the mirror node are injected.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CONTINUUM_DB = join(mkdtempSync(join(tmpdir(), "continuum-pay-")), "test.db");
process.env.CONTINUUM_ACCOUNT_ID ??= "0.0.9001";
process.env.CONTINUUM_ACCOUNT_KEY ??= "0x" + "11".repeat(32);
process.env.PUBLIC_API_BASE ??= "http://127.0.0.1:8790";

import { AccountId, Hbar, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import { encodePaymentSignatureHeader, decodePaymentRequiredHeader } from "@x402/core/http";
import type { FacilitatorClient } from "@x402/core/server";
import type { PaymentPayload, PaymentRequirements, SettleResponse, VerifyResponse } from "@x402/core/types";
import { store, type PaymentRecord } from "@continuum/shared";
import { HBAR_ASSET, HBAR_DECIMALS, type GateConfig } from "../src/config.ts";
import { X402PaymentGate } from "../src/gate-core.ts";
import { pickConsensusTransaction, type MirrorTransaction } from "../src/mirror.ts";
import { chooseRequirement, createPaidFetch } from "../src/payer.ts";
import { applyMirrorConfirmation, reconcile } from "../src/ledger.ts";
import { formatBaseUnits } from "../src/format.ts";

const PAY_TO = "0.0.9001";
const PAYER = "0.0.7777";
const FEE_PAYER = "0.0.7162784";
const RESOURCE = "http://127.0.0.1:8790/api/assessments";
const OTHER_RESOURCE = "http://127.0.0.1:8790/api/recovery-exercises";

function cfg(): GateConfig {
  return {
    network: "hedera:testnet",
    payTo: PAY_TO,
    facilitatorMode: "remote",
    facilitatorUrl: "http://facilitator.test",
    facilitatorTimeoutMs: 5_000,
    confirmTimeoutMs: 1_000,
    prices: {
      security_assessment: "100000000",
      recovery_exercise: "500000000",
      attestation_verification: "10000000",
    },
    maxTimeoutSeconds: 120,
  };
}

function signedTransfer(txId: string, amountTinybars = 100_000_000n): string {
  const parsed = TransactionId.fromString(txId);
  const tx = new TransferTransaction()
    .setTransactionId(parsed)
    .setNodeAccountIds([AccountId.fromString("0.0.3")])
    .addHbarTransfer(PAYER, Hbar.fromTinybars((amountTinybars * -1n).toString()))
    .addHbarTransfer(PAY_TO, Hbar.fromTinybars(amountTinybars.toString()))
    .freeze();
  return Buffer.from(tx.toBytes()).toString("base64");
}

function payloadFor(txId: string, resourceUrl: string, overrides: Partial<PaymentRequirements> = {}): PaymentPayload {
  const accepted: PaymentRequirements = {
    scheme: "exact",
    network: "hedera:testnet",
    asset: HBAR_ASSET,
    amount: "100000000",
    payTo: PAY_TO,
    maxTimeoutSeconds: 120,
    extra: { feePayer: FEE_PAYER },
    ...overrides,
  };
  return {
    x402Version: 2,
    resource: { url: resourceUrl, description: "test", mimeType: "application/json" },
    accepted,
    payload: { transaction: signedTransfer(txId, BigInt(accepted.amount)) },
  };
}

function headerFor(txId: string, resourceUrl = RESOURCE, overrides?: Partial<PaymentRequirements>): string {
  return encodePaymentSignatureHeader(payloadFor(txId, resourceUrl, overrides));
}

interface ScriptedFacilitator {
  client: FacilitatorClient;
  calls: { verify: number; settle: number };
  verifyImpl: () => Promise<VerifyResponse>;
  settleImpl: () => Promise<SettleResponse>;
}

function scriptedFacilitator(): ScriptedFacilitator {
  const f: ScriptedFacilitator = {
    calls: { verify: 0, settle: 0 },
    verifyImpl: async () => ({ isValid: true, payer: PAYER }),
    settleImpl: async () => ({
      success: true,
      transaction: "",
      network: "hedera:testnet",
      payer: PAYER,
    }),
    client: {
      getSupported: async () => ({
        kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet", extra: { feePayer: FEE_PAYER } }],
        extensions: [],
        signers: {},
      }),
      verify: async () => {
        f.calls.verify++;
        return f.verifyImpl();
      },
      settle: async (payload: PaymentPayload) => {
        f.calls.settle++;
        const res = await f.settleImpl();
        if (!res.transaction) {
          const tx = (payload.payload as { transaction?: string }).transaction;
          res.transaction = tx ? "filled-by-test" : "";
        }
        return res;
      },
    },
  };
  return f;
}

function mirrorTx(result: string, nonce = 0): MirrorTransaction {
  return {
    transaction_id: "0.0.7777@1.0",
    result,
    nonce,
    charged_tx_fee: 0,
    transfers: [
      { account: PAYER, amount: -100_000_000 },
      { account: PAY_TO, amount: 100_000_000 },
    ],
  };
}

let seq = 1_700_000_000;
function freshTxId(): string {
  seq += 1;
  return `${PAYER}@${seq}.000000000`;
}

function gateWith(fac: ScriptedFacilitator, confirm: (txId: string, timeoutMs: number) => Promise<MirrorTransaction | undefined>) {
  return new X402PaymentGate(cfg(), fac.client, confirm);
}

test("unconfirmed settle stays pending and the same header fulfils once confirmed", async () => {
  const txId = freshTxId();
  const fac = scriptedFacilitator();
  fac.settleImpl = async () => ({ success: true, transaction: txId, network: "hedera:testnet", payer: PAYER });
  let visible = false;
  const gate = gateWith(fac, async () => (visible ? mirrorTx("SUCCESS") : undefined));

  const first = await gate.settle("security_assessment", headerFor(txId), RESOURCE);
  assert.equal(first.kind, "reject");
  if (first.kind !== "reject") return;
  assert.equal(first.status, 503);
  assert.equal(first.body.error, "settlement_pending");
  assert.equal(fac.calls.settle, 1);

  const stored = store.get<PaymentRecord>("payment", txId);
  assert.equal(stored?.settlementStatus, "pending");

  visible = true;
  const second = await gate.settle("security_assessment", headerFor(txId), RESOURCE);
  assert.equal(second.kind, "paid");
  if (second.kind !== "paid") return;
  assert.equal(second.payment.paymentId, txId);
  assert.equal(fac.calls.settle, 1, "retry must not settle again");
  assert.equal(store.get<{ fulfilled?: boolean }>("payment", txId)?.fulfilled, true);

  const replay = await gate.settle("security_assessment", headerFor(txId), RESOURCE);
  assert.equal(replay.kind, "reject");
  if (replay.kind !== "reject") return;
  assert.equal(replay.status, 402);
  assert.ok(replay.headers["PAYMENT-REQUIRED"], "replay returns a fresh challenge");
  const challenge = decodePaymentRequiredHeader(replay.headers["PAYMENT-REQUIRED"]);
  assert.equal(challenge.resource.url, RESOURCE);
  assert.match(challenge.error ?? "", /fresh payment/);
});

test("a pending payment for one service never pays for a different, pricier service", async () => {
  const txId = freshTxId();
  const fac = scriptedFacilitator();
  fac.settleImpl = async () => ({ success: true, transaction: txId, network: "hedera:testnet", payer: PAYER });
  let visible = false;
  const gate = gateWith(fac, async () => (visible ? mirrorTx("SUCCESS") : undefined));
  const VERIFY = "http://127.0.0.1:8790/api/attestations/att_x/verify";
  const first = await gate.settle("attestation_verification", headerFor(txId, VERIFY, { amount: "10000000" }), VERIFY);
  assert.equal(first.kind, "reject");
  visible = true;
  // Same signed tx id, envelope edited to the exercise requirements and route.
  const swapped = await gate.settle("recovery_exercise", headerFor(txId, OTHER_RESOURCE, { amount: "500000000" }), OTHER_RESOURCE);
  assert.equal(swapped.kind, "reject");
  if (swapped.kind !== "reject") return;
  assert.equal(swapped.status, 402);
  assert.notEqual(store.get<{ fulfilled?: boolean }>("payment", txId)?.fulfilled, true, "the cheap payment stays unused");
  const own = await gate.settle("attestation_verification", headerFor(txId, VERIFY, { amount: "10000000" }), VERIFY);
  assert.equal(own.kind, "paid", "it still pays for the service it was made for");
});

test("two concurrent retries of one pending payment fulfil once", async () => {
  const txId = freshTxId();
  const fac = scriptedFacilitator();
  fac.settleImpl = async () => ({ success: true, transaction: txId, network: "hedera:testnet", payer: PAYER });
  let visible = false;
  const gate = gateWith(fac, async () => {
    await new Promise((r) => setTimeout(r, 20));
    return visible ? mirrorTx("SUCCESS") : undefined;
  });
  const first = await gate.settle("security_assessment", headerFor(txId), RESOURCE);
  assert.equal(first.kind, "reject");
  visible = true;
  const [a, b] = await Promise.all([
    gate.settle("security_assessment", headerFor(txId), RESOURCE),
    gate.settle("security_assessment", headerFor(txId), RESOURCE),
  ]);
  const paid = [a, b].filter((o) => o.kind === "paid").length;
  assert.equal(paid, 1, "exactly one request is fulfilled");
});

test("a header for one route does not pay for another route at the same price", async () => {
  const txId = freshTxId();
  const fac = scriptedFacilitator();
  const gate = gateWith(fac, async () => mirrorTx("SUCCESS"));
  // recovery is priced differently; force a same-price collision by presenting
  // the assessment requirements against the assessment URL, then a different URL.
  const wrong = await gate.settle("security_assessment", headerFor(txId, OTHER_RESOURCE), RESOURCE);
  assert.equal(wrong.kind, "reject");
  if (wrong.kind !== "reject") return;
  assert.equal(wrong.status, 402);
  assert.ok(wrong.headers["PAYMENT-REQUIRED"]);
  assert.equal(fac.calls.verify, 0, "mismatched resource never reaches the facilitator");
  assert.equal(store.get("payment", txId), undefined, "mismatched resource does not burn the tx id");
});

test("a facilitator verify outage does not burn the tx id", async () => {
  const txId = freshTxId();
  const fac = scriptedFacilitator();
  fac.verifyImpl = async () => {
    throw new Error("upstream 502: secret facilitator detail");
  };
  const gate = gateWith(fac, async () => mirrorTx("SUCCESS"));

  const first = await gate.settle("security_assessment", headerFor(txId), RESOURCE);
  assert.equal(first.kind, "reject");
  if (first.kind !== "reject") return;
  assert.equal(first.status, 502);
  assert.equal(first.body.error, "facilitator_verify_failed");
  assert.equal(JSON.stringify(first.body).includes("secret facilitator detail"), false);
  assert.equal(store.get("payment", txId), undefined);

  fac.verifyImpl = async () => ({ isValid: true, payer: PAYER });
  fac.settleImpl = async () => ({ success: true, transaction: txId, network: "hedera:testnet", payer: PAYER });
  const second = await gate.settle("security_assessment", headerFor(txId), RESOURCE);
  assert.equal(second.kind, "paid");
});

test("an invalid payment is rejected with a static message and does not burn the tx id", async () => {
  const txId = freshTxId();
  const fac = scriptedFacilitator();
  fac.verifyImpl = async () => ({ isValid: false, invalidReason: "insufficient_balance", invalidMessage: "payer broke: internal trace" });
  const gate = gateWith(fac, async () => undefined);
  const out = await gate.settle("security_assessment", headerFor(txId), RESOURCE);
  assert.equal(out.kind, "reject");
  if (out.kind !== "reject") return;
  assert.equal(out.body.message, "payment verification failed");
  assert.equal(JSON.stringify(out.body).includes("internal trace"), false);
  assert.equal(store.get("payment", txId), undefined);
});

test("a settle transport failure is retryable with the same header", async () => {
  const txId = freshTxId();
  const fac = scriptedFacilitator();
  fac.settleImpl = async () => {
    throw new Error("socket hang up: facilitator 502 body");
  };
  let onChain = false;
  const gate = gateWith(fac, async () => (onChain ? mirrorTx("SUCCESS") : undefined));
  const first = await gate.settle("security_assessment", headerFor(txId), RESOURCE);
  assert.equal(first.kind, "reject");
  if (first.kind !== "reject") return;
  assert.equal(first.status, 502);
  assert.equal(JSON.stringify(first.body).includes("socket hang up"), false);

  fac.settleImpl = async () => ({ success: true, transaction: txId, network: "hedera:testnet", payer: PAYER });
  onChain = true;
  const second = await gate.settle("security_assessment", headerFor(txId), RESOURCE);
  assert.equal(second.kind, "paid", "same header settles after a transport failure");
});

test("a settle error after the payment landed still serves the payer, without settling twice", async () => {
  const txId = freshTxId();
  const fac = scriptedFacilitator();
  fac.settleImpl = async () => {
    throw new Error("facilitator timeout");
  };
  const gate = gateWith(fac, async () => mirrorTx("SUCCESS"));
  const out = await gate.settle("security_assessment", headerFor(txId), RESOURCE);
  assert.equal(out.kind, "paid", "the mirror node shows the payment, so it is honoured");
  assert.equal(fac.calls.settle, 1);
  const again = await gate.settle("security_assessment", headerFor(txId), RESOURCE);
  assert.equal(again.kind, "reject", "and it is used only once");
});

test("a child record's success never stands in for a failed parent", () => {
  const parent = { ...mirrorTx("INSUFFICIENT_PAYER_BALANCE"), nonce: 0 };
  const child = { ...mirrorTx("SUCCESS"), nonce: 1 };
  assert.equal(pickConsensusTransaction([parent, child])?.result, "INSUFFICIENT_PAYER_BALANCE");
});

test("garbage payload is rejected without a store record", async () => {
  const fac = scriptedFacilitator();
  const gate = gateWith(fac, async () => undefined);
  const out = await gate.settle("security_assessment", "not-a-payment-header", RESOURCE);
  assert.equal(out.kind, "reject");
  if (out.kind !== "reject") return;
  assert.equal(out.status, 402);
  assert.equal(fac.calls.verify, 0);
});

test("pickConsensusTransaction prefers SUCCESS over an earlier failed duplicate", () => {
  // Duplicate submissions of one tx id are separate parent (nonce 0) records.
  const failed = mirrorTx("DUPLICATE_TRANSACTION", 0);
  const ok = mirrorTx("SUCCESS", 0);
  assert.equal(pickConsensusTransaction([failed, ok])?.result, "SUCCESS");
  assert.equal(pickConsensusTransaction([failed])?.result, "DUPLICATE_TRANSACTION");
  assert.equal(pickConsensusTransaction([]), undefined);
});

test("reconcile upgrades a pending payment the mirror node has confirmed", async () => {
  const txId = freshTxId();
  const pending: PaymentRecord = {
    paymentId: txId,
    customerAccount: PAYER,
    serviceProviderAccount: PAY_TO,
    direction: "revenue",
    serviceType: "security_assessment",
    amount: "100000000",
    asset: "HBAR",
    assetDecimals: 8,
    network: "hedera-testnet",
    transactionId: txId,
    settlementStatus: "pending",
    timestamp: new Date().toISOString(),
    externalCounterparty: false,
    memo: "awaiting confirmation",
  };
  store.put("payment", txId, pending);

  const stillPending = applyMirrorConfirmation(pending, undefined);
  assert.equal(stillPending.settlementStatus, "pending");

  const upgraded = applyMirrorConfirmation(pending, mirrorTx("SUCCESS"));
  assert.equal(upgraded.settlementStatus, "settled");
  assert.equal(store.get<PaymentRecord>("payment", txId)?.settlementStatus, "settled");

  const failedId = freshTxId();
  const failedPending: PaymentRecord = { ...pending, paymentId: failedId, transactionId: failedId };
  store.put("payment", failedId, failedPending);
  const failed = applyMirrorConfirmation(failedPending, mirrorTx("INSUFFICIENT_PAYER_BALANCE"));
  assert.equal(failed.settlementStatus, "failed");
});

test("chooseRequirement refuses a non-HBAR requirement", () => {
  const hbar: PaymentRequirements = {
    scheme: "exact",
    network: "hedera:testnet",
    asset: HBAR_ASSET,
    amount: "100000000",
    payTo: PAY_TO,
    maxTimeoutSeconds: 60,
    extra: {},
  };
  const token: PaymentRequirements = { ...hbar, asset: "0.0.5555", amount: "1" };
  const required = { x402Version: 2, resource: { url: RESOURCE }, accepts: [token, hbar] };
  assert.equal(chooseRequirement(required)?.asset, HBAR_ASSET);
  assert.equal(chooseRequirement({ ...required, accepts: [token] }), undefined);
});

test("payer records an unconfirmed expense as pending and uses the signed amount", async () => {
  const txId = freshTxId();
  const requirement: PaymentRequirements = {
    scheme: "exact",
    network: "hedera:testnet",
    asset: HBAR_ASSET,
    amount: "2500000",
    payTo: "0.0.4242",
    maxTimeoutSeconds: 60,
    extra: { feePayer: FEE_PAYER },
  };
  const challenge = {
    x402Version: 2,
    resource: { url: "https://seller.example/quote", description: "quote", mimeType: "application/json" },
    accepts: [requirement],
  };
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls++;
    if (calls === 1) {
      return new Response(JSON.stringify({ error: "payment_required" }), {
        status: 402,
        headers: { "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(challenge)).toString("base64") },
      });
    }
    const settle: SettleResponse = {
      success: true,
      transaction: txId,
      network: "hedera:testnet",
      amount: "999999999",
      payer: PAYER,
    };
    return new Response("{}", {
      status: 200,
      headers: { "PAYMENT-RESPONSE": Buffer.from(JSON.stringify(settle)).toString("base64") },
    });
  };

  const paid = createPaidFetch({
    accountId: PAYER,
    privateKey: "0x" + "ab".repeat(32),
    maxPerRequest: 5_000_000n,
    fetchImpl,
    confirm: async () => undefined,
  });
  const { payment } = await paid("https://seller.example/quote");
  assert.ok(payment);
  assert.equal(payment?.settlementStatus, "pending");
  assert.equal(payment?.amount, "2500000", "signed requirement amount, not the settle echo");
  assert.equal(payment?.asset, "HBAR");
  assert.equal(payment?.assetDecimals, HBAR_DECIMALS);
});

test("payer refuses a challenge that only offers a non-HBAR asset", async () => {
  const token: PaymentRequirements = {
    scheme: "exact",
    network: "hedera:testnet",
    asset: "0.0.5555",
    amount: "1",
    payTo: PAY_TO,
    maxTimeoutSeconds: 60,
    extra: {},
  };
  const fetchImpl: typeof fetch = async () =>
    new Response("{}", {
      status: 402,
      headers: {
        "PAYMENT-REQUIRED": Buffer.from(
          JSON.stringify({ x402Version: 2, resource: { url: "https://seller.example/t" }, accepts: [token] }),
        ).toString("base64"),
      },
    });
  const paid = createPaidFetch({
    accountId: PAYER,
    privateKey: "0x" + "ab".repeat(32),
    maxPerRequest: 5_000_000n,
    fetchImpl,
    confirm: async () => undefined,
  });
  await assert.rejects(() => paid("https://seller.example/t"), /no payable requirement/);
});

test("payer confirms an expense once the mirror node reports success", async () => {
  const txId = freshTxId();
  const requirement: PaymentRequirements = {
    scheme: "exact",
    network: "hedera:testnet",
    asset: HBAR_ASSET,
    amount: "1000",
    payTo: PAY_TO,
    maxTimeoutSeconds: 60,
    extra: { feePayer: FEE_PAYER },
  };
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls++;
    if (calls === 1) {
      return new Response("{}", {
        status: 402,
        headers: {
          "PAYMENT-REQUIRED": Buffer.from(
            JSON.stringify({ x402Version: 2, resource: { url: "https://seller.example/q" }, accepts: [requirement] }),
          ).toString("base64"),
        },
      });
    }
    return new Response("{}", {
      status: 200,
      headers: {
        "PAYMENT-RESPONSE": Buffer.from(
          JSON.stringify({ success: true, transaction: txId, network: "hedera:testnet", payer: PAYER }),
        ).toString("base64"),
      },
    });
  };
  const paid = createPaidFetch({
    accountId: PAYER,
    privateKey: "0x" + "ab".repeat(32),
    maxPerRequest: 5_000_000n,
    fetchImpl,
    confirm: async () => ({ result: "SUCCESS" }),
  });
  const { payment } = await paid("https://seller.example/q");
  assert.equal(payment?.settlementStatus, "settled");
  assert.equal(payment?.amount, "1000");
});

test("manifest price display comes from gate config and integer formatting", async () => {
  process.env.X402_ASSET = "0.0.5555";
  process.env.X402_ASSET_DECIMALS = "6";
  process.env.PRICE_ASSESSMENT = "10000000000000001";
  const { buildManifest } = await import("../../../apps/api/src/manifest.ts");
  const manifest = await buildManifest();
  const assessment = manifest.services.find((s) => s.id === "security_assessment");
  assert.ok(assessment);
  assert.equal(assessment?.price.asset, "HBAR");
  assert.equal(assessment?.price.decimals, 8);
  assert.equal(assessment?.price.display, "100000000.00000001 HBAR");
  delete process.env.X402_ASSET;
  delete process.env.X402_ASSET_DECIMALS;
});

test("formatBaseUnits uses integer math", () => {
  assert.equal(formatBaseUnits("100000000", 8), "1");
  assert.equal(formatBaseUnits("150000000", 8), "1.5");
  assert.equal(formatBaseUnits("1", 8), "0.00000001");
  assert.equal(formatBaseUnits("0", 8), "0");
  // The float path would print 1.0000000000000002 for this magnitude.
  assert.equal(formatBaseUnits("10000000000000001", 8), "100000000.00000001");
});

test("reconcile includes pending records and leaves an invisible one pending", async () => {
  const txId = freshTxId();
  store.put("payment", txId, {
    paymentId: txId,
    customerAccount: PAYER,
    serviceProviderAccount: PAY_TO,
    direction: "expense",
    serviceType: "external_input",
    amount: "1000",
    asset: "HBAR",
    assetDecimals: 8,
    network: "hedera-testnet",
    transactionId: txId,
    settlementStatus: "pending",
    timestamp: new Date().toISOString(),
    externalCounterparty: true,
  } satisfies PaymentRecord);

  const original = globalThis.fetch;
  const seen: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    const u = String(url);
    seen.push(u);
    if (u.includes("/api/v1/transactions")) {
      return new Response(JSON.stringify({ transactions: [] }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  try {
    const report = await reconcile();
    const mine = report.mismatches.filter((m) => m.paymentId === txId);
    assert.deepEqual(mine, [], `pending ${txId} must not mismatch; saw ${seen.filter((u) => u.includes(txId.split("@")[1]?.slice(0, 6) ?? "none")).join(" | ")}`);
    assert.equal(store.get<PaymentRecord>("payment", txId)?.settlementStatus, "pending");
  } finally {
    globalThis.fetch = original;
  }
});


test("network fees: relayed EVM calls are charged to the signer, x402 transfers to the fee payer", async () => {
  const { feePaidBy } = await import("../src/mirror.ts");
  const relayed = {
    transaction_id: "0.0.7314364-1796467000-1",
    result: "SUCCESS",
    name: "ETHEREUMTRANSACTION",
    charged_tx_fee: 12232032,
    transfers: [
      { account: "0.0.5001", amount: -12232032 },
      { account: "0.0.802", amount: 12232032 },
    ],
  };
  assert.equal(feePaidBy(relayed, "0.0.5001"), 12232032n);
  assert.equal(feePaidBy(relayed, "0.0.7314364"), 0n, "a relay that paid nothing is charged nothing");
  const split = {
    transaction_id: "0.0.7314364-1796467002-3",
    result: "SUCCESS",
    name: "ETHEREUMTRANSACTION",
    charged_tx_fee: 5985320,
    transfers: [
      { account: "0.0.7314364", amount: -221052 },
      { account: "0.0.5001", amount: -5764268 },
      { account: "0.0.802", amount: 5985320 },
    ],
  };
  assert.equal(feePaidBy(split, "0.0.5001"), 5764268n);
  assert.equal(feePaidBy(split, "0.0.7314364"), 221052n);
  assert.equal(feePaidBy(split, "0.0.5001") + feePaidBy(split, "0.0.7314364"), 5985320n, "shares add up to the fee once");
  const own = {
    transaction_id: "0.0.5001-1796467003-4",
    result: "SUCCESS",
    name: "CONSENSUSSUBMITMESSAGE",
    charged_tx_fee: 80000,
    transfers: [
      { account: "0.0.5001", amount: -80000 },
      { account: "0.0.98", amount: 70000 },
      { account: "0.0.3", amount: 10000 },
    ],
  };
  assert.equal(feePaidBy(own, "0.0.5001"), 80000n, "a plain payer pays its own fee");
  const x402 = {
    transaction_id: "0.0.7162784-1796467001-2",
    result: "SUCCESS",
    name: "CRYPTOTRANSFER",
    charged_tx_fee: 120000,
    transfers: [
      { account: "0.0.5001", amount: -1000000 },
      { account: "0.0.6002", amount: 1000000 },
      { account: "0.0.7162784", amount: -120000 },
      { account: "0.0.98", amount: 100000 },
      { account: "0.0.802", amount: 20000 },
    ],
  };
  assert.equal(feePaidBy(x402, "0.0.5001"), 0n, "a buyer whose fee the facilitator covered paid no fee");
  assert.equal(feePaidBy(x402, "0.0.6002"), 0n);
});

async function paidPayment(): Promise<{ gate: X402PaymentGate; txId: string }> {
  const txId = freshTxId();
  const fac = scriptedFacilitator();
  fac.settleImpl = async () => ({ success: true, transaction: txId, network: "hedera:testnet", payer: PAYER });
  const gate = gateWith(fac, async () => mirrorTx("SUCCESS"));
  const out = await gate.settle("security_assessment", headerFor(txId), RESOURCE);
  assert.equal(out.kind, "paid", "setup: the payment fulfils");
  assert.equal(store.get<{ fulfilled?: boolean }>("payment", txId)?.fulfilled, true, "setup: claimed");
  return { gate, txId };
}

test("releaseFulfillment frees a fulfilled payment and appends a note", async () => {
  const { gate, txId } = await paidPayment();
  const before = store.get<{ memo?: string }>("payment", txId);
  assert.equal(gate.releaseFulfillment(txId, "route deadline answered first"), true);
  const rec = store.get<{ fulfilled?: boolean; memo?: string; settlementStatus?: string }>("payment", txId);
  assert.equal(rec?.fulfilled, false);
  assert.equal(rec?.settlementStatus, "settled", "release never unsettles the payment");
  assert.ok(rec?.memo?.includes("fulfilment released: route deadline answered first"));
  assert.ok(rec?.memo?.includes(before?.memo ?? ""), "the earlier memo is kept");
});

test("releaseFulfillment refuses an unknown payment id", async () => {
  const { gate } = await paidPayment();
  assert.equal(gate.releaseFulfillment(`${PAYER}@42.000000000`, "nope"), false);
});

test("releaseFulfillment refuses a payment that is not currently fulfilled", async () => {
  const { gate, txId } = await paidPayment();
  assert.equal(gate.releaseFulfillment(txId, "first release"), true);
  assert.equal(gate.releaseFulfillment(txId, "second release"), false, "already released");
  const rec = store.get<{ memo?: string }>("payment", txId);
  assert.equal(rec?.memo?.split("fulfilment released:").length, 2, "the note was appended once");
});

test("a released payment fulfils once more, and only once, under parallel claims", async () => {
  const { gate, txId } = await paidPayment();
  assert.equal(gate.releaseFulfillment(txId, "route deadline answered first"), true);

  const [a, b] = await Promise.all([
    gate.settle("security_assessment", headerFor(txId), RESOURCE),
    gate.settle("security_assessment", headerFor(txId), RESOURCE),
  ]);
  const paid = [a, b].filter((o) => o.kind === "paid").length;
  assert.equal(paid, 1, "exactly one parallel claim wins");
  assert.equal(store.get<{ fulfilled?: boolean }>("payment", txId)?.fulfilled, true);

  const after = await gate.settle("security_assessment", headerFor(txId), RESOURCE);
  assert.equal(after.kind, "reject", "fulfilled again means used up");
  if (after.kind !== "reject") return;
  assert.equal(after.status, 402);
  assert.ok(after.headers["PAYMENT-REQUIRED"], "used-up payment gets a fresh challenge");
});
