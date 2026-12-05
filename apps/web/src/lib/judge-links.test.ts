import assert from "node:assert/strict";
import test from "node:test";
import type { Job, RecoveryAttestation } from "@continuum/shared";
import { formatDuration, latestPassingRun } from "./judge-links.ts";

function job(partial: Partial<Job> & Pick<Job, "jobId" | "kind" | "status">): Job {
  return {
    agentId: "atlas",
    createdAt: "2026-12-05T10:00:00.000Z",
    updatedAt: "2026-12-05T10:01:00.000Z",
    timeline: [],
    ...partial,
  };
}

function att(id: string, testResult: RecoveryAttestation["testResult"]): RecoveryAttestation {
  return { attestationId: id, testResult } as RecoveryAttestation;
}

test("picks the newest succeeded recovery whose attestation passed", () => {
  const jobs = [
    job({
      jobId: "job_new_fail",
      kind: "recovery_exercise",
      status: "succeeded",
      result: { attestationId: "att_fail" },
    }),
    job({
      jobId: "job_assess",
      kind: "security_assessment",
      status: "succeeded",
      result: { attestationId: "att_pass" },
    }),
    job({
      jobId: "job_pass",
      kind: "recovery_exercise",
      status: "succeeded",
      result: { attestationId: "att_pass" },
    }),
    job({
      jobId: "job_older",
      kind: "recovery_exercise",
      status: "succeeded",
      result: { attestationId: "att_older" },
    }),
  ];
  const found = latestPassingRun(jobs, [att("att_pass", "passed"), att("att_fail", "failed"), att("att_older", "passed")]);
  assert.deepEqual(found, { jobId: "job_pass", attestationId: "att_pass" });
});

test("ignores running and failed jobs, and a missing attestation", () => {
  const jobs = [
    job({ jobId: "job_run", kind: "recovery_exercise", status: "running", result: { attestationId: "att_pass" } }),
    job({ jobId: "job_fail", kind: "recovery_exercise", status: "failed", result: { attestationId: "att_pass" } }),
    job({ jobId: "job_none", kind: "recovery_exercise", status: "succeeded" }),
  ];
  assert.equal(latestPassingRun(jobs, [att("att_pass", "passed")]), undefined);
});

test("formats a recovery duration without inventing a minute", () => {
  assert.equal(formatDuration(86_000), "86 seconds");
  assert.equal(formatDuration(96_000), "1 min 36 s");
  assert.equal(formatDuration(42_000), "42 seconds");
  assert.equal(formatDuration(120_000), "2 min");
});
