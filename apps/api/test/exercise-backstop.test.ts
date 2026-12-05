/**
 * Backstop in the exercise route handler: a slot taken between the precheck and
 * the job creation (here: an exercise job appears while the payment settles)
 * answers 409, never starts a second run, and releases the payment's fulfilment
 * claim so the same header can be retried. Hermetic: injected gate, own temp DB.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

const dbDir = mkdtempSync(join(tmpdir(), "continuum-backstop-"));
process.env.CONTINUUM_API_NO_LISTEN = "1";
process.env.CONTINUUM_DB = join(dbDir, "test.db");
process.env.CONTINUUM_ACCOUNT_ID = "0.0.1234"; // dummy id; the settle path is faked
process.env.PUBLIC_API_BASE = "http://127.0.0.1:8790";
process.env.X402_FACILITATOR = "remote"; // never the key-loading local mode

const { store, nowIso } = await import("@continuum/shared");
const { setExerciseChainProbeForTests } = await import("@continuum/security-agent");
const { resetExerciseReservationsForTests } = await import("../src/exercise-precheck.ts");
const { setJobRunnerForTests } = await import("../src/jobs.ts");
const { app } = await import("../src/server.ts");

setJobRunnerForTests(async () => {});
test.after(() => {
  setJobRunnerForTests();
  resetExerciseReservationsForTests();
  rmSync(dbDir, { recursive: true, force: true });
});

const EXECUTOR = "0x2222222222222222222222222222222222222222";
const VAULT = "0x4444444444444444444444444444444444444444";
store.put("agent", "backstopper", {
  agentId: "backstopper",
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

test("a job appearing during settle gives 409 and releases the payment's fulfilment", async (t) => {
  const { AccountId, Hbar, TransactionId, TransferTransaction } = await import("@hiero-ledger/sdk");
  const { encodePaymentSignatureHeader } = await import("@x402/core/http");
  const { X402PaymentGate, setGateForTests } = await import("@continuum/payments");
  const { HBAR_ASSET } = await import("@continuum/payments");

  const PAY_TO = "0.0.1234";
  const PAYER = "0.0.7777";
  const AMOUNT = "500000000";
  const RESOURCE = "http://127.0.0.1:8790/api/recovery-exercises";
  const txId = "0.0.7777@1700008888.000000043";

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
      // The race the backstop covers: a running exercise job appears while the
      // payment is settling, after the precheck already passed.
      store.put("job", "job_backstop_race", {
        jobId: "job_backstop_race",
        kind: "recovery_exercise",
        agentId: "backstopper",
        status: "running",
        createdAt: nowIso(),
        updatedAt: nowIso(),
        timeline: [],
      }, "backstopper");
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

  const { server, port } = await listen();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/recovery-exercises`, {
      method: "POST",
      headers: { "content-type": "application/json", "PAYMENT-SIGNATURE": header },
      body: JSON.stringify({ agentId: "backstopper" }),
    });
    assert.equal(res.status, 409);
    const body = (await res.json()) as { error?: string; paymentId?: string; settled?: boolean; retry?: string };
    assert.match(body.error ?? "", /already running/);

    const payments = store.list<{ paymentId: string; settlementStatus: string; fulfilled?: boolean }>("payment");
    assert.equal(payments.length, 1);
    assert.equal(body.paymentId, payments[0]!.paymentId, "the 409 names the settled payment");
    assert.equal(body.settled, true);
    assert.match(body.retry ?? "", /same PAYMENT-SIGNATURE header/);

    const jobs = store.list<{ jobId: string }>("job", { agentId: "backstopper" });
    assert.equal(jobs.length, 1, "no second job created");
    assert.equal(payments[0]!.settlementStatus, "settled");
    assert.ok(!payments[0]!.fulfilled, "the payment's fulfilment claim was released for a retry");
  } finally {
    server.close();
  }
});
