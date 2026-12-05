/**
 * Monitor: turns raw signals into SecurityIncidents. Deterministic rules only;
 * classification nuance is the LLM's job in decide.ts, not here.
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

export type RawSignal =
  | {
      kind: "failed_executor_tx";
      agentId: string;
      executor: EvmAddress;
      recipient?: EvmAddress;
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
    };

export function signalToIncident(signal: RawSignal, opts: { exercise?: boolean } = {}): SecurityIncident {
  if (signal.kind === "failed_executor_tx") {
    const toAllowlisted = signal.recipientAllowlisted === true;
    const severity: Severity = toAllowlisted ? "medium" : "high";
    const evidence: EvidenceItem = {
      kind: "failed_transaction",
      source: "hedera-mirror-node",
      observedAt: signal.observedAt ?? nowIso(),
      summary: toAllowlisted
        ? `Executor ${signal.executor} made a failed vault call to allowlisted recipient ${signal.recipient ?? "unknown"}.`
        : `Executor ${signal.executor} attempted a payment to non-allowlisted recipient ${signal.recipient ?? "unknown"} and the vault rejected it.`,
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

  const evidence: EvidenceItem = {
    kind: "leak_report",
    source: signal.reporter,
    observedAt: signal.observedAt ?? nowIso(),
    summary: signal.detail ?? `Credential ${signal.leakedCredential} was reported leaked by ${signal.reporter}.`,
  };
  return {
    incidentId: newId("inc"),
    agentId: signal.agentId,
    incidentType: "credential_compromise",
    observedAt: evidence.observedAt,
    evidence: [evidence],
    severity: "critical",
    affectedCredentials: [signal.leakedCredential],
    status: "detected",
    exercise: opts.exercise ?? false,
  };
}

/** Merge extra evidence into an existing incident (immutable update). */
export function withEvidence(incident: SecurityIncident, items: EvidenceItem[]): SecurityIncident {
  return { ...incident, evidence: [...incident.evidence, ...items] };
}
