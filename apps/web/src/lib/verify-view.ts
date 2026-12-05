/**
 * How the attestation page shows a paid verifier response.
 * The response type is AttestationVerification from shared. A legacy outcome
 * is the verifier's own prefix. The page never adds a check the verifier did not return.
 */
import { LEGACY_OUTCOME_PREFIX } from "@continuum/recovery/boundaries";
import type { AttestationVerification } from "@continuum/shared";

/**
 * The verifier's outcome, only when it starts with the legacy prefix.
 * Any other text stays a normal valid or invalid result.
 */
export function legacyOutcome(view: Partial<Pick<AttestationVerification, "valid" | "outcome">>): string | undefined {
  const outcome = view.outcome?.trim();
  if (!outcome || !outcome.startsWith(LEGACY_OUTCOME_PREFIX)) return undefined;
  return outcome;
}
