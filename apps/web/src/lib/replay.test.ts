import assert from "node:assert/strict";
import test from "node:test";
import type { Job, TimelineEvent } from "@continuum/shared";
import { captionFor, captionForStatus, STEP_CAPTIONS } from "./captions.ts";
import { collapseTimeline } from "./timeline.ts";
import {
  delayUntilNext,
  isBudgetUsedUp,
  jobForAttestation,
  relativeOffsets,
  replayTimelineStatus,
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

test("attestation lookup finds the job that recorded that id", () => {
  const jobs = [
    job({ jobId: "new-fail", status: "failed" }),
    job({ jobId: "pass", status: "succeeded", result: { attestationId: "att_1" } }),
    job({ jobId: "older", status: "succeeded", result: { attestationId: "att_0" } }),
  ];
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

test("a finished replay passes the job status so the last row stops spinning", () => {
  assert.equal(replayTimelineStatus(false, "succeeded"), "running");
  assert.equal(replayTimelineStatus(true, "succeeded"), "succeeded");
  assert.equal(replayTimelineStatus(true, "failed"), "failed");
});

test("a completed row uses the step sentence, a skipped or failed row uses its own title", () => {
  const done = "The new key makes a normal 0.1 HBAR payment to an approved recipient, and it goes through.";
  assert.equal(captionForStatus("exercise.permitted_payment", "success", "Permitted payment succeeded under the new key"), done);
  assert.equal(captionForStatus("assess.after", "info", "Posture after recovery: score 100/100 (protected)"), STEP_CAPTIONS["assess.after"]);

  const skipped = "Treasury cycle skipped: vault has no router allowlist (not a DeFi vault)";
  assert.equal(captionForStatus("defi.treasury", "warning", skipped), `skipped: ${skipped}`);
  assert.equal(
    captionForStatus("defi.treasury", "info", "Treasury cycle skipped (CONTINUUM_DEFI_AFTER_RECOVERY off)"),
    "skipped: Treasury cycle skipped (CONTINUUM_DEFI_AFTER_RECOVERY off)",
  );
  assert.equal(
    captionForStatus("pq.statement", "warning", "PQ credential statement skipped: keystore missing"),
    "skipped: PQ credential statement skipped: keystore missing",
  );

  const failed = "Permitted payment failed; exercise fails";
  assert.equal(captionForStatus("exercise.permitted_payment", "error", failed), `failed: ${failed}`);
  assert.equal(captionForStatus("exercise.permitted_payment", "running", "New executor performs a permitted payment (0.1 HBAR)"), undefined);
  assert.equal(captionForStatus("exercise.stop", "warning", "Decision was to restrict execution."), "skipped: Decision was to restrict execution.");
});

test("a warning that is part of the exercise keeps its sentence", () => {
  assert.equal(
    captionForStatus("exercise.attack", "warning", "Leaked key attempted a non-permitted withdrawal; the vault rejected it"),
    STEP_CAPTIONS["exercise.attack"],
  );
  assert.equal(
    captionForStatus("monitor.incident", "warning", "Incident inc_1: credential compromise reported"),
    STEP_CAPTIONS["monitor.incident"],
  );
  assert.notEqual(captionForStatus("exercise.attack", "warning", "Leaked key attempted a non-permitted withdrawal"), undefined);
  assert.equal(
    String(captionForStatus("exercise.attack", "warning", "Leaked key attempted a non-permitted withdrawal")).startsWith("skipped:"),
    false,
  );
});

test("a step stopped mid-run does not get the success sentence, and errors keep the first line", () => {
  const running = ev("2026-12-05T12:00:01.000Z", "ens.update");
  running.status = "running";
  running.title = "Updating ENS records on atlas.continuum-security.eth";
  const failed = collapseTimeline([running], "failed");
  assert.equal(failed[0]?.stopped, true);
  assert.equal(failed[0]?.latest.status, "info");
  assert.equal(
    captionForStatus(failed[0].step, failed[0].latest.status, failed[0].latest.title, { stopped: failed[0].stopped }),
    "stopped: Updating ENS records on atlas.continuum-security.eth",
  );
  assert.notEqual(
    captionForStatus(failed[0].step, failed[0].latest.status, failed[0].latest.title, { stopped: failed[0].stopped }),
    STEP_CAPTIONS["ens.update"],
  );

  const succeeded = collapseTimeline([{ ...running }], "succeeded");
  assert.equal(succeeded[0]?.stopped, false);
  assert.equal(succeeded[0]?.latest.status, "success");
  assert.equal(
    captionForStatus(succeeded[0].step, succeeded[0].latest.status, succeeded[0].latest.title, { stopped: succeeded[0].stopped }),
    STEP_CAPTIONS["ens.update"],
  );

  const dumped = "Permitted payment failed\nRequest Arguments\nchain: 296";
  assert.equal(captionForStatus("exercise.permitted_payment", "error", dumped), "failed: Permitted payment failed");
});
