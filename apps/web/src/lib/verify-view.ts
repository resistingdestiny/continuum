/**
 * How the attestation page shows a paid verifier response.
 * A legacy outcome is neither valid nor invalid. A skipped check is not a failure.
 */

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

/** Documents issued before a statement was stored. Their statement route 404s. */
export const LEGACY_PQ_ATTESTATIONS = [
  "att_a5af7906c2424f61",
  "att_3699cbc5511c4c6c",
  "att_d3d91abe83224e22",
  "att_2628dfd5068f4fb8",
] as const;

export function isLegacyPqAttestation(id: string): boolean {
  return (LEGACY_PQ_ATTESTATIONS as readonly string[]).includes(id);
}

export function checkStatus(check: VerifyCheck): VerifyCheckStatus {
  if (check.status === "skip" || check.status === "pass" || check.status === "fail") return check.status;
  return check.passed ? "pass" : "fail";
}

/** Present only when the verifier named a legacy outcome. Never invented. */
export function legacyOutcome(view: { valid?: boolean; outcome?: string }): string | undefined {
  const outcome = view.outcome?.trim();
  if (!outcome) return undefined;
  return outcome;
}

/**
 * Older documents have no stored statement. The page shows that check as legacy
 * and does not count it, whether or not the verifier returned the row.
 */
export function withLegacyPqCheck(attestationId: string, pqStatement: unknown, checks: VerifyCheck[]): VerifyCheck[] {
  if (pqStatement != null) return checks;
  if (!isLegacyPqAttestation(attestationId)) return checks;
  if (checks.some((c) => c.name === "pq_credential_statement")) {
    return checks.map((c) =>
      c.name === "pq_credential_statement"
        ? { ...c, passed: false, status: "skip", detail: "legacy, not counted" }
        : c,
    );
  }
  return [...checks, { name: "pq_credential_statement", passed: false, status: "skip", detail: "legacy, not counted" }];
}
