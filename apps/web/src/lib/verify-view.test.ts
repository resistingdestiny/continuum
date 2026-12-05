import assert from "node:assert/strict";
import test from "node:test";
import { LEGACY_OUTCOME_PREFIX } from "@continuum/recovery/boundaries";
import { checkStatus, legacyOutcome, legacyPqNote } from "./verify-view.ts";

test("only an outcome with the legacy prefix replaces the badge", () => {
  const outcome = `${LEGACY_OUTCOME_PREFIX}; 11 of 12 checks re-verified`;
  assert.equal(legacyOutcome({ valid: false, outcome }), outcome);
  assert.equal(legacyOutcome({ valid: false, outcome: "something else happened" }), undefined);
  assert.equal(legacyOutcome({ valid: false }), undefined);
  assert.equal(legacyOutcome({ valid: true, outcome: "  " }), undefined);
});

test("a skip is never a failure, even when passed is false", () => {
  assert.equal(checkStatus({ name: "attack_reverted", passed: false, status: "skip", detail: "not run" }), "skip");
  assert.equal(checkStatus({ name: "evidence_hash", passed: false, detail: "mismatch" }), "fail");
  assert.equal(checkStatus({ name: "expiry", passed: true, detail: "ok" }), "pass");
});

test("a missing statement with a recorded check is a note, and the rows stay the verifier's", () => {
  const rows = [
    { name: "expiry", passed: true, detail: "ok" },
    { name: "pq_credential_statement", passed: false, detail: "statement recorded at issue, hash abc" },
  ];
  assert.equal(legacyPqNote(null, rows), "legacy, not counted");
  assert.equal(rows.length, 2);
  assert.equal(rows[1]?.detail, "statement recorded at issue, hash abc");
  assert.equal(legacyPqNote(null, [{ name: "expiry" }]), undefined);
  assert.equal(legacyPqNote({ statementHash: "abc" }, rows), undefined);
});
