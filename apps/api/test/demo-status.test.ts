import test from "node:test";
import assert from "node:assert/strict";

process.env.CONTINUUM_API_NO_LISTEN = "1";

const { PaidRequestRefused, demoFailureStatus } = await import("../src/demo.ts");

test("a refusal from the paid route keeps its 409 or 429", () => {
  assert.equal(demoFailureStatus(new PaidRequestRefused(409, "Paid request failed (409): busy")), 409);
  assert.equal(demoFailureStatus(new PaidRequestRefused(429, "Paid request failed (429): cooling down, retry in 40s")), 429);
});

test("other failures answer 503, even when the message mentions (409) or (429)", () => {
  assert.equal(demoFailureStatus(new PaidRequestRefused(500, "Paid request failed (500): boom")), 503);
  assert.equal(demoFailureStatus(new PaidRequestRefused(402, "Paid request failed (402): payment")), 503);
  assert.equal(demoFailureStatus(new Error("rpc said (429) upstream")), 503);
  assert.equal(demoFailureStatus(new Error("settlement (409) conflict")), 503);
  assert.equal(demoFailureStatus("(429)"), 503);
});
