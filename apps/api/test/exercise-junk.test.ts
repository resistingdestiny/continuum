/**
 * Junk payment headers never take the exercise hold: a loop of undecodable and
 * decodable-but-invalid headers running concurrently with one valid payment
 * leaves the payer a 202 and exactly one job. Plus the per-client rate limit.
 * Hermetic: scripted gate, dummy account id, own temp DB.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

const dbDir = mkdtempSync(join(tmpdir(), "continuum-junk-"));
process.env.CONTINUUM_API_NO_LISTEN = "1";
process.env.CONTINUUM_DB = join(dbDir, "test.db");
process.env.CONTINUUM_ACCOUNT_ID = "0.0.1234"; // dummy id; the settle path is faked
process.env.PUBLIC_API_BASE = "http://127.0.0.1:8790";
process.env.X402_FACILITATOR = "remote"; // never the key-loading local mode
process.env.EXERCISE_COOLDOWN_MS = "0";

const { store } = await import("@continuum/shared");
const { setExerciseChainProbeForTests } = await import("@continuum/security-agent");
const {
  exerciseRate,
  exerciseReservationActive,
  resetExerciseRateForTests,
  resetExerciseReservationsForTests,
} = await import("../src/exercise-precheck.ts");
const { setJobRunnerForTests } = await import("../src/jobs.ts");
const { setGateForTests } = await import("@continuum/payments");
const { makePaymentHeader, makeScriptedGate } = await import("./helpers.ts");
const { app } = await import("../src/server.ts");

setJobRunnerForTests(async () => {});
test.after(() => {
  setJobRunnerForTests();
  resetExerciseReservationsForTests();
  resetExerciseRateForTests();
  rmSync(dbDir, { recursive: true, force: true });
});

const EXECUTOR = "0x2222222222222222222222222222222222222222";
store.put("agent", "junkyard", {
  agentId: "junkyard",
  exerciseEligible: true,
  treasuryAddress: "0x4444444444444444444444444444444444444444",
  executionAccount: EXECUTOR,
  network: "hedera-testnet",
});
store.put("agent", "ratelane", {
  agentId: "ratelane",
  exerciseEligible: true,
  treasuryAddress: "0x4444444444444444444444444444444444444444",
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

function post(port: number, header?: string, agentId = "junkyard"): Promise<{ status: number; body: string; retryAfter: string | null }> {
  return fetch(`http://127.0.0.1:${port}/api/recovery-exercises`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(header ? { "PAYMENT-SIGNATURE": header } : {}) },
    body: JSON.stringify({ agentId }),
  }).then(async (r) => ({ status: r.status, body: await r.text(), retryAfter: r.headers.get("retry-after") }));
}

test("a junk header loop never blocks one valid payment", async (t) => {
  const goodTx = "0.0.7777@1700020001.000000011";
  const goodHeader = makePaymentHeader(goodTx);
  // Mark exactly the good transfer as valid; every other decodable payload fails verify.
  const { decodePaymentSignatureHeader } = await import("@x402/core/http");
  const validTransactions = new Set([
    (decodePaymentSignatureHeader(goodHeader).payload as { transaction: string }).transaction,
  ]);

  exerciseRate.maxPerMinute = 100; // the loop itself is what this test measures
  t.after(() => {
    exerciseRate.maxPerMinute = 6;
  });
  setGateForTests(makeScriptedGate({ validTransactions }));
  t.after(() => setGateForTests(undefined));

  const { server, port } = await listen();
  try {
    const junk: Promise<{ status: number; body: string }>[] = [];
    for (let i = 0; i < 4; i++) junk.push(post(port, `undecodable-junk-${i}`));
    for (let i = 0; i < 4; i++) junk.push(post(port, makePaymentHeader(`0.0.7777@170003000${i}.000000077`)));
    const paid = post(port, goodHeader);
    const results = await Promise.all([...junk, paid]);

    const paidResult = results[results.length - 1]!;
    assert.equal(paidResult.status, 202, "the valid payment gets through");
    for (const r of results.slice(0, -1)) {
      assert.equal(r.status, 402, "junk is refused by decode or verify, never a hold");
    }
    assert.equal(store.list("job", { agentId: "junkyard" }).length, 1, "exactly one job");
    assert.equal(exerciseReservationActive("junkyard"), false, "no hold left behind");
  } finally {
    server.close();
  }
});

test("the per-client rate limit answers 429 with Retry-After", async (t) => {
  resetExerciseRateForTests();
  exerciseRate.maxPerMinute = 3;
  setGateForTests(makeScriptedGate());
  t.after(() => {
    exerciseRate.maxPerMinute = 6;
    resetExerciseRateForTests();
    setGateForTests(undefined);
  });
  const { server, port } = await listen();
  try {
    const statuses: number[] = [];
    let retryAfter: string | null = null;
    for (let i = 0; i < 4; i++) {
      const r = await post(port, undefined, "ratelane");
      statuses.push(r.status);
      retryAfter = r.retryAfter;
    }
    assert.deepEqual(statuses.slice(0, 3), [402, 402, 402], "first three reach the gate");
    assert.equal(statuses[3], 429);
    assert.ok(Number(retryAfter) >= 1, "Retry-After header set");
  } finally {
    server.close();
  }
});
