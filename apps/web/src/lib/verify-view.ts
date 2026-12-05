/**
 * How the attestation page shows a paid verifier response.
 * A legacy outcome is the verifier's own prefix. A skipped check is not a failure.
 * The page never adds a check the verifier did not return.
 */
import { LEGACY_OUTCOME_PREFIX } from "@continuum/recovery/boundaries";

export type VerifyCheckStatus = "pass" | "fail" | "skip";

export interface VerifyCheck {
  name: string;
  passed: boolean;
  detail: string;
  status?: VerifyCheckStatus;
}

export interface VerifyView {
  valid: boolean;
  outcome?: string;
  checks: VerifyCheck[];
}

export function checkStatus(check: VerifyCheck): VerifyCheckStatus {
  if (check.status === "skip" || check.status === "pass" || check.status === "fail") return check.status;
  return check.passed ? "pass" : "fail";
}

/**
 * The verifier's outcome, only when it starts with the legacy prefix.
 * Any other text stays a normal valid or invalid result.
 */
export function legacyOutcome(view: { valid?: boolean; outcome?: string }): string | undefined {
  const outcome = view.outcome?.trim();
  if (!outcome || !outcome.startsWith(LEGACY_OUTCOME_PREFIX)) return undefined;
  return outcome;
}

/**
 * A document with no statement, and a recorded statement check, is the legacy
 * statement case. The note is shown beside the verifier's rows, not inside them.
 */
export function legacyPqNote(pqStatement: unknown, checks: { name: string }[]): string | undefined {
  if (pqStatement != null) return undefined;
  if (!checks.some((c) => c.name === "pq_credential_statement")) return undefined;
  return "legacy, not counted";
}
