/**
 * One overall deadline on POST /api/recovery-exercises.
 * Stall case: a stuck gate is answered 503, the hold ends when the gate finishes,
 * no job is created. Paid case: a payment that settles after the deadline is NOT
 * consumed (fulfilment claim released, paymentId logged) and a retry with the
 * same PAYMENT-SIGNATURE header creates the job exactly once.
 * Hermetic: dummy account id, injected gate and facilitator, own temp DB.
 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

const dbDir = mkdtempSync(join(tmpdir(), "continuum-deadline-"));
process.env.CONTINUUM_API_NO_LISTEN = "1";
process.env.CONTINUUM_DB = join(dbDir, "test.db");
process.env.CONTINUUM_ACCOUNT_ID = "0.0.1234"; // dummy id; the settle path is faked
process.env.PUBLIC_API_BASE = "http://127.0.0.1:8790";
process.env.X402_FACILITATOR = "remote"; // never the key-loading local mode
process.env.EXERCISE_ROUTE_DEADLINE_MS = "150";

const { store } = await import("@continuum/shared");
const { setExerciseChainProbeForTests } = await import("@continuum/security-agent");
const { exerciseReservationActive, resetExerciseReservationsForTests } = await import("../src/exercise-precheck.ts");
const { setJobRunnerForTests } = await import("../src/jobs.ts");
const { app } = await import("../src/server.ts");

setJobRunnerForTests(async () => {});
test.after(() => {
  setJobRunnerForTests();
  rmSync(dbDir, { recursive: true, force: true });
});

const EXECUTOR = "0x2222222222222222222222222222222222222222";
const VAULT = "0x4444444444444444444444444444444444444444";
store.put("agent", "slowlane", {
  agentId: "slowlane",
  exerciseEligible: true,
  treasuryAddress: VAULT,
  executionAccount: EXECUTOR,
  network: "hedera-testnet",
});
store.put("agent", "paidlane", {
  agentId: "paidlane",
  exerciseEligible: true,
  treasuryAddress: VAULT,
  executionAccount: EXECUTOR,
  network: "hedera-testnet",
});
setExerciseChainProbeForTests(async () => ({ chainId: 296, executor: EXECUTOR as `0x${string}` }));

function listen(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as AddressInfo).port }));
    server.on("error", reject);
  });
}

function post(port: number, agentId: string, signature?: string): Promise<{ status: number; body: string }> {
  return fetch(`http://127.0.0.1:${port}/api/recovery-exercises`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(signature ? { "PAYMENT-SIGNATURE": signature } : {}) },
    body: JSON.stringify({ agentId }),
  }).then(async (r) => ({ status: r.status, body: await r.text() }));
}

// ---------- stall case: unpaid request, slow facilitator ----------

function startSlowFacilitator(delayMs: number): Promise<{ server: Server; url: string }> {
  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/supported") {
      setTimeout(() => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet", extra: { feePayer: "0.0.1234" } }],
            extensions: [],
            signers: {},
          }),
        );
      }, delayMs);
      return;
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
  });
}

test("a stuck gate is answered 503, an unpaid request takes no hold, no job", async () => {
  const stub = await startSlowFacilitator(600);
  process.env.X402_FACILITATOR_URL = stub.url;
  try {
    const { server, port } = await listen();
    try {
      const first = await post(port, "slowlane");
      assert.equal(first.status, 503);
      assert.match(first.body, /could not be settled in time; retry with the same PAYMENT-SIGNATURE header/);
      assert.equal(exerciseReservationActive("slowlane"), false, "a request without a payment header never holds");

      await new Promise((r) => setTimeout(r, 1200));
      assert.equal(store.list("job", { agentId: "slowlane" }).length, 0, "no job created");

      const second = await post(port, "slowlane");
      assert.notEqual(second.status, 409, "the next caller is not refused as already running");
    } finally {
      server.close();
    }
  } finally {
    stub.server.close();
  }
});

// ---------- paid case: settle completes after the deadline ----------

test("a settle rejected after the deadline writes nothing more", async (t) => {
  const { makePaymentHeader, makeScriptedGate } = await import("./helpers.ts");
  const { setGateForTests } = await import("@continuum/payments");
  const header = makePaymentHeader("0.0.7777@1700040001.000000051");
  setGateForTests(makeScriptedGate({ settleDelayMs: 500, settleSuccess: false }));
  t.after(() => setGateForTests(undefined));

  const errors: string[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
  t.after(() => {
    console.error = origError;
  });

  const { server, port } = await listen();
  try {
    const first = await post(port, "slowlane", header);
    assert.equal(first.status, 503, "the deadline answer stands");
    await new Promise((r) => setTimeout(r, 1200));
    assert.ok(!errors.some((e) => /Cannot set headers after they are sent/.test(e)), "no double-send after the 503");
    assert.equal(exerciseReservationActive("slowlane"), false, "no hold left behind");
  } finally {
    server.close();
  }
});

test("a payment that settles after the deadline is not consumed; a retry gets the job once", async (t) => {
  const { AccountId, Hbar, TransactionId, TransferTransaction } = await import("@hiero-ledger/sdk");
  const { encodePaymentSignatureHeader } = await import("@x402/core/http");
  const { X402PaymentGate, setGateForTests } = await import("@continuum/payments");
  const { HBAR_ASSET } = await import("@continuum/payments");

  const PAY_TO = "0.0.1234";
  const PAYER = "0.0.7777";
  const AMOUNT = "500000000"; // PRICE_RECOVERY default
  const RESOURCE = "http://127.0.0.1:8790/api/recovery-exercises";
  const txId = "0.0.7777@1700009999.000000042";

  const transfer = new TransferTransaction()
    .setTransactionId(TransactionId.fromString(txId))
    .setNodeAccountIds([AccountId.fromString("0.0.3")])
    .addHbarTransfer(PAYER, Hbar.fromTinybars((BigInt(AMOUNT) * -1n).toString()))
    .addHbarTransfer(PAY_TO, Hbar.fromTinybars(AMOUNT))
    .freeze();
  const header = encodePaymentSignatureHeader({
    x402Version: 2,
    resource: { url: RESOURCE, description: "test", mimeType: "application/json" },
    accepted: {
      scheme: "exact",
      network: "hedera:testnet",
      asset: HBAR_ASSET,
      amount: AMOUNT,
      payTo: PAY_TO,
      maxTimeoutSeconds: 120,
      extra: { feePayer: "0.0.7162784" },
    },
    payload: { transaction: Buffer.from(transfer.toBytes()).toString("base64") },
  });

  const facilitator = {
    getSupported: async () => ({
      kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet" as const, extra: { feePayer: "0.0.7162784" } }],
      extensions: [],
      signers: {},
    }),
    verify: async () => ({ isValid: true, payer: PAYER }),
    settle: async () => {
      await new Promise((r) => setTimeout(r, 500)); // settles after the 150ms route deadline
      return { success: true, transaction: txId, network: "hedera:testnet" as const, payer: PAYER };
    },
  };
  const confirm = async () => ({
    transaction_id: txId,
    result: "SUCCESS",
    nonce: 0,
    charged_tx_fee: 0,
    transfers: [
      { account: PAYER, amount: -Number(AMOUNT) },
      { account: PAY_TO, amount: Number(AMOUNT) },
    ],
  });
  const gate = new X402PaymentGate(
    {
      network: "hedera:testnet",
      payTo: PAY_TO,
      facilitatorMode: "remote",
      facilitatorUrl: "http://facilitator.test",
      facilitatorTimeoutMs: 5_000,
      confirmTimeoutMs: 1_000,
      prices: { security_assessment: "100000000", recovery_exercise: AMOUNT, attestation_verification: "10000000" },
      maxTimeoutSeconds: 120,
    },
    facilitator,
    confirm,
  );
  setGateForTests(gate);
  t.after(() => setGateForTests(undefined));

  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "));
  t.after(() => {
    console.warn = origWarn;
  });

  const { server, port } = await listen();
  try {
    const first = await post(port, "paidlane", header);
    assert.equal(first.status, 503);
    assert.match(first.body, /retry with the same PAYMENT-SIGNATURE header/);
    assert.equal(exerciseReservationActive("paidlane"), true, "the verified payment holds until the gate finishes");

    // Let the settle finish against the answered response.
    await new Promise((r) => setTimeout(r, 1200));
    const payments = store.list<{ paymentId: string; settlementStatus: string; fulfilled?: boolean }>("payment").filter((p) =>
      p.paymentId.includes("1700009999"),
    );
    assert.equal(payments.length, 1);
    const paymentId = payments[0]!.paymentId;
    assert.equal(payments[0]!.settlementStatus, "settled");
    assert.ok(!payments[0]!.fulfilled, "the fulfilment claim was released");
    assert.equal(store.list("job", { agentId: "paidlane" }).length, 0, "no job created");
    assert.ok(warnings.some((w) => w.includes(paymentId)), "the paymentId was logged");
    assert.equal(exerciseReservationActive("paidlane"), false, "hold released when the gate finished");

    // Retry with the same header: the settled-but-unfulfilled payment now fulfils.
    const retry = await post(port, "paidlane", header);
    assert.equal(retry.status, 202);
    const jobs = store.list("job", { agentId: "paidlane" });
    assert.equal(jobs.length, 1, "exactly one job");
    const after = store.get<{ fulfilled?: boolean }>("payment", paymentId);
    assert.equal(after?.fulfilled, true, "the retry consumed the payment");

    // A third attempt with the same header never creates a second job.
    const third = await post(port, "paidlane", header);
    assert.notEqual(third.status, 202);
    assert.equal(store.list("job", { agentId: "paidlane" }).length, 1);
  } finally {
    server.close();
    resetExerciseReservationsForTests();
  }
});
