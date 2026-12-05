/**
 * Package boundaries. Each workstream implements one of these and consumes the others
 * through these types only. Stubs are fine while a dependency is unfinished, but the
 * final demo must run on the real implementations (no mocked hashes or results).
 */
import type {
  AttestationVerification,
  EvmAddress,
  PaymentRecord,
  RecoveryAttestation,
  ResolvedIdentity,
  SecurityDecision,
  SecurityIncident,
  SecurityPosture,
  ServiceManifest,
  ServiceType,
  TimelineEvent,
  TxRef,
  VaultState,
} from "./schemas.ts";

// ---------- packages/contracts (Kimi 1): on-chain vault + TS client ----------
/** Guardian-side client: holds ONLY the Continuum guardian key. Cannot move funds. */
export interface GuardianVaultClient {
  readState(vault: EvmAddress): Promise<VaultState>;
  freeze(vault: EvmAddress, reason: string): Promise<TxRef>;
  revokeExecutor(vault: EvmAddress, reason: string): Promise<TxRef>;
  /** Atomically revokes the current executor and authorises `newExecutor` under the SAME limits. */
  rotateExecutor(vault: EvmAddress, newExecutor: EvmAddress, reason: string): Promise<TxRef>;
}
/** Executor-side client: signed by an execution key held by the customer agent. */
export interface ExecutorVaultClient {
  address: EvmAddress;
  /** Pay an allowlisted recipient within limits. Returns a TxRef whose status may be "reverted". */
  pay(vault: EvmAddress, recipient: EvmAddress, amountTinybars: bigint, memo: string): Promise<TxRef>;
}

// ---------- packages/identity (Kimi 3): ENS on Sepolia ----------
export interface ExecutionRecordUpdate {
  executionAccount: EvmAddress;
  credentialVersion: number;
  treasuryAddress?: EvmAddress;
  attestationRef?: string; // URL or id of the latest attestation
  status?: string; // e.g. "protected", "recovering"
}
export interface IdentityService {
  /** Live resolution against Sepolia ENS. Never from fixtures. */
  resolve(ensName: string): Promise<ResolvedIdentity>;
  /** Resolve Continuum's ENS name to its service manifest (endpoint from ENS, manifest fetched live). */
  discoverService(ensName: string): Promise<{ resolved: ResolvedIdentity; manifest: ServiceManifest }>;
  /** Signed by Continuum's ENS operator key acting as an approved delegate on the agent's name. */
  setExecutionRecords(ensName: string, update: ExecutionRecordUpdate): Promise<TxRef>;
  verifyContinuity(
    ensName: string,
    expected: { executionAccount: EvmAddress; credentialVersion: number; identityController?: EvmAddress },
  ): Promise<{ verified: boolean; checks: { name: string; passed: boolean; detail: string }[]; resolved: ResolvedIdentity }>;
}

// ---------- packages/payments (Kimi 4): x402 + ledger ----------
export interface Ledger {
  record(p: PaymentRecord): Promise<void>;
  list(filter?: { direction?: "revenue" | "expense" }): Promise<PaymentRecord[]>;
}
export interface PaidFetch {
  /** fetch that answers HTTP 402 challenges by paying on Hedera testnet; returns the settled payment if any */
  (url: string, init?: RequestInit): Promise<{ response: Response; payment?: PaymentRecord }>;
}
export interface ExternalInputPurchase {
  /** Continuum autonomously buys an operating input (inference, intel, data). Records an expense. */
  buy(purpose: string, request: unknown): Promise<{ output: unknown; payment: PaymentRecord }>;
}

// ---------- packages/recovery (Kimi 5): exercises, verification, attestations ----------
export interface RecoveryVerificationInput {
  agentId: string;
  ensName: string;
  vault: EvmAddress;
  previousExecutor: EvmAddress;
  replacementExecutor: EvmAddress;
  revocationTx: TxRef;
  rotationTx: TxRef;
  rejectedOldAuthorityTx: TxRef;
  permittedActionTx: TxRef;
  treasuryBalanceBefore: bigint;
  permittedOutflows: bigint; // sum of permitted payments made during the exercise
  ensUpdateTx?: TxRef;
  /** the leaked key's refused attempt to pay a non-allowlisted address, before the rotation */
  attackTx?: TxRef;
  /**
   * Post-quantum statement to compare with chain state. The verifier reads executor() and
   * credentialVersion() (or the rotation event) itself; it does not trust these fields as the
   * expected rotation.
   */
  pqStatement?: { vault: string; executionAccount: string; credentialVersion: number };
}
export interface RecoveryVerifier {
  /** Re-reads chain state (mirror node / RPC / ENS) itself. Does NOT trust the caller's claims. */
  verify(input: RecoveryVerificationInput): Promise<{
    passed: boolean;
    checks: { name: string; passed: boolean; detail: string }[];
    treasuryBalanceAfter: bigint;
    identityContinuityVerified: boolean;
    /** set when input.pqStatement was supplied; computed from chain reads, not from the statement's own claims */
    pqMatchesRotation?: boolean;
  }>;
}
export interface AttestationService {
  issue(draft: Omit<RecoveryAttestation, "evidenceHash" | "signature" | "hcsReference" | "issuer">): Promise<RecoveryAttestation>;
  verify(attestation: RecoveryAttestation): Promise<AttestationVerification>;
}

// ---------- packages/customer-agent (Kimi 5): "Atlas", the protected demo agent ----------
/** In production Atlas holds its own keys; in this demo the harness holds them in the API process. */
export interface CustomerAgent {
  agentId: string;
  ensName: string;
  vault: EvmAddress;
  currentExecutor(): EvmAddress;
  /** Generate + fund a fresh execution key locally; returns only the public address. */
  provisionReplacementExecutor(): Promise<{ address: EvmAddress; fundingTx?: TxRef }>;
  /** Controlled compromise exercise: use the (leaked) current key to try a non-permitted withdrawal. */
  simulateAttackerWithdrawal(withKeyOf: EvmAddress): Promise<TxRef>;
  /** Normal operation: permitted payment to an allowlisted recipient with the current key. */
  performPermittedPayment(amountTinybars: bigint): Promise<TxRef>;
  /** Try any vault call with a retired key (expected to revert). */
  attemptWithRetiredKey(oldExecutor: EvmAddress): Promise<TxRef>;
  /** Called after Continuum rotated: start using the replacement key. */
  activateExecutor(address: EvmAddress): void;
}

// ---------- packages/security-agent (Kimi 2) ----------
export type EmitFn = (e: Omit<TimelineEvent, "at"> & { at?: string }) => void;
export interface SecurityAgent {
  assess(agentId: string, emit?: EmitFn): Promise<SecurityPosture>;
  /** LLM proposes, deterministic policy disposes. Records the decision. */
  decide(incident: SecurityIncident, posture: SecurityPosture): Promise<SecurityDecision>;
  /** Full paid recovery exercise for a protected agent; returns the issued attestation id. */
  runRecoveryExercise(agentId: string, emit: EmitFn): Promise<{ incidentId: string; decisionId: string; attestationId?: string }>;
}

export type { ServiceType };
