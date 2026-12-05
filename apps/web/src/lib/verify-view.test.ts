import assert from "node:assert/strict";
import test from "node:test";
import { LEGACY_OUTCOME_PREFIX } from "@continuum/recovery/boundaries";
import { checkRowKind } from "./timeline.ts";
import { legacyOutcome } from "./verify-view.ts";

test("only an outcome with the legacy prefix replaces the badge", () => {
  const outcome = `${LEGACY_OUTCOME_PREFIX}; 11 of 12 checks re-verified`;
  assert.equal(legacyOutcome({ valid: false, outcome }), outcome);
  assert.equal(legacyOutcome({ valid: false, outcome: "something else happened" }), undefined);
  assert.equal(legacyOutcome({ valid: false }), undefined);
  assert.equal(legacyOutcome({ valid: true, outcome: "  " }), undefined);
});

test("skip is the only status that wins over passed", () => {
  assert.equal(checkRowKind({ name: "attack_reverted", passed: false, status: "skip", detail: "not run" }), "skip");
  assert.equal(checkRowKind({ name: "expiry", passed: false, status: "pass", detail: "recorded pass, boolean false" }), "fail");
  assert.equal(checkRowKind({ name: "evidence_hash", passed: false, detail: "mismatch" }), "fail");
  assert.equal(checkRowKind({ name: "expiry", passed: true, status: "fail", detail: "ok" }), "pass");
});
