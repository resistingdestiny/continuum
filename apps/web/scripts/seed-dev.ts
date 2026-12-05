/**
 * Seed a local dev database with realistic-looking docs so the frontend can be
 * developed before the chain integration is live. Run:
 *   pnpm --filter @continuum/web seed:dev
 * Then point the API at the same file: CONTINUUM_DB=data/dev.db pnpm dev:api
 *
 * These docs are LOCAL DEVELOPMENT DATA ONLY. Every doc carries devSeed: true.
 * They are never shipped in the frontend bundle and never shown as demo evidence.
 */
process.env.CONTINUUM_DB = process.env.CONTINUUM_DB ?? "data/dev.db";

const { store, nowIso } = await import("@continuum/shared");
import type {
  AgentIdentity,
  Job,
  LedgerSummary,
  PaymentRecord,
  RecoveryAttestation,
  SecurityPosture,
} from "@continuum/shared";

const ZERO = "0x0000000000000000000000000000000000000000" as const;
const addr = (hex: string) => `0x${hex.padStart(40, "0")}` as `0x${string}`;

const atlas: AgentIdentity = {
  agentId: "atlas",
  ensName: "atlas.example.eth",
  treasuryAddress: addr("aa00"),
  executionAccount: addr("bb11"),
  identityController: addr("cc22"),
  serviceEndpoint: "http://127.0.0.1:8790",
  network: "hedera-testnet",
  credentialVersion: 1,
};

const posture: SecurityPosture = {
  agentId: "atlas",
  ensName: "atlas.example.eth",
  assessedAt: nowIso(),
  score: 78,
  status: "protected",
  findings: [
    { id: "executor-active", severity: "low", title: "Executor active", detail: "an executor key is authorised on the vault", passed: true },
    { id: "guardian-set", severity: "medium", title: "Guardian configured", detail: "a guardian account can freeze or rotate", passed: true },
    { id: "fresh-rotation", severity: "low", title: "Recent rotation", detail: "credentials were rotated in the last exercise", passed: false },
  ],
  vault: {
    address: atlas.treasuryAddress,
    network: "hedera-testnet",
    balance: "2500000000",
    executor: atlas.executionAccount,
    guardian: addr("dd33"),
    recoveryAuthority: addr("ee44"),
    credentialVersion: 1,
    frozen: false,
    perTxLimit: "100000000",
    dailyLimit: "500000000",
    spentToday: "0",
    allowlistedRecipients: [addr("ff55")],
    readAt: nowIso(),
  },
  summary: "Dev seed posture for frontend development only.",
};

const devTx = (id: string) => ({
  network: "hedera-testnet" as const,
  id,
  url: `https://hashscan.io/testnet/transaction/${id}`,
  status: "success" as const,
});

const job: Job = {
  jobId: "job_devseed01",
  kind: "recovery_exercise",
  agentId: "atlas",
  status: "succeeded",
  createdAt: nowIso(),
  updatedAt: nowIso(),
  timeline: [
    { at: nowIso(), step: "assess.start", title: "Posture assessed", status: "success" },
    { at: nowIso(), step: "vault.revoke", title: "Compromised executor revoked", status: "success", txRef: devTx("0.0.1001@1.1") },
    { at: nowIso(), step: "vault.rotate", title: "Replacement executor activated", status: "success", txRef: devTx("0.0.1001@1.2") },
    { at: nowIso(), step: "attest.publish", title: "Attestation anchored to HCS", status: "success" },
  ],
  result: { attestationId: "att_devseed01" },
};

const attestation: RecoveryAttestation = {
  attestationId: "att_devseed01",
  agentId: "atlas",
  incidentId: "inc_devseed01",
  testScenario: "Dev seed: controlled executor compromise and rotation",
  configurationHash: "0x" + "00".repeat(32),
  previousExecutionAccount: addr("bb11"),
  replacementExecutionAccount: addr("bb12"),
  revocationTransaction: devTx("0.0.1001@1.1"),
  replacementTransaction: devTx("0.0.1001@1.2"),
  verificationTransaction: devTx("0.0.1001@1.3"),
  rejectedOldAuthorityTransaction: { ...devTx("0.0.1001@1.4"), status: "reverted" },
  treasuryBalanceBefore: "2500000000",
  treasuryBalanceAfter: "2500000000",
  recoveryDurationMs: 4200,
  identityContinuityVerified: true,
  testResult: "passed",
  checks: [
    { name: "old-executor-rejected", passed: true, detail: "retired key reverts on vault calls" },
    { name: "new-executor-permitted", passed: true, detail: "replacement key executed a permitted payment" },
    { name: "treasury-conserved", passed: true, detail: "balance change equals permitted outflows" },
  ],
  evidenceHash: "0x" + "11".repeat(32),
  issuer: { ensName: "continuum.example.eth", signer: ZERO, hederaAccount: "0.0.1001" },
  signature: "0x" + "22".repeat(65),
  issuedAt: nowIso(),
  expiresAt: new Date(Date.now() + 90 * 86400_000).toISOString(),
  limitations: [
    "Dev seed document for frontend development only. Not real chain evidence.",
    "Attestation covers one exercise run; it is not a general guarantee of security.",
  ],
};

const payments: PaymentRecord[] = [
  {
    paymentId: "pay_devseed01",
    customerAccount: "0.0.2002",
    serviceProviderAccount: "0.0.1001",
    direction: "revenue",
    serviceType: "recovery_exercise",
    amount: "500000000",
    asset: "HBAR",
    assetDecimals: 8,
    network: "hedera-testnet",
    transactionId: "0.0.2002@1.9",
    txUrl: "https://hashscan.io/testnet/transaction/0.0.2002@1.9",
    settlementStatus: "settled",
    timestamp: nowIso(),
    externalCounterparty: false,
    counterpartyLabel: "Atlas (demo)",
    memo: "dev seed",
  },
  {
    paymentId: "pay_devseed02",
    customerAccount: "0.0.1001",
    serviceProviderAccount: "0.0.3003",
    direction: "expense",
    serviceType: "external_input",
    amount: "10000000",
    asset: "HBAR",
    assetDecimals: 8,
    network: "hedera-testnet",
    transactionId: "0.0.1001@2.0",
    txUrl: "https://hashscan.io/testnet/transaction/0.0.1001@2.0",
    settlementStatus: "settled",
    timestamp: nowIso(),
    externalCounterparty: false,
    counterpartyLabel: "intel provider (demo)",
    memo: "dev seed",
  },
];

store.put("agent", atlas.agentId, { ...atlas, devSeed: true });
store.put("posture", `posture_devseed01`, { ...posture, devSeed: true }, atlas.agentId);
store.put("job", job.jobId, { ...job, devSeed: true }, atlas.agentId);
store.put("attestation", attestation.attestationId, { ...attestation, devSeed: true }, atlas.agentId);
for (const p of payments) store.put("payment", p.paymentId, { ...p, devSeed: true });

console.log(`Seeded dev docs into ${process.env.CONTINUUM_DB}`);
console.log("Docs: 1 agent, 1 posture, 1 job, 1 attestation, 2 payments. All marked devSeed: true.");
