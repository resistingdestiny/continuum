import assert from "node:assert/strict";
import test from "node:test";
import type { Job, TimelineEvent } from "@continuum/shared";
import { captionFor, STEP_CAPTIONS } from "./captions.ts";
import {
  delayUntilNext,
  isBudgetUsedUp,
  jobForAttestation,
  latestPassingRun,
  relativeOffsets,
  visibleCount,
} from "./replay.ts";

function ev(at: string, step: string): TimelineEvent {
  return { at, step, title: step, status: "success" };
}

function job(partial: Partial<Job> & Pick<Job, "jobId" | "status">): Job {
  return {
    kind: "recovery_exercise",
    agentId: "atlas",
    createdAt: "2026-12-05T10:00:00.000Z",
    updatedAt: "2026-12-05T10:01:00.000Z",
    timeline: [],
    ...partial,
  };
}

test("relative offsets keep original deltas and never go negative", () => {
  const events = [
    ev("2026-12-05T12:00:00.000Z", "assess.start"),
    ev("2026-12-05T12:00:02.500Z", "assess.done"),
    ev("2026-12-05T12:00:02.000Z", "exercise.leak"),
  ];
  assert.deepEqual(relativeOffsets(events), [0, 2500, 2000]);
});

test("visible count follows elapsed replay time, and show all reveals everything", () => {
  const events = [
    ev("2026-12-05T12:00:00.000Z", "a"),
    ev("2026-12-05T12:00:01.000Z", "b"),
    ev("2026-12-05T12:00:04.000Z", "c"),
  ];
  assert.equal(visibleCount(events, 0, false), 1);
  assert.equal(visibleCount(events, 999, false), 1);
  assert.equal(visibleCount(events, 1000, false), 2);
  assert.equal(visibleCount(events, 4000, false), 3);
  assert.equal(visibleCount(events, 0, true), 3);
  assert.equal(visibleCount([], 1000, false), 0);
});

test("delay until the next event scales with speed", () => {
  const events = [
    ev("2026-12-05T12:00:00.000Z", "a"),
    ev("2026-12-05T12:00:02.000Z", "b"),
  ];
  assert.equal(delayUntilNext(events, 1, 1), 2000);
  assert.equal(delayUntilNext(events, 1, 4), 500);
  assert.equal(delayUntilNext(events, 2, 1), 0);
});

test("budget detection only matches a used-up daily cap, not a cooldown", () => {
  assert.equal(isBudgetUsedUp(429, "Today's live exercise budget is used up. Past runs and their evidence are below."), true);
  assert.equal(isBudgetUsedUp(429, "No public runs left today."), true);
  assert.equal(isBudgetUsedUp(429, "Cooling down, try again in 42s"), false);
  assert.equal(isBudgetUsedUp(502, "budget"), false);
});

test("latest passing run prefers a succeeded exercise with an attestation", () => {
  const jobs = [
    job({ jobId: "new-fail", status: "failed" }),
    job({ jobId: "pass", status: "succeeded", result: { attestationId: "att_1" } }),
    job({ jobId: "older", status: "succeeded", result: { attestationId: "att_0" } }),
  ];
  assert.equal(latestPassingRun(jobs)?.jobId, "pass");
  assert.equal(latestPassingRun([job({ jobId: "only-fail", status: "failed" })]), undefined);
  assert.equal(jobForAttestation(jobs, "att_0")?.jobId, "older");
  assert.equal(jobForAttestation(jobs, "att_missing"), undefined);
});

test("every caption is one sentence and steps without one stay blank", () => {
  for (const [step, text] of Object.entries(STEP_CAPTIONS)) {
    assert.equal(text.includes("—") || text.includes("–"), false, step);
    assert.equal(captionFor(step), text);
  }
  assert.equal(captionFor("exercise.stop"), undefined);
  assert.equal(captionFor("job.failed"), undefined);
});
