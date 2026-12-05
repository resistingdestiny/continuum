/**
 * List recovery jobs whose stored status disagrees with the attestation they name.
 * Dry run unless --apply is passed. --apply sets only those jobs to failed and adds
 * a note that the status follows the attestation.
 *
 *   CONTINUUM_DB=data/continuum.db pnpm exec tsx packages/recovery/scripts/backfill-job-status.ts
 *   CONTINUUM_DB=data/continuum.db pnpm exec tsx packages/recovery/scripts/backfill-job-status.ts --apply
 */
import { planBackfill, applyBackfill } from "../src/backfill-jobs.ts";

const apply = process.argv.includes("--apply");
const db = process.env.CONTINUUM_DB;
const rows = planBackfill(db);

if (rows.length === 0) {
  console.log("no recovery job disagrees with its attestation");
  process.exit(0);
}

for (const row of rows) {
  console.log(`${row.jobId} status=${row.status} attestation=${row.attestationId} testResult=${row.testResult}`);
}
console.log(`${rows.length} job(s) disagree`);

if (!apply) {
  console.log("dry run (pass --apply to update)");
  process.exit(0);
}

const n = applyBackfill(rows);
console.log(`updated ${n} job(s) to failed`);
