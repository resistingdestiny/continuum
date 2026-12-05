import test from "node:test";
import assert from "node:assert/strict";

process.env.CONTINUUM_DB = `/tmp/continuum-api-jobs-${process.pid}.db`;
process.env.CONTINUUM_API_NO_LISTEN = "1";

import { store, nowIso, type Job } from "@continuum/shared";
import { acquireExerciseLock } from "@continuum/security-agent";
import { JOB_DEADLINE_MS, failInterruptedJobs, failOpenJob, onJobDeadline } from "../src/jobs.ts";

function job(id: string, status: Job["status"], agentId = "atlas"): Job {
  const j: Job = {
    jobId: id,
    kind: "recovery_exercise",
    agentId,
    status,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    timeline: [],
  };
  store.put("job", id, j, agentId);
  return j;
}

test("deadline is ten minutes", () => {
  assert.equal(JOB_DEADLINE_MS, 10 * 60 * 1000);
});

test("a job past the deadline is failed and its lock released", async () => {
  job("job_open", "running", "atlas");
  acquireExerciseLock("atlas");
  const failed = await onJobDeadline("job_open", "atlas");
  assert.equal(failed, true);
  assert.match(store.get<Job>("job", "job_open")?.error ?? "", /deadline/);
  acquireExerciseLock("atlas");
});

test("a finished job is not overwritten by the deadline", async () => {
  job("job_done", "succeeded", "atlas");
  assert.equal(failOpenJob("job_done", "job exceeded the 10 minute deadline"), false);
  assert.equal(store.get<Job>("job", "job_done")?.status, "succeeded");
});

test("boot marks interrupted jobs failed and releases their locks", async () => {
  job("job_queued", "queued", "bravo");
  job("job_running", "running", "bravo");
  job("job_ok", "succeeded", "bravo");
  acquireExerciseLock("bravo");
  const n = await failInterruptedJobs();
  assert.equal(n, 2);
  assert.equal(store.get<Job>("job", "job_queued")?.status, "failed");
  assert.match(store.get<Job>("job", "job_queued")?.error ?? "", /restart/);
  assert.equal(store.get<Job>("job", "job_running")?.status, "failed");
  assert.equal(store.get<Job>("job", "job_ok")?.status, "succeeded");
  acquireExerciseLock("bravo");
});
