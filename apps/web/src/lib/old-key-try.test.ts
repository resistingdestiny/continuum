/**
 * Old-key try error handling, with fakes. No network, no keys, no transactions.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { ApiError, tryOldKey } from "./api.ts";

function fakeFetch(status: number, body: unknown): typeof globalThis.fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as typeof globalThis.fetch;
}

test("a 503 with a tx carries the explorer link on the error", async () => {
  globalThis.fetch = fakeFetch(503, {
    error: "sent but not confirmed",
    tx: {
      id: "0.0.12345@1700000000.000000000",
      url: "https://hashscan.io/testnet/transaction/0.0.12345@1700000000.000000000",
    },
    remainingToday: 2,
  });

  const err = await tryOldKey("0x0000000000000000000000000000000000000001").then(
    () => assert.fail("should throw"),
    (e) => e,
  );
  assert.ok(err instanceof ApiError);
  assert.equal(err.status, 503);
  assert.equal(err.message, "sent but not confirmed");
  assert.deepEqual(err.tx, {
    id: "0.0.12345@1700000000.000000000",
    url: "https://hashscan.io/testnet/transaction/0.0.12345@1700000000.000000000",
  });
  assert.equal(err.remainingRuns, 2);
});

test("a 503 without a tx leaves tx undefined", async () => {
  globalThis.fetch = fakeFetch(503, { error: "not confirmed" });

  const err = await tryOldKey("0x0000000000000000000000000000000000000001").then(
    () => assert.fail("should throw"),
    (e) => e,
  );
  assert.ok(err instanceof ApiError);
  assert.equal(err.tx, undefined);
  assert.equal(err.remainingRuns, undefined);
});

test("an EVM-style tx shape is normalised to id and url", async () => {
  globalThis.fetch = fakeFetch(503, {
    error: "sent but not confirmed",
    tx: { hash: "0x" + "ab".repeat(32), hashscanUrl: "https://hashscan.io/testnet/transaction/0xab" },
  });

  const err = await tryOldKey("0x0000000000000000000000000000000000000001").then(
    () => assert.fail("should throw"),
    (e) => e,
  );
  assert.ok(err instanceof ApiError);
  assert.deepEqual(err.tx, {
    id: "0x" + "ab".repeat(32),
    url: "https://hashscan.io/testnet/transaction/0xab",
  });
});

test("a tx link that is not on HashScan is dropped, not rendered", async () => {
  for (const url of ["javascript:alert(1)", "https://evil.example/tx/0xab", "http://hashscan.io/testnet/transaction/0xab"]) {
    globalThis.fetch = fakeFetch(503, { error: "sent but not confirmed", tx: { hash: "0xab", hashscanUrl: url } });
    await assert.rejects(tryOldKey("0x000000000000000000000000000000000000dEaD"), (e: unknown) => {
      assert.ok(e instanceof ApiError);
      assert.equal((e as ApiError).tx, undefined, url);
      return true;
    });
  }
});
