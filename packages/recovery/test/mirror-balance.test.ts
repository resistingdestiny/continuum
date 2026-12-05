/**
 * Balance snapshot windowing, with mirror fakes. No network, no keys, no transactions.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { getBalanceSnapshot } from "../src/mirror.ts";

interface FakeMirrorState {
  /** snapshots, ascending by timestamp */
  snapshots: { timestamp: string; balance: string }[];
  /** consensus timestamps of later balance movements */
  movements: string[];
  /** captured /api/v1/balances request urls */
  balanceCalls: string[];
}

function fakeMirror(state: FakeMirrorState) {
  return (async (input: unknown) => {
    const url = new URL(String(input as string | URL));
    if (url.pathname.startsWith("/api/v1/transactions")) {
      const gt = url.searchParams.getAll("timestamp").find((t) => t.startsWith("gt:"))?.slice(3);
      const txs = state.movements
        .filter((m) => !gt || Number(m) > Number(gt))
        .map((m) => ({
          transaction_id: `0.0.7@${m}`,
          result: "SUCCESS",
          consensus_timestamp: m,
          transfers: [{ account: "0.0.7", amount: -1 }],
        }));
      return new Response(JSON.stringify({ transactions: txs, links: { next: null } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.pathname.startsWith("/api/v1/balances")) {
      state.balanceCalls.push(url.pathname + url.search);
      const ts = url.searchParams.getAll("timestamp");
      const gte = ts.find((t) => t.startsWith("gte:"))?.slice(4);
      const lt = ts.find((t) => t.startsWith("lt:"))?.slice(3);
      const snap = state.snapshots.find(
        (s) => (!gte || Number(s.timestamp) >= Number(gte)) && (!lt || Number(s.timestamp) < Number(lt)),
      );
      return new Response(
        JSON.stringify(
          snap
            ? { timestamp: snap.timestamp, balances: [{ account: "0.0.7", balance: snap.balance }] }
            : { timestamp: gte ?? "0", balances: [] },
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

test("exact tie: a snapshot at the payment time is used", async () => {
  const state: FakeMirrorState = {
    snapshots: [{ timestamp: "1000", balance: "90" }],
    movements: [],
    balanceCalls: [],
  };
  await withMirror(state, async () => {
    const snap = await getBalanceSnapshot("0.0.7", "1000", { mirror: { baseUrl: "http://fake" } });
    assert.equal(snap.timestamp, "1000");
    assert.equal(snap.balance, 90n);
  });
});

test("later snapshot: the first snapshot at or after the payment is used, not the earlier one", async () => {
  const state: FakeMirrorState = {
    snapshots: [
      { timestamp: "950", balance: "100" },
      { timestamp: "1010", balance: "90" },
    ],
    movements: [],
    balanceCalls: [],
  };
  await withMirror(state, async () => {
    const snap = await getBalanceSnapshot("0.0.7", "1000", { mirror: { baseUrl: "http://fake" } });
    assert.equal(snap.timestamp, "1010");
    assert.equal(snap.balance, 90n);
  });
});

test("a later movement that changed the balance: the window is closed before it", async () => {
  const state: FakeMirrorState = {
    snapshots: [
      { timestamp: "1010", balance: "90" },
      { timestamp: "2010", balance: "50" },
    ],
    movements: ["2000"],
    balanceCalls: [],
  };
  await withMirror(state, async () => {
    const snap = await getBalanceSnapshot("0.0.7", "1000", { mirror: { baseUrl: "http://fake" } });
    // The in-window snapshot, not the post-movement one.
    assert.equal(snap.timestamp, "1010");
    assert.equal(snap.balance, 90n);
    assert.ok(state.balanceCalls[0].includes(encodeURIComponent("lt:2000")));
  });
});

test("no in-window snapshot: the caller learns the read failed", async () => {
  const state: FakeMirrorState = {
    snapshots: [{ timestamp: "950", balance: "100" }],
    movements: [],
    balanceCalls: [],
  };
  await withMirror(state, async () => {
    await assert.rejects(() => getBalanceSnapshot("0.0.7", "1000", { mirror: { baseUrl: "http://fake" } }), /no balance row/);
  });
});
