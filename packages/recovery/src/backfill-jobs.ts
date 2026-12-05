/**
 * Compare stored recovery-job statuses with the attestation each job names.
 * A job recorded as succeeded whose attestation did not pass is a disagreement.
 * Dry run lists them. Apply sets those jobs to failed and records a note.
 */
import { store, type Job, type RecoveryAttestation } from "@continuum/shared";

export const STATUS_NOTE = "status follows its attestation";

export interface StatusDisagreement {
  jobId: string;
  status: Job["status"];
  attestationId: string;
  testResult: string;
}

export function findStatusDisagreements(
  jobs: Job[],
  attestationOf: (id: string) => Pick<RecoveryAttestation, "testResult"> | undefined,
): StatusDisagreement[] {
  const out: StatusDisagreement[] = [];
  for (const job of jobs) {
    if (job.kind !== "recovery_exercise") continue;
    const attestationId = job.result?.attestationId;
    if (!attestationId) continue;
    const att = attestationOf(attestationId);
    if (!att) continue;
    const agrees =
      (job.status === "succeeded" && att.testResult === "passed") ||
      (job.status === "failed" && att.testResult !== "passed");
    if (!agrees) {
      out.push({ jobId: job.jobId, status: job.status, attestationId, testResult: att.testResult });
    }
  }
  return out;
}

export function planBackfill(dbPath?: string): StatusDisagreement[] {
  if (dbPath) process.env.CONTINUUM_DB = dbPath;
  const jobs = store.list<Job>("job", { limit: 10_000 });
  return findStatusDisagreements(jobs, (id) => store.get<RecoveryAttestation>("attestation", id));
}

/** Set disagreed jobs to failed and note that the status follows the attestation. */
export function applyBackfill(rows: StatusDisagreement[]): number {
  for (const row of rows) {
    store.update<Job & { note?: string }>("job", row.jobId, (job) => ({
      ...job,
      status: "failed",
      note: STATUS_NOTE,
      updatedAt: new Date().toISOString(),
    }));
  }
  return rows.length;
}
