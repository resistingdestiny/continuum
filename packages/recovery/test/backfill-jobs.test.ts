/**
 * Job-status backfill against a temp sqlite copy, not a live database.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const dir = mkdtempSync(join(tmpdir(), "continuum-backfill-"));
const dbPath = join(dir, "copy.db");
process.env.CONTINUUM_DB = dbPath;

const { store } = await import("@continuum/shared");
const { planBackfill, applyBackfill, STATUS_NOTE } = await import("../src/backfill-jobs.ts");

function job(id: string, status: string, attestationId?: string) {
  return {
    jobId: id,
    kind: "recovery_exercise",
    agentId: "atlas",
    status,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
    timeline: [],
    result: attestationId ? { attestationId } : undefined,
  };
}

store.put("job", "job_ok", job("job_ok", "succeeded", "att_ok"), "atlas");
store.put("job", "job_bad", job("job_bad", "succeeded", "att_bad"), "atlas");
store.put("job", "job_failed", job("job_failed", "failed", "att_bad"), "atlas");
store.put("job", "job_assess", { ...job("job_assess", "succeeded"), kind: "security_assessment" }, "atlas");
store.put("attestation", "att_ok", { attestationId: "att_ok", testResult: "passed" }, "atlas");
store.put("attestation", "att_bad", { attestationId: "att_bad", testResult: "failed" }, "atlas");

test("dry run lists a succeeded job whose attestation failed, and changes nothing", () => {
  const rows = planBackfill(dbPath);
  assert.deepEqual(rows.map((r) => r.jobId), ["job_bad"]);
  assert.equal(rows[0]!.testResult, "failed");
  const stored = store.get<{ status: string; note?: string }>("job", "job_bad");
  assert.equal(stored?.status, "succeeded");
  assert.equal(stored?.note, undefined);
});

test("apply sets only the disagreed job to failed and records the note", () => {
  const rows = planBackfill(dbPath);
  assert.equal(applyBackfill(rows), 1);
  const bad = store.get<{ status: string; note?: string }>("job", "job_bad");
  assert.equal(bad?.status, "failed");
  assert.equal(bad?.note, STATUS_NOTE);
  assert.equal(store.get<{ status: string }>("job", "job_ok")?.status, "succeeded");
  assert.equal(store.get<{ status: string }>("job", "job_failed")?.status, "failed");
  assert.equal(planBackfill(dbPath).length, 0);

  // The note is in the sqlite document, not only in memory.
  const raw = new DatabaseSync(dbPath)
    .prepare("SELECT json FROM docs WHERE kind = ? AND id = ?")
    .get("job", "job_bad") as { json: string };
  assert.equal(JSON.parse(raw.json).note, STATUS_NOTE);
});
