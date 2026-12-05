/**
 * Shared domain schemas. Every workstream consumes these; change them only via the
 * integration owner (see AGENTS.md). Financial amounts are integer base units encoded
 * as decimal strings (tinybars for HBAR, smallest unit for tokens). Never use floats.
 */
import { z } from "zod";

// ---------- primitives ----------
export const BaseUnits = z.string().regex(/^\d+$/, "integer base units as a decimal string");
export type BaseUnits = z.infer<typeof BaseUnits>;

export const EvmAddress = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "0x-prefixed 20-byte address");
export type EvmAddress = z.infer<typeof EvmAddress>;

/** Hedera entity id, e.g. 0.0.12345 */
export const HederaId = z.string().regex(/^\d+\.\d+\.\d+$/, "shard.realm.num");
export type HederaId = z.infer<typeof HederaId>;

export const IsoTime = z.string().datetime({ offset: true });

export const Network = z.enum(["hedera-testnet", "sepolia"]);
export type Network = z.infer<typeof Network>;

/**
 * Reference to a real on-chain transaction or message. `id` is the Hedera transaction id
 * (0.0.x@s.n) or an EVM tx hash. `url` is the explorer link. `status` must come from a
 * receipt / mirror node read, never assumed.
 */
export const TxRef = z.object({
  network: Network,
  id: z.string().min(3),
  evmHash: z.string().optional(),
  url: z.string().url(),
  status: z.enum(["success", "reverted", "pending", "unknown"]),
  description: z.string().optional(),
  consensusTimestamp: z.string().optional(),
});
export type TxRef = z.infer<typeof TxRef>;

// ---------- identity ----------
export const AgentIdentity = z.object({
  agentId: z.string().min(1),
  ensName: z.string().min(3),
  /** Vault contract (Hedera testnet EVM address) */
  treasuryAddress: EvmAddress,
  /** Currently authorised execution account (EVM address on Hedera testnet) */
  executionAccount: EvmAddress,
  /** Sepolia address that controls the ENS name (never the execution key) */
  identityController: EvmAddress,
  serviceEndpoint: z.string().url().optional(),
  network: Network,
  credentialVersion: z.number().int().nonnegative(),
});
export type AgentIdentity = z.infer<typeof AgentIdentity>;

/** What ENS resolution returned, live, plus where it came from. */
export const ResolvedIdentity = z.object({
  ensName: z.string(),
  resolvedAt: IsoTime,
  resolver: EvmAddress.optional(),
  owner: EvmAddress.optional(),
  records: z.record(z.string(), z.string()),
  identity: AgentIdentity.partial().extend({ ensName: z.string() }),
});
export type ResolvedIdentity = z.infer<typeof ResolvedIdentity>;

// ---------- incidents & decisions ----------
export const IncidentType = z.enum(["credential_compromise", "unauthorized_transaction_attempt"]);
export type IncidentType = z.infer<typeof IncidentType>;

export const Severity = z.enum(["low", "medium", "high", "critical"]);
export type Severity = z.infer<typeof Severity>;

export const IncidentStatus = z.enum([
  "detected",
  "assessing",
  "decided",
  "responding",
  "verifying",
  "resolved",
  "escalated",
  "failed",
]);
export type IncidentStatus = z.infer<typeof IncidentStatus>;

export const EvidenceItem = z.object({
  kind: z.enum([
    "leak_report",
    "failed_transaction",
    "unexpected_transaction",
    "vault_event",
    "posture_check",
    "external_intel",
    "operator_report",
  ]),
  source: z.string(),
  observedAt: IsoTime,
  summary: z.string(),
  txRef: TxRef.optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});
export type EvidenceItem = z.infer<typeof EvidenceItem>;

export const SecurityIncident = z.object({
  incidentId: z.string(),
  agentId: z.string(),
  incidentType: IncidentType,
  observedAt: IsoTime,
  evidence: z.array(EvidenceItem),
  severity: Severity,
  affectedCredentials: z.array(EvmAddress),
  status: IncidentStatus,
  /** true when created by a controlled exercise rather than observed in the wild */
  exercise: z.boolean().default(false),
});
export type SecurityIncident = z.infer<typeof SecurityIncident>;

export const RecommendedAction = z.enum([
  "monitor",
  "restrict_execution",
  "rotate_credentials",
  "require_approval",
]);
export type RecommendedAction = z.infer<typeof RecommendedAction>;

export const Permission = z.enum([
  "vault.revokeExecutor",
  "vault.rotateExecutor",
  "vault.freeze",
  "ens.setExecutionRecords",
  "hcs.publish",
]);
export type Permission = z.infer<typeof Permission>;

export const PolicyValidationResult = z.object({
  allowed: z.boolean(),
  checks: z.array(z.object({ name: z.string(), passed: z.boolean(), detail: z.string().optional() })),
  rejectedReason: z.string().optional(),
});
export type PolicyValidationResult = z.infer<typeof PolicyValidationResult>;

