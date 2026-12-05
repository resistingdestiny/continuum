import assert from "node:assert/strict";
import test from "node:test";
import { checkStatus, isLegacyPqAttestation, legacyOutcome, withLegacyPqCheck } from "./verify-view.ts";

test("a legacy outcome replaces a valid or invalid badge", () => {
  assert.equal(legacyOutcome({ valid: false, outcome: "legacy: issued before the refused-call field; 8 of 9 checks re-verified" }), "legacy: issued before the refused-call field; 8 of 9 checks re-verified");
  assert.equal(legacyOutcome({ valid: false }), undefined);
  assert.equal(legacyOutcome({ valid: true, outcome: "  " }), undefined);
});

test("a skip is never a failure, even when passed is false", () => {
  assert.equal(checkStatus({ name: "attack_reverted", passed: false, status: "skip", detail: "not run" }), "skip");
  assert.equal(checkStatus({ name: "evidence_hash", passed: false, detail: "mismatch" }), "fail");
  assert.equal(checkStatus({ name: "expiry", passed: true, detail: "ok" }), "pass");
});

test("the four older documents show the statement check as legacy, not counted", () => {
  for (const id of ["att_a5af7906c2424f61", "att_3699cbc5511c4c6c", "att_d3d91abe83224e22", "att_2628dfd5068f4fb8"]) {
    assert.equal(isLegacyPqAttestation(id), true);
    const rows = withLegacyPqCheck(id, null, [{ name: "expiry", passed: true, detail: "ok" }]);
    const pq = rows.find((c) => c.name === "pq_credential_statement");
    assert.equal(pq?.status, "skip");
    assert.equal(pq?.detail, "legacy, not counted");
  }
  assert.equal(withLegacyPqCheck("att_later", null, []).some((c) => c.name === "pq_credential_statement"), false);
  assert.equal(
    withLegacyPqCheck("att_a5af7906c2424f61", { statementHash: "abc" }, []).some((c) => c.name === "pq_credential_statement"),
    false,
  );
});
