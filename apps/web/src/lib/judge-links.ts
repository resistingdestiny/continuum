/**
 * Picks the newest successful recovery exercise whose attestation passed,
 * so /judges can link a replay and a browser check without inventing ids.
 */
import type { Job, RecoveryAttestation } from "@continuum/shared";

export interface PassingRun {
  jobId: string;
  attestationId: string;
}

export function latestPassingRun(jobs: Job[], attestations: RecoveryAttestation[]): PassingRun | undefined {
  const passed = new Set(attestations.filter((a) => a.testResult === "passed").map((a) => a.attestationId));
  for (const job of jobs) {
    if (job.kind !== "recovery_exercise") continue;
    if (job.status !== "succeeded") continue;
    const id = job.result?.attestationId;
    if (id && passed.has(id)) return { jobId: job.jobId, attestationId: id };
  }
  return undefined;
}

/** Newest passed attestation, or nothing. A failed or partial result is not a fallback. */
export function passedAttestation(attestations: RecoveryAttestation[]): RecoveryAttestation | undefined {
  return attestations.find((a) => a.testResult === "passed");
}

/**
 * Home-page recovery time. Only a passed attestation with a recorded duration.
 * No invented minute, and no failed attestation in this slot.
 */
export function recoveryTimeClaim(attestations: RecoveryAttestation[]): { text: string; attestationId: string } | undefined {
  const passed = passedAttestation(attestations);
  if (!passed || typeof passed.recoveryDurationMs !== "number" || !Number.isFinite(passed.recoveryDurationMs)) return undefined;
  return {
    text: `from leak report to signed attestation in ${formatDuration(passed.recoveryDurationMs)}`,
    attestationId: passed.attestationId,
  };
}

/** Human duration from an attestation's recoveryDurationMs. No invented numbers. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "not recorded";
  const seconds = Math.round(ms / 1000);
  if (seconds < 90) return `${seconds} seconds`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}
