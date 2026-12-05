/**
 * Replay timing for a stored job. Events keep their original `at` deltas.
 * Pure functions so the player can be tested without a clock or a network.
 */
import type { Job, TimelineEvent } from "@continuum/shared";

export type ReplaySpeed = 1 | 4;

export function eventTimes(events: TimelineEvent[]): number[] {
  return events.map((e) => new Date(e.at).getTime());
}

/** Milliseconds from the first event to each event. Missing or bad times become 0. */
export function relativeOffsets(events: TimelineEvent[]): number[] {
  const times = eventTimes(events);
  const origin = times.find((t) => Number.isFinite(t));
  if (origin === undefined) return events.map(() => 0);
  return times.map((t) => (Number.isFinite(t) ? Math.max(0, t - origin) : 0));
}

/**
 * How many events are visible after `elapsedMs` of replay time (1x).
 * An event shows when its offset from the first event is <= elapsed.
 * `showAll` reveals the whole timeline immediately.
 */
export function visibleCount(events: TimelineEvent[], elapsedMs: number, showAll: boolean): number {
  if (showAll) return events.length;
  if (events.length === 0) return 0;
  const offsets = relativeOffsets(events);
  const elapsed = Math.max(0, elapsedMs);
  let n = 0;
  for (const off of offsets) {
    if (off <= elapsed) n += 1;
    else break;
  }
  // The first event is the start of the replay, so it is always visible once play begins.
  return Math.max(1, n);
}

/** Wall-clock delay until the next event, scaled by speed. 0 when nothing is left. */
export function delayUntilNext(events: TimelineEvent[], visible: number, speed: ReplaySpeed): number {
  if (visible >= events.length) return 0;
  const offsets = relativeOffsets(events);
  const delta = offsets[visible] - offsets[visible - 1];
  const ms = Number.isFinite(delta) && delta > 0 ? delta : 0;
  return Math.round(ms / speed);
}

export function isBudgetUsedUp(status: number, message: string): boolean {
  if (status !== 429) return false;
  const m = message.toLowerCase();
  return m.includes("budget") || m.includes("used up") || m.includes("no public runs");
}

/**
 * Latest recovery exercise that finished and passed.
 * Prefers a passed attestation result, then a succeeded job with no recorded failure.
 * Jobs are newest first, matching GET /api/jobs.
 */
export function latestPassingRun(jobs: Job[]): Job | undefined {
  const exercises = jobs.filter((j) => j.kind === "recovery_exercise");
  const passed = exercises.find((j) => j.result?.attestationId && j.status === "succeeded");
  if (passed) return passed;
  return exercises.find((j) => j.status === "succeeded");
}

export function jobForAttestation(jobs: Job[], attestationId: string): Job | undefined {
  return jobs.find((j) => j.result?.attestationId === attestationId);
}