export const SecurityDecision = z.object({
  decisionId: z.string(),
  incidentId: z.string(),
  recommendedAction: RecommendedAction,
  rationale: z.string(),
  confidence: z.number().min(0).max(1),
  requiredPermissions: z.array(Permission),
  policyValidationResult: PolicyValidationResult,
  decisionTimestamp: IsoTime,
  /** model id that produced the proposal, or "deterministic-fallback" */
  model: z.string(),
  /** hash of the exact evidence bundle the model saw */
  inputHash: z.string(),
});
export type SecurityDecision = z.infer<typeof SecurityDecision>;

// ---------- vault ----------
export const VaultState = z.object({
  address: EvmAddress,
  network: z.literal("hedera-testnet"),
  balance: BaseUnits, // tinybars
  executor: EvmAddress, // zero address when revoked
  guardian: EvmAddress,
  recoveryAuthority: EvmAddress,
  credentialVersion: z.number().int().nonnegative(),
  frozen: z.boolean(),
  perTxLimit: BaseUnits,
  dailyLimit: BaseUnits,
  spentToday: BaseUnits,
  allowlistedRecipients: z.array(EvmAddress),
  readAt: IsoTime,
});
export type VaultState = z.infer<typeof VaultState>;

export const PostureFinding = z.object({
  id: z.string(),
  severity: Severity,
  title: z.string(),
  detail: z.string(),
  passed: z.boolean(),
});
export type PostureFinding = z.infer<typeof PostureFinding>;
export const SecurityPosture = z.object({
  agentId: z.string(),
  ensName: z.string(),
  assessedAt: IsoTime,
  score: z.number().int().min(0).max(100),
  status: z.enum(["protected", "at_risk", "compromised", "recovering", "unknown"]),
  findings: z.array(PostureFinding),
  vault: VaultState.optional(),
  identity: ResolvedIdentity.optional(),
  summary: z.string(),
});
export type SecurityPosture = z.infer<typeof SecurityPosture>;

// ---------- attestations ----------
export const RecoveryAttestation = z.object({
  attestationId: z.string(),
  agentId: z.string(),
  incidentId: z.string(),
  testScenario: z.string(),
  /** hash of the vault configuration and policy read before the exercise */
  configurationHash: z.string(),
  /** the vault this exercise ran on and verified (absent on attestations issued before it was added) */
  vault: EvmAddress.optional(),
  /** same hash, read from the vault after recovery */
  postRecoveryConfigurationHash: z.string().optional(),
  previousExecutionAccount: EvmAddress,
  replacementExecutionAccount: EvmAddress,
  revocationTransaction: TxRef,
  replacementTransaction: TxRef,
  /** the permitted action performed by the replacement account */
  verificationTransaction: TxRef,
  /** the attempt by the old account that the vault rejected */
  rejectedOldAuthorityTransaction: TxRef.optional(),
  /** the leaked key's attempt to pay a non-allowlisted address, refused before the rotation */
  attackTransaction: TxRef.optional(),
  ensUpdateTransaction: TxRef.optional(),
  treasuryBalanceBefore: BaseUnits,
  treasuryBalanceAfter: BaseUnits,
  recoveryDurationMs: z.number().int().nonnegative(),
  identityContinuityVerified: z.boolean(),
  testResult: z.enum(["passed", "failed", "partial"]),
  checks: z.array(z.object({ name: z.string(), passed: z.boolean(), detail: z.string() })),
  /**
   * Experimental post-quantum credential statement for the new executor. Its hashes are on HCS
   * and the statement is served by the API; its signature and fields are checked against the
   * rotation, but the signing key is not anchored anywhere yet, so it is not part of testResult.
   */
  pqStatement: z
    .object({
      statementHash: z.string(),
      publicKeyHash: z.string(),
      url: z.string().optional(),
      hcsUrl: z.string().optional(),
      /** signature checks out under the key inside the statement; that key is not anchored yet */
      selfSignatureValid: z.boolean().optional(),
      /** older documents used this name for the same flag */
      signatureValid: z.boolean().optional(),
      /**
       * statement names the executor and credential version the verifier read from the vault
       * (or from the rotation event), not the values the statement was built with
       */
      matchesRotation: z.boolean(),
    })
    .optional(),
  evidenceHash: z.string(),
  issuer: z.object({ ensName: z.string(), signer: EvmAddress, hederaAccount: HederaId.optional() }),
  signature: z.string().optional(),
  issuedAt: IsoTime,
  expiresAt: IsoTime,
  limitations: z.array(z.string()).min(1),
  hcsReference: z
    .object({ topicId: HederaId, sequenceNumber: z.number().int(), consensusTimestamp: z.string(), url: z.string().url() })
    .optional(),
});
export type RecoveryAttestation = z.infer<typeof RecoveryAttestation>;

