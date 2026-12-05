import assert from "node:assert/strict";
import test from "node:test";
import type { Job, TimelineEvent } from "@continuum/shared";
import { captionFor, captionForStatus, firstLine, STEP_CAPTIONS } from "./captions.ts";
import { checkRowKind, collapseTimeline } from "./timeline.ts";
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
  assert.equal(
    captionForStatus("pq.statement", "warning", "PQ credential statement skipped: keystore missing\nRequest Arguments"),
    "skipped: PQ credential statement skipped: keystore missing",
  );
  assert.equal(captionForStatus("exercise.stop", "warning", "Decision was to restrict execution."), "warning: Decision was to restrict execution.");
});

test("only the refused withdrawal and the incident keep the success sentence on a warning", () => {
  assert.equal(
    captionForStatus("exercise.attack", "warning", "Leaked key attempted a non-permitted withdrawal; the vault rejected it"),
    STEP_CAPTIONS["exercise.attack"],
  );
  assert.equal(
    captionForStatus("monitor.incident", "warning", "Incident inc_1: credential compromise reported"),
    STEP_CAPTIONS["monitor.incident"],
  );
  assert.equal(
    captionForStatus("attest", "warning", "Post-recovery configuration not read: vault unread\nRequest Arguments"),
    "warning: Post-recovery configuration not read: vault unread",
  );
  assert.equal(
    captionForStatus("decide.done", "warning", "Decision: rotate_credentials (policy rejected)"),
    "warning: Decision: rotate_credentials (policy rejected)",
  );
  assert.equal(
    captionForStatus("defi.guard", "warning", "Guard rejected the proposal: amount.bounds"),
    "warning: Guard rejected the proposal: amount.bounds",
  );
  assert.notEqual(captionForStatus("attest", "warning", "Post-recovery configuration not read"), STEP_CAPTIONS["attest"]);
});

function at(step: string, status: TimelineEvent["status"], title: string, second: number): TimelineEvent {
  return { at: `2026-12-05T12:00:${String(second).padStart(2, "0")}.000Z`, step, title, status };
}

test("a failed job stops only the step nothing continued after", () => {
  // assess.start and exercise.leak only ever emit running, then later steps continue.
  // ens.update is the one the job cut off. The error after it does not count as continuing.
  const timeline = [
    at("assess.start", "running", "Assessing atlas.continuum-security.eth", 1),
    at("assess.done", "success", "Assessment complete: score 90/100", 2),
    at("exercise.leak", "running", "Harness marks executor 0xabc as leaked", 3),
    at("exercise.attack", "warning", "Leaked key attempted a non-permitted withdrawal; the vault rejected it", 4),
    at("ens.update", "running", "Updating ENS records on atlas.continuum-security.eth", 5),
    at("exercise.error", "error", "Recovery exercise failed: ens update threw", 6),
  ];
  const rows = collapseTimeline(timeline, "failed");
  const byStep = Object.fromEntries(rows.map((row) => [row.step, row]));

  assert.equal(byStep["assess.start"]?.stopped, false);
  assert.equal(byStep["assess.start"]?.latest.status, "success");
  assert.equal(
    captionForStatus("assess.start", byStep["assess.start"].latest.status, byStep["assess.start"].latest.title, {
      stopped: byStep["assess.start"].stopped,
    }),
    STEP_CAPTIONS["assess.start"],
  );
  assert.equal(byStep["exercise.leak"]?.stopped, false);
  assert.equal(byStep["exercise.leak"]?.latest.status, "success");
  assert.equal(
    captionForStatus("exercise.leak", byStep["exercise.leak"].latest.status, byStep["exercise.leak"].latest.title, {
      stopped: byStep["exercise.leak"].stopped,
    }),
    STEP_CAPTIONS["exercise.leak"],
  );
  assert.equal(byStep["ens.update"]?.stopped, true);
  assert.equal(
    captionForStatus("ens.update", byStep["ens.update"].latest.status, byStep["ens.update"].latest.title, {
      stopped: byStep["ens.update"].stopped,
    }),
    "stopped: Updating ENS records on atlas.continuum-security.eth",
  );
  assert.equal(byStep["ens.update"]?.latest.status, "info");
  assert.notEqual(
    captionForStatus("ens.update", byStep["ens.update"].latest.status, byStep["ens.update"].latest.title, {
      stopped: true,
    }),
    STEP_CAPTIONS["ens.update"],
  );

  const closed = collapseTimeline([at("ens.update", "running", "Updating ENS records", 1)], "succeeded");
  assert.equal(closed[0]?.stopped, false);
  assert.equal(closed[0]?.latest.status, "success");
});

