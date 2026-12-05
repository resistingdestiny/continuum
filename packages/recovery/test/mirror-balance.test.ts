/**
 * Balance snapshot replay, with mirror fakes. No network, no keys, no transactions.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { getBalanceSnapshot } from "../src/mirror.ts";

interface FakeMirrorState {
  /** balance snapshots, ascending by timestamp */
  snapshots: { timestamp: string; balance: string }[];
  /** the account's HBAR movements */
  transfers: { timestamp: string; amount: number; result?: string }[];
  /** captured request urls, for assertions */
  calls: string[];
}

function fakeMirror(state: FakeMirrorState) {
  return (async (input: unknown) => {
    const url = new URL(String(input as string | URL));
    state.calls.push(url.pathname + url.search);
    if (url.pathname.startsWith("/api/v1/transactions")) {
      const ts = url.searchParams.getAll("timestamp");
      const gt = ts.find((t) => t.startsWith("gt:"))?.slice(3);
      const lte = ts.find((t) => t.startsWith("lte:"))?.slice(4);
      const txs = state.transfers
        .filter((t) => (!gt || Number(t.timestamp) > Number(gt)) && (!lte || Number(t.timestamp) <= Number(lte)))
        .map((t) => ({
          transaction_id: `0.0.7@${t.timestamp}`,
          result: t.result ?? "SUCCESS",
          consensus_timestamp: t.timestamp,
          transfers: [{ account: "0.0.7", amount: t.amount }],
        }));
      return new Response(JSON.stringify({ transactions: txs, links: { next: null } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.pathname.startsWith("/api/v1/balances")) {
      const lte = url.searchParams
        .getAll("timestamp")
        .find((t) => t.startsWith("lte:"))
        ?.slice(4);
      const eligible = state.snapshots.filter((s) => !lte || Number(s.timestamp) <= Number(lte));
      // The mirror returns the LATEST snapshot in the window, not the first.
      const snap = eligible[eligible.length - 1];
      return new Response(
        JSON.stringify(
          snap
            ? { timestamp: snap.timestamp, balances: [{ account: "0.0.7", balance: snap.balance }] }
            : { timestamp: null, balances: [] },
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("unknown path", { status: 400 });
  }) as typeof globalThis.fetch;
}

const realFetch = globalThis.fetch;
function withMirror(state: FakeMirrorState, fn: () => Promise<void>): Promise<void> {
  globalThis.fetch = fakeMirror(state);
  return fn().finally(() => {
    globalThis.fetch = realFetch;
  });
}

test("exact tie: a snapshot at the payment time is used as-is", async () => {
  const state: FakeMirrorState = {
    snapshots: [{ timestamp: "1000", balance: "90" }],
    transfers: [],
    calls: [],
  };
  await withMirror(state, async () => {
    const snap = await getBalanceSnapshot("0.0.7", "1000", { mirror: { baseUrl: "http://fake" } });
    assert.equal(snap.timestamp, "1000");
    assert.equal(snap.snapshotTimestamp, "1000");
    assert.equal(snap.balance, 90n);
    assert.equal(snap.transfersApplied, 0);
  });
});

test("snapshot before the payment plus transfers: the balance right after the payment", async () => {
  const state: FakeMirrorState = {
    snapshots: [{ timestamp: "950", balance: "100" }],
    transfers: [
      { timestamp: "980", amount: -10 },
      { timestamp: "1000", amount: 5 },
    ],
    calls: [],
  };
  await withMirror(state, async () => {
    const snap = await getBalanceSnapshot("0.0.7", "1000", { mirror: { baseUrl: "http://fake" } });
    assert.equal(snap.snapshotTimestamp, "950");
    assert.equal(snap.balance, 95n); // 100 - 10 + 5
    assert.equal(snap.transfersApplied, 2);
    // The returned balance is effective at the payment time.
    assert.equal(snap.timestamp, "1000");
  });
});

test("a transfer after the payment is ignored", async () => {
  const state: FakeMirrorState = {
    snapshots: [{ timestamp: "950", balance: "100" }],
    transfers: [
      { timestamp: "980", amount: -10 },
      { timestamp: "1200", amount: -50 },
    ],
    calls: [],
  };
  await withMirror(state, async () => {
    const snap = await getBalanceSnapshot("0.0.7", "1000", { mirror: { baseUrl: "http://fake" } });
    assert.equal(snap.balance, 90n);
    assert.equal(snap.transfersApplied, 1);
  });
});

test("a failed transfer never moves the balance", async () => {
  const state: FakeMirrorState = {
    snapshots: [{ timestamp: "950", balance: "100" }],
    transfers: [
      { timestamp: "980", amount: -10, result: "CONTRACT_REVERT_EXECUTED" },
      { timestamp: "990", amount: 5 },
    ],
    calls: [],
  };
  await withMirror(state, async () => {
    const snap = await getBalanceSnapshot("0.0.7", "1000", { mirror: { baseUrl: "http://fake" } });
    assert.equal(snap.balance, 105n);
    assert.equal(snap.transfersApplied, 1);
  });
});

test("no snapshot at or before the bound: the caller learns the read failed", async () => {
  const state: FakeMirrorState = {
    snapshots: [{ timestamp: "1010", balance: "90" }],
    transfers: [],
    calls: [],
  };
  await withMirror(state, async () => {
    await assert.rejects(
      () => getBalanceSnapshot("0.0.7", "1000", { mirror: { baseUrl: "http://fake" } }),
      /no balance row/,
    );
  });
});