export const AttestationVerification = z.object({
  attestationId: z.string(),
  verifiedAt: IsoTime,
  valid: z.boolean(),
  /** Set for a document issued before the refused-call field: why it is not reported as passed. */
  outcome: z.string().optional(),
  checks: z.array(
    z.object({
      name: z.string(),
      passed: z.boolean(),
      /** "skip" means the check did not run; a skip never counts as a pass. */
      status: z.enum(["pass", "fail", "skip"]).optional(),
      detail: z.string(),
    }),
  ),
});
export type AttestationVerification = z.infer<typeof AttestationVerification>;

// ---------- payments ----------
export const ServiceType = z.enum([
  "security_assessment",
  "recovery_exercise",
  "attestation_verification",
  "external_input", // something Continuum bought
]);
export type ServiceType = z.infer<typeof ServiceType>;

export const PaymentRecord = z.object({
  paymentId: z.string(),
  customerAccount: z.string(), // payer (Hedera id or EVM address)
  serviceProviderAccount: z.string(), // payee
  direction: z.enum(["revenue", "expense"]),
  serviceType: ServiceType,
  amount: BaseUnits,
  asset: z.string(), // "HBAR" or HTS token id
  assetDecimals: z.number().int().nonnegative(),
  network: Network,
  transactionId: z.string(),
  txUrl: z.string().url().optional(),
  settlementStatus: z.enum(["pending", "settled", "failed"]),
  timestamp: IsoTime,
  /** true only when the counterparty is not controlled by the Continuum builders */
  externalCounterparty: z.boolean(),
  counterpartyLabel: z.string().optional(),
  memo: z.string().optional(),
});
export type PaymentRecord = z.infer<typeof PaymentRecord>;

export const LedgerSummary = z.object({
  asOf: IsoTime,
  revenue: z.object({
    /** Recorded entries only. The chain view, when present, is separate. */
    external: BaseUnits,
    demo: BaseUnits,
    chain: z
      .object({
        external: BaseUnits,
        demo: BaseUnits,
        /** external + demo + unrecordedAmount. */
        total: BaseUnits.optional(),
        unrecordedCount: z.number().int().nonnegative(),
        unrecordedAmount: BaseUnits,
        truncated: z.boolean(),
        accountUrl: z.string().url().optional(),
      })
      .optional(),
  }),
  expenses: z.object({
    paidInputs: BaseUnits,
    networkFees: BaseUnits,
    /** "chain": read from the accounts' mirror history; "recorded": local entries only (mirror unreachable). */
    source: z.enum(["chain", "recorded"]).optional(),
    window: z.string().optional(),
    paidInputCount: z.number().int().optional(),
    otherOutflows: BaseUnits.optional(),
    otherOutflowCount: z.number().int().optional(),
  }),
  asset: z.string(),
  assetDecimals: z.number().int(),
  entries: z.array(PaymentRecord),
  note: z.string().optional(),
});
export type LedgerSummary = z.infer<typeof LedgerSummary>;

// ---------- jobs & timeline ----------
export const JobKind = z.enum(["security_assessment", "recovery_exercise"]);
export const JobStatus = z.enum(["queued", "running", "succeeded", "failed"]);

export const TimelineEvent = z.object({
  at: IsoTime,
  step: z.string(), // machine name, e.g. "vault.revoke"
  title: z.string(), // human sentence
  status: z.enum(["info", "running", "success", "warning", "error"]),
  txRef: TxRef.optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});
export type TimelineEvent = z.infer<typeof TimelineEvent>;

export const Job = z.object({
  jobId: z.string(),
  kind: JobKind,
  agentId: z.string(),
  status: JobStatus,
  createdAt: IsoTime,
  updatedAt: IsoTime,
  paymentId: z.string().optional(),
  timeline: z.array(TimelineEvent),
  result: z
    .object({
      posture: SecurityPosture.optional(),
      incidentId: z.string().optional(),
      decisionId: z.string().optional(),
      attestationId: z.string().optional(),
    })
    .optional(),
  error: z.string().optional(),
});
export type Job = z.infer<typeof Job>;

// ---------- service manifest ----------
export const ServiceOffer = z.object({
  id: ServiceType,
  method: z.enum(["GET", "POST"]),
  path: z.string(),
  description: z.string(),
  price: z.object({ amount: BaseUnits, asset: z.string(), decimals: z.number().int(), display: z.string() }),
  paymentScheme: z.literal("x402"),
  network: z.string(), // CAIP-2, e.g. hedera:testnet
});
export const ServiceManifest = z.object({
  name: z.literal("Continuum"),
  ensName: z.string(),
  description: z.string(),
  payTo: z.string(), // Hedera account id
  apiBase: z.string().url(),
  services: z.array(ServiceOffer),
  supportedNetworks: z.array(z.string()),
  attestationSigner: EvmAddress,
  hcsTopicId: HederaId.optional(),
  docs: z.string().url().optional(),
});
export type ServiceManifest = z.infer<typeof ServiceManifest>;
