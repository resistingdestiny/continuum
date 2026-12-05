/**
 * One overall deadline on POST /api/recovery-exercises. With a stuck payment gate
 * (here: a facilitator that never answers /supported in time) the caller gets a
 * 503 with a fixed message, the precheck hold ends with that response, and no job
 * is created afterwards. Hermetic: dummy account id, stub facilitator, port 0.
 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

process.env.CONTINUUM_API_NO_LISTEN = "1";
process.env.CONTINUUM_DB = `/tmp/continuum-api-deadline-${process.pid}.db`;
process.env.CONTINUUM_ACCOUNT_ID = "0.0.1234"; // dummy id; the settle path is never reached
process.env.EXERCISE_ROUTE_DEADLINE_MS = "150";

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

const stub = await startSlowFacilitator(800);
process.env.X402_FACILITATOR_URL = stub.url;
test.after(() => stub.server.close());

const { store } = await import("@continuum/shared");
const { setExerciseChainProbeForTests } = await import("@continuum/security-agent");
const { exerciseReservationActive } = await import("../src/exercise-precheck.ts");
const { app } = await import("../src/server.ts");

const EXECUTOR = "0x2222222222222222222222222222222222222222";
store.put("agent", "slowlane", {
  agentId: "slowlane",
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

function post(port: number): Promise<{ status: number; body: string }> {
  return fetch(`http://127.0.0.1:${port}/api/recovery-exercises`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agentId: "slowlane" }),
  }).then(async (r) => ({ status: r.status, body: await r.text() }));
}

test("a stuck gate is answered 503 by the deadline, the hold ends, no job is created", async () => {
  const { server, port } = await listen();
  try {
    const first = await post(port);
    assert.equal(first.status, 503);
    assert.match(first.body, /the payment could not be settled in time/);
    assert.equal(exerciseReservationActive("slowlane"), false, "the 503 response releases the hold");

    // Let the late gate answer play out against the closed response.
    await new Promise((r) => setTimeout(r, 1200));
    const jobs = store.list("job", { agentId: "slowlane" });
    assert.equal(jobs.length, 0, "no job created after the deadline answered");

    // The next caller reaches the (still slow) gate instead of a 409: it is the
    // deadline again, not a stuck hold.
    const second = await post(port);
    assert.notEqual(second.status, 409);
  } finally {
    server.close();
  }
});
