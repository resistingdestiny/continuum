/**
 * The exercise hold on the real Express stack. A client that drops an unpaid request must
 * not leave a hold that refuses the next caller. Port 0, nothing is signed or paid.
 *
 * Hermetic: the 402 challenge path reads CONTINUUM_ACCOUNT_ID and asks the facilitator
 * for its supported kinds. Both are stubbed here: a dummy account id (never used to
 * sign, the settle path is never reached) and a local stub facilitator that only
 * answers GET /supported. Set before the imports so no repo .env value wins.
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
process.env.CONTINUUM_ACCOUNT_ID = "0.0.1234"; // dummy id; the challenge path never signs
process.env.X402_FACILITATOR = "remote"; // never the key-loading local mode
test.after(() => rmSync(dbDir, { recursive: true, force: true }));

/** Stub facilitator: answers GET /supported the way the gate expects, nothing else. */
function startStubFacilitator(): Promise<{ server: Server; url: string }> {
  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/supported") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet", extra: { feePayer: "0.0.1234" } }],
          extensions: [],
          signers: {},
        }),
      );
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "stub facilitator only answers /supported" }));
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

const stub = await startStubFacilitator();
process.env.X402_FACILITATOR_URL = stub.url;
test.after(() => stub.server.close());

const { store } = await import("@continuum/shared");
const { setExerciseChainProbeForTests } = await import("@continuum/security-agent");
const { exerciseReservationActive } = await import("../src/exercise-precheck.ts");
const { app } = await import("../src/server.ts");

const EXECUTOR = "0x2222222222222222222222222222222222222222";
store.put("agent", "abortee", {
  agentId: "abortee",
  exerciseEligible: true,
  treasuryAddress: "0x4444444444444444444444444444444444444444",
  executionAccount: EXECUTOR,
  network: "hedera-testnet",
});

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

/** A payment header marks a paying request; only those take the precheck hold. */
const PAY_HEADER = { "PAYMENT-SIGNATURE": "test-payment-header" };

function post(port: number): Promise<number> {
  return fetch(`http://127.0.0.1:${port}/api/recovery-exercises`, {
    method: "POST",
    headers: { "content-type": "application/json", ...PAY_HEADER },
    body: JSON.stringify({ agentId: "abortee" }),
  }).then((r) => r.status);
}

/** Sends the request, then destroys the socket after `afterMs` without reading a response. */
function postAndDrop(port: number, afterMs: number): Promise<void> {
  return new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port, path: "/api/recovery-exercises", method: "POST", headers: { "content-type": "application/json", ...PAY_HEADER } });
    req.on("error", () => resolve());
    req.end(JSON.stringify({ agentId: "abortee" }));
    setTimeout(() => {
      req.destroy();
      resolve();
    }, afterMs);
  });
}

test("a paid request whose client drops mid-gate does not block the next caller", async () => {
  const { server, port } = await listen();
  try {
    // The vault read is slow, so the client is gone before the gate answers.
    setExerciseChainProbeForTests(async () => {
      await new Promise((r) => setTimeout(r, 300));
      return { chainId: 296, executor: EXECUTOR as `0x${string}` };
    });
    await postAndDrop(port, 50);
    assert.equal(exerciseReservationActive("abortee"), true, "held while the dropped request is still being processed");
    assert.equal(await heldAfter("abortee", 10_000), false, "the gate ended the response, so the hold is released");
    setExerciseChainProbeForTests(async () => ({ chainId: 296, executor: EXECUTOR as `0x${string}` }));
    const status = await post(port);
    assert.notEqual(status, 409, "the next caller is not refused as already running");
    assert.equal(status, 402);
  } finally {
    server.close();
  }
});

test("a dropped client during the vault read still releases when that read is refused", async () => {
  const { server, port } = await listen();
  try {
    setExerciseChainProbeForTests(async () => {
      await new Promise((r) => setTimeout(r, 200));
      throw new Error("rpc down");
    });
    await postAndDrop(port, 30);
    assert.equal(await heldAfter("abortee", 10_000), false);
  } finally {
    server.close();
  }
});
