import test from "node:test";
import assert from "node:assert/strict";
import { readEnsUntilCaughtUp } from "../src/verify.ts";

const noSleep = { sleep: async () => {} };

function reader(versions: (string | null)[]) {
  let i = 0;
  return async () => ["0xabc", versions[Math.min(i++, versions.length - 1)]] as const;
}

test("a record already at or past the rotation version is read once", async () => {
  for (const v of ["7", "9"]) {
    const r = await readEnsUntilCaughtUp(reader([v]), 7n, noSleep);
    assert.equal(r.reads, 1);
    assert.equal(r.records[1], v);
  }
});

test("a lagging record is re-read until it catches up", async () => {
  const r = await readEnsUntilCaughtUp(reader(["6", "6", "7"]), 7n, noSleep);
  assert.equal(r.reads, 3);
  assert.equal(r.records[1], "7");
});

test("a record that never catches up stops after the retry budget", async () => {
  const slept: number[] = [];
  const r = await readEnsUntilCaughtUp(reader(["6"]), 7n, { retries: 3, delayMs: 10, sleep: async (ms) => void slept.push(ms) });
  assert.equal(r.reads, 4);
  assert.deepEqual(slept, [10, 10, 10]);
  assert.equal(r.records[1], "6");
});

test("missing, non-numeric records and an unknown rotation version never wait", async () => {
  for (const [v, rv] of [[null, 7n], ["abc", 7n], ["1", undefined]] as const) {
    const r = await readEnsUntilCaughtUp(reader([v, "7"]), rv, noSleep);
    assert.equal(r.reads, 1);
  }
});