test("a step after the failure does not turn the cut-off row into a success", () => {
  const timeline = [
    at("exercise.permitted_payment", "running", "New executor performs a permitted payment (0.1 HBAR)", 1),
    at("exercise.error", "error", "Recovery exercise failed: payment reverted", 2),
    at("registry.sync", "warning", "Registry synced from the vault", 3),
    at("job.failed", "error", "Job failed: payment reverted", 4),
  ];
  const rows = collapseTimeline(timeline, "failed");
  const payment = rows.find((row) => row.step === "exercise.permitted_payment");
  assert.equal(payment?.stopped, true);
  assert.equal(payment?.latest.status, "info");
  assert.equal(
    captionForStatus("exercise.permitted_payment", payment!.latest.status, payment!.latest.title, { stopped: payment?.stopped }),
    "stopped: New executor performs a permitted payment (0.1 HBAR)",
  );
  assert.notEqual(
    captionForStatus("exercise.permitted_payment", payment!.latest.status, payment!.latest.title, { stopped: payment?.stopped }),
    STEP_CAPTIONS["exercise.permitted_payment"],
  );
});

test("in the order the exercise writes them, a sync before the error does not close the cut-off step", () => {
  for (const syncStatus of ["warning", "info", "success"] as const) {
    for (const cutOff of ["exercise.permitted_payment", "guardian.rotate"]) {
      const timeline = [
        at("exercise.leak", "success", "Harness marks the executor as leaked", 1),
        at(cutOff, "running", "step in progress", 2),
        at("registry.sync", syncStatus, "Registry synced from the vault", 3),
        at("exercise.error", "error", "Recovery exercise failed: reverted", 4),
        at("job.failed", "error", "Job failed: reverted", 5),
      ];
      const rows = collapseTimeline(timeline, "failed");
      const row = rows.find((r) => r.step === cutOff);
      assert.equal(row?.stopped, true, `${cutOff} with a ${syncStatus} sync`);
      assert.equal(row?.latest.status, "info");
    }
  }
});

test("a running step followed by real progress still settles as done in a failed job", () => {
  const timeline = [
    at("assess.account", "running", "Assessing atlas", 1),
    at("exercise.attack", "warning", "Leaked key's withdrawal reverted", 2),
    at("registry.sync", "info", "Registry synced from the vault", 3),
    at("exercise.error", "error", "Recovery exercise failed", 4),
    at("job.failed", "error", "Job failed", 5),
  ];
  const row = collapseTimeline(timeline, "failed").find((r) => r.step === "assess.account");
  assert.equal(row?.stopped, false);
  assert.equal(row?.latest.status, "success");
});

test("captions, titles and job errors keep only the first line", () => {
  const dumped = "Treasury cycle skipped: vault call failed\nRequest Arguments\nRequest ID: abc\nDocs: https://example.invalid";
  assert.equal(firstLine(dumped), "Treasury cycle skipped: vault call failed");
  assert.equal(captionForStatus("defi.treasury", "warning", dumped), "skipped: Treasury cycle skipped: vault call failed");
  assert.equal(captionForStatus("defi.treasury", "error", dumped), "failed: Treasury cycle skipped: vault call failed");
  assert.equal(captionForStatus("exercise.permitted_payment", "error", "Permitted payment failed\nRequest Arguments\nchain: 296"), "failed: Permitted payment failed");
  assert.equal(firstLine("Job failed: ens update threw\nRequest Arguments"), "Job failed: ens update threw");
});

test("a skipped check stays skipped on the timeline", () => {
  const event = at("verify", "success", "Verification passed", 1);
  event.data = {
    checks: [
      { name: "attack_reverted", passed: false, status: "skip", detail: "document issued before the refused-call field" },
      { name: "expiry", passed: true, detail: "ok" },
    ],
  };
  const [row] = collapseTimeline([event], "succeeded");
  assert.equal(checkRowKind(row.checks[0]), "skip");
  assert.equal(checkRowKind(row.checks[1]), "pass");
  assert.equal(checkRowKind({ name: "old", passed: false, detail: "no" }), "fail");
  assert.equal(checkRowKind({ name: "odd", passed: false, status: "pass", detail: "boolean wins" }), "fail");
});

test("a recorded pq statement check without a stored statement shows as legacy, never as a pass", async () => {
  const { recordedChecksForDisplay, PQ_LEGACY_DETAIL } = await import("./timeline.ts");
  const checks = [
    { name: "pq_credential_statement", passed: true, detail: "statement signed" },
    { name: "rotation_by_guardian", passed: true, detail: "ok" },
  ];
  const legacy = recordedChecksForDisplay(checks, null);
  assert.equal(checkRowKind(legacy[0]), "skip");
  assert.equal(legacy[0].detail, PQ_LEGACY_DETAIL);
  assert.equal(checkRowKind(legacy[1]), "pass");
  const current = recordedChecksForDisplay(checks, { statementHash: "0xabc" });
  assert.equal(checkRowKind(current[0]), "pass");
});
