/**
 * The exercise hold on the real Express stack. A client that drops a verified,
 * still-settling request must not leave a hold that refuses the next caller.
 * Hermetic: scripted gate, dummy account id, own temp DB; nothing signed or paid.
 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

const dbDir = mkdtempSync(join(tmpdir(), "continuum-abort-"));
process.env.CONTINUUM_API_NO_LISTEN = "1";
process.env.CONTINUUM_DB = join(dbDir, "test.db");
process.env.CONTINUUM_ACCOUNT_ID = "0.0.1234"; // dummy id; the settle path is faked
process.env.PUBLIC_API_BASE = "http://127.0.0.1:8790";
process.env.X402_FACILITATOR = "remote"; // never the key-loading local mode
process.env.EXERCISE_COOLDOWN_MS = "0";

const { store } = await import("@continuum/shared");
const { setExerciseChainProbeForTests } = await import("@continuum/security-agent");
const { exerciseReservationActive, resetExerciseReservationsForTests } = await import("../src/exercise-precheck.ts");
const { setJobRunnerForTests } = await import("../src/jobs.ts");
const { setGateForTests } = await import("@continuum/payments");
const { makePaymentHeader, makeScriptedGate } = await import("./helpers.ts");
const { app } = await import("../src/server.ts");

// A created job must not block the next caller in these tests.
setJobRunnerForTests(async (jobId) => {
  store.update("job", jobId, (j: { status: string }) => ({ ...j, status: "failed" }));
});
test.after(() => {
  setJobRunnerForTests();
  resetExerciseReservationsForTests();
  rmSync(dbDir, { recursive: true, force: true });
});

const EXECUTOR = "0x2222222222222222222222222222222222222222";
store.put("agent", "abortee", {
  agentId: "abortee",
  exerciseEligible: true,
  treasuryAddress: "0x4444444444444444444444444444444444444444",
  executionAccount: EXECUTOR,
  network: "hedera-testnet",
});

const TX_A = "0.0.7777@1700010001.000000001";
const TX_B = "0.0.7777@1700010002.000000002";
const headerA = makePaymentHeader(TX_A);
const headerB = makePaymentHeader(TX_B);

/** Waits until the hold is gone, or gives up after `ms`. Returns whether it is still held. */
async function heldAfter(agentId: string, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!exerciseReservationActive(agentId)) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  return exerciseReservationActive(agentId);
}

function listen(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as AddressInfo).port }));
    server.on("error", reject);
  });
}

function post(port: number, header: string): Promise<number> {
  return fetch(`http://127.0.0.1:${port}/api/recovery-exercises`, {
    method: "POST",
    headers: { "content-type": "application/json", "PAYMENT-SIGNATURE": header },
    body: JSON.stringify({ agentId: "abortee" }),
  }).then((r) => r.status);
}

/** Sends the request, then destroys the socket after `afterMs` without reading a response. */
function postAndDrop(port: number, header: string, afterMs: number): Promise<void> {
  return new Promise((resolve) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      path: "/api/recovery-exercises",
      method: "POST",
      headers: { "content-type": "application/json", "PAYMENT-SIGNATURE": header },
    });
    req.on("error", () => resolve());
    req.end(JSON.stringify({ agentId: "abortee" }));
    setTimeout(() => {
      req.destroy();
      resolve();
    }, afterMs);
  });
}

test("a verified request whose client drops mid-settle does not block the next caller", async (t) => {
  setExerciseChainProbeForTests(async () => ({ chainId: 296, executor: EXECUTOR as `0x${string}` }));
  setGateForTests(makeScriptedGate({ settleDelayMs: 500 }));
  t.after(() => setGateForTests(undefined));
  const { server, port } = await listen();
  try {
    await postAndDrop(port, headerA, 100);
    assert.equal(exerciseReservationActive("abortee"), true, "held while the dropped request is still settling");
    assert.equal(await heldAfter("abortee", 10_000), false, "the gate finished, so the hold is released");
    const status = await post(port, headerB);
    assert.notEqual(status, 409, "the next caller is not refused as already running");
    assert.equal(status, 202);
  } finally {
    server.close();
  }
});

test("a dropped client during the vault read leaves no hold behind", async (t) => {
  setExerciseChainProbeForTests(async () => {
    await new Promise((r) => setTimeout(r, 200));
    throw new Error("rpc down");
  });
  setGateForTests(makeScriptedGate());
  t.after(() => setGateForTests(undefined));
  const { server, port } = await listen();
  try {
    await postAndDrop(port, headerA, 30);
    assert.equal(await heldAfter("abortee", 2_000), false, "a refused read never held");
  } finally {
    server.close();
  }
});
