/**
 * Monitor: turns raw signals into SecurityIncidents. Deterministic rules only;
 * classification nuance is the LLM's job in decide.ts, not here.
 *
 * A leak report is rotation-eligible (critical credential compromise) only when
 * it comes from the exercise harness for an exercise-eligible agent, or when a
 * corroborating on-chain signal is attached. Anything else is recorded as a
 * medium operator report so a lone unauthenticated report cannot force a rotation.
 */
import {
  newId,
  nowIso,
  type EvmAddress,
  type EvidenceItem,
  type SecurityIncident,
  type Severity,
  type TxRef,
} from "@continuum/shared";
import { getAgent } from "./registry.ts";
import { readVaultState } from "./deps.ts";

/** Reporter strings the exercise harness itself uses. */
const TRUSTED_EXERCISE_REPORTERS = new Set(["exercise-harness", "continuum-exercise-harness"]);

export type RawSignal =
  | {
      kind: "failed_executor_tx";
      agentId: string;
      executor: EvmAddress;
      recipient?: EvmAddress;
      /** Caller claim. Re-checked against a fresh vault read before it can lower severity. */
      recipientAllowlisted?: boolean;
      txRef: TxRef;
      observedAt?: string;
    }
  | {
      kind: "leak_report";
      agentId: string;
      leakedCredential: EvmAddress;
      reporter: string;
      detail?: string;
      observedAt?: string;
      /** On-chain signal that corroborates the leak (failed or unexpected tx). */
      corroboratingTx?: TxRef;
    };

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * True only when a fresh vault read shows the recipient on the allowlist.
 * A missing vault, a read error, or a caller claim with no recipient stays false:
 * the reporter cannot downgrade severity by assertion.
 */
export async function recipientIsAllowlisted(agentId: string, recipient?: EvmAddress): Promise<boolean> {
  if (!recipient) return false;
  const agent = getAgent(agentId);
  if (!agent) return false;
  try {
    const vault = await readVaultState(agent.treasuryAddress);
    return vault.allowlistedRecipients.some((a) => eq(a, recipient));
  } catch {
    return false;
  }
}

export async function signalToIncident(signal: RawSignal, opts: { exercise?: boolean } = {}): Promise<SecurityIncident> {
  if (signal.kind === "failed_executor_tx") {
    const toAllowlisted = await recipientIsAllowlisted(signal.agentId, signal.recipient);
    const severity: Severity = toAllowlisted ? "medium" : "high";
    const evidence: EvidenceItem = {
      kind: "failed_transaction",
      source: "hedera-mirror-node",
      observedAt: signal.observedAt ?? nowIso(),
      summary: toAllowlisted
        ? `Executor ${signal.executor} made a failed vault call to allowlisted recipient ${signal.recipient}. Confirmed against a fresh vault allowlist read.`
        : `Executor ${signal.executor} attempted a payment to non-allowlisted recipient ${signal.recipient ?? "unknown"} and the vault rejected it. Allowlist re-checked from a fresh vault read.`,
      txRef: signal.txRef,
    };
    return {
      incidentId: newId("inc"),
      agentId: signal.agentId,
      incidentType: "unauthorized_transaction_attempt",
      observedAt: evidence.observedAt,
      evidence: [evidence],
      severity,
      affectedCredentials: [signal.executor],
      status: "detected",
      exercise: opts.exercise ?? false,
    };
  }

  // Rotation-eligible only for the exercise harness on an exercise-eligible agent,
  // or when an on-chain transaction corroborates the report.
  const exerciseEligible = getAgent(signal.agentId)?.exerciseEligible === true;
  const trustedHarness = TRUSTED_EXERCISE_REPORTERS.has(signal.reporter) && exerciseEligible;
  const corroborated = !!signal.corroboratingTx && signal.corroboratingTx.status !== "unknown";
  const rotationEligible = trustedHarness || corroborated;

  const evidence: EvidenceItem[] = [
    {
      kind: "leak_report",
      source: signal.reporter,
      observedAt: signal.observedAt ?? nowIso(),
      summary: signal.detail ?? `Credential ${signal.leakedCredential} was reported leaked by ${signal.reporter}.`,
    },
  ];
  if (signal.corroboratingTx) {
    evidence.push({
      kind: signal.corroboratingTx.status === "reverted" ? "failed_transaction" : "unexpected_transaction",
      source: "on-chain",
      observedAt: signal.observedAt ?? nowIso(),
      summary: `On-chain signal ${signal.corroboratingTx.id} corroborates the leak report.`,
      txRef: signal.corroboratingTx,
    });
  }

  return {
    incidentId: newId("inc"),
    agentId: signal.agentId,
    incidentType: "credential_compromise",
    observedAt: evidence[0]!.observedAt,
    evidence,
    severity: rotationEligible ? "critical" : "medium",
    affectedCredentials: [signal.leakedCredential],
    status: "detected",
    exercise: opts.exercise ?? trustedHarness,
  };
}

/** Merge extra evidence into an existing incident (immutable update). */
export function withEvidence(incident: SecurityIncident, items: EvidenceItem[]): SecurityIncident {
  return { ...incident, evidence: [...incident.evidence, ...items] };
}
