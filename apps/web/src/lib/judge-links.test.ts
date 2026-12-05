import assert from "node:assert/strict";
import test from "node:test";
import type { Job, RecoveryAttestation } from "@continuum/shared";
import { formatDuration, latestPassingRun, recoveryTimeClaim, checkHref, agentEnsName } from "./judge-links.ts";

function job(partial: Partial<Job> & Pick<Job, "jobId" | "kind" | "status">): Job {
  return {
    agentId: "atlas",
    createdAt: "2026-12-05T10:00:00.000Z",
    updatedAt: "2026-12-05T10:01:00.000Z",
    timeline: [],
    ...partial,
  };
}

function att(
  id: string,
  testResult: RecoveryAttestation["testResult"],
  recoveryDurationMs?: number,
): RecoveryAttestation {
  return { attestationId: id, testResult, recoveryDurationMs } as RecoveryAttestation;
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

test("recovery time uses only a passed attestation duration", () => {
  const failed = att("att_fail", "failed", 40_000);
  assert.equal(recoveryTimeClaim([failed]), undefined);
  assert.equal(recoveryTimeClaim([att("att_none", "passed")]), undefined);
  assert.deepEqual(recoveryTimeClaim([failed, att("att_pass", "passed", 58_900)]), {
    text: "from leak report to signed attestation in 59 seconds",
    attestationId: "att_pass",
  });
});

test("formats a recovery duration without inventing a minute", () => {
  assert.equal(formatDuration(86_000), "86 seconds");
  assert.equal(formatDuration(96_000), "1 min 36 s");
  assert.equal(formatDuration(42_000), "42 seconds");
  assert.equal(formatDuration(120_000), "2 min");
});

test("a check link carries the agent's registered name, encoded", () => {
  assert.equal(checkHref("att_1"), "/check?id=att_1");
  assert.equal(checkHref("att_1", "atlas.continuum-security.eth"), "/check?id=att_1&name=atlas.continuum-security.eth");
  assert.equal(checkHref("att_1&x=1", "a b"), "/check?id=att_1%26x%3D1&name=a+b");
  const agents = [{ agentId: "atlas", ensName: "atlas.continuum-security.eth" }];
  assert.equal(agentEnsName(agents, "atlas"), "atlas.continuum-security.eth");
  assert.equal(agentEnsName(agents, "other"), undefined);
  assert.equal(agentEnsName(undefined, "atlas"), undefined);
});
