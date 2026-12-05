import test from "node:test";
import assert from "node:assert/strict";

process.env.CONTINUUM_DB = `/tmp/continuum-api-jobs-${process.pid}.db`;
process.env.CONTINUUM_API_NO_LISTEN = "1";

import { store, nowIso, type Job } from "@continuum/shared";
import { acquireExerciseLock, exerciseLockHeld, releaseExerciseLock } from "@continuum/security-agent";
import { JOB_DEADLINE_MS, failInterruptedJobs, failOpenJob, finishJob, onJobDeadline } from "../src/jobs.ts";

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

test("a job past the deadline is failed but its lock stays with the running exercise", async () => {
  job("job_open", "running", "atlas");
  const token = acquireExerciseLock("atlas");
  const failed = await onJobDeadline("job_open", "atlas");
  assert.equal(failed, true);
  assert.match(store.get<Job>("job", "job_open")?.error ?? "", /on-chain steps may still complete/);
  // The exercise may still be signing: no new exercise until it releases its own lock.
  assert.equal(exerciseLockHeld("atlas"), true);
  assert.throws(() => acquireExerciseLock("atlas"), /already running/);
  assert.equal(releaseExerciseLock("atlas", token), true);
  assert.equal(exerciseLockHeld("atlas"), false);
});

test("a late-finishing run cannot release a newer run's lock", () => {
  const oldToken = acquireExerciseLock("charlie");
  assert.equal(releaseExerciseLock("charlie", oldToken), true);
  const newToken = acquireExerciseLock("charlie");
  // The old run's finally fires again (or late): it must not free the new lock.
  assert.equal(releaseExerciseLock("charlie", oldToken), false);
  assert.equal(exerciseLockHeld("charlie"), true);
  assert.equal(releaseExerciseLock("charlie", newToken), true);
});

test("a non-exercise job past its deadline leaves the exercise lock alone", () => {
  const token = acquireExerciseLock("delta");
  store.put("job", "job_assess", { jobId: "job_assess", kind: "security_assessment", agentId: "delta", status: "running", createdAt: nowIso(), updatedAt: nowIso(), timeline: [] } as Job, "delta");
  assert.equal(failOpenJob("job_assess", "job exceeded the 10 minute deadline"), true);
  assert.equal(exerciseLockHeld("delta"), true);
  releaseExerciseLock("delta", token);
});

test("a run that finishes after the deadline does not flip failed to succeeded", async () => {
  job("job_late", "running", "echo");
  await onJobDeadline("job_late", "echo");
  finishJob("job_late", { status: "succeeded", result: { attestationId: "att_late" } as Job["result"] });
  const j = store.get<Job>("job", "job_late");
  assert.equal(j?.status, "failed");
  assert.match(j?.error ?? "", /deadline/);
  assert.deepEqual(j?.result, { attestationId: "att_late" });
});

test("a running job's final state is written", () => {
  job("job_live", "running", "echo");
  finishJob("job_live", { status: "succeeded" });
  assert.equal(store.get<Job>("job", "job_live")?.status, "succeeded");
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
