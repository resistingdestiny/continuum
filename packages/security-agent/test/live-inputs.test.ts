import test from "node:test";
import assert from "node:assert/strict";

// Pinned rather than deleted: loading .env never overrides a variable that is already set,
// so a developer .env with the flag on cannot leak into this test.
process.env.CONTINUUM_LIVE_INPUTS = "0";
delete process.env.NODE_TEST_CONTEXT;

const { getExternalInput } = await import("../src/deps.ts");

test("no live-input flag means no purchase, even outside node:test", async () => {
  assert.equal(process.env.NODE_TEST_CONTEXT, undefined);
  assert.equal(process.env.CONTINUUM_LIVE_INPUTS, "0");
  assert.equal(await getExternalInput(), undefined);
});

test("the flag alone is not enough once test mode is on", async () => {
  process.env.CONTINUUM_LIVE_INPUTS = "1";
  const { setDepsForTests, getExternalInput: again } = await import("../src/deps.ts");
  setDepsForTests({});
  assert.equal(await again(), undefined);
  process.env.CONTINUUM_LIVE_INPUTS = "0";
});
