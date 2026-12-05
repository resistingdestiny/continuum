import test from "node:test";
import assert from "node:assert/strict";

process.env.CONTINUUM_DB = `/tmp/continuum-monitor-test-${process.pid}.db`;

import type { EvmAddress, TxRef, VaultState } from "@continuum/shared";
import { setDepsForTests } from "../src/deps.ts";
import { signalToIncident, withEvidence } from "../src/monitor.ts";
import { upsertAgent, type RegisteredAgent } from "../src/registry.ts";

const EXECUTOR = "0x2222222222222222222222222222222222222222" as EvmAddress;
const ALLOWED = "0x6666666666666666666666666666666666666666" as EvmAddress;
const VAULT = "0x4444444444444444444444444444444444444444" as EvmAddress;
const txRef: TxRef = {
  network: "hedera-testnet",
  id: "0xabc",
  url: "https://hashscan.io/testnet/transaction/0xabc",
  status: "reverted",
};

const agent: RegisteredAgent = {
  agentId: "atlas",
  ensName: "atlas.test",
  treasuryAddress: VAULT,
  executionAccount: EXECUTOR,
  identityController: "0x3333333333333333333333333333333333333333" as EvmAddress,
  network: "hedera-testnet",
  credentialVersion: 1,
  exerciseEligible: true,
  policy: { allowedActions: ["monitor", "restrict_execution", "rotate_credentials", "require_approval"], maxRotationsPerDay: 3 },
};

const vaultState: VaultState = {
  address: VAULT,
  network: "hedera-testnet",
  balance: "1000000000",
  executor: EXECUTOR,
  guardian: "0x1111111111111111111111111111111111111111" as EvmAddress,
  recoveryAuthority: "0x3333333333333333333333333333333333333333" as EvmAddress,
  credentialVersion: 1,
  frozen: false,
  perTxLimit: "10000000",
  dailyLimit: "100000000",
  spentToday: "0",
  allowlistedRecipients: [ALLOWED],
  readAt: new Date().toISOString(),
};

upsertAgent(agent);
setDepsForTests({ readVaultState: async () => vaultState });

test("harness leak report on an exercise-eligible agent is a critical compromise", async () => {
  const inc = await signalToIncident(
    { kind: "leak_report", agentId: "atlas", leakedCredential: EXECUTOR, reporter: "exercise-harness" },
    { exercise: true },
  );
  assert.equal(inc.incidentType, "credential_compromise");
  assert.equal(inc.severity, "critical");
  assert.equal(inc.exercise, true);
  assert.deepEqual(inc.affectedCredentials, [EXECUTOR]);
  assert.equal(inc.status, "detected");
});

test("an unauthenticated leak report is not rotation-eligible", async () => {
  const inc = await signalToIncident({ kind: "leak_report", agentId: "atlas", leakedCredential: EXECUTOR, reporter: "anonymous" });
  assert.equal(inc.severity, "medium");
  assert.equal(inc.exercise, false);
  assert.equal(inc.incidentType, "credential_compromise");
});

test("a leak report with a corroborating on-chain signal is critical", async () => {
  const inc = await signalToIncident({
    kind: "leak_report",
    agentId: "stranger",
    leakedCredential: EXECUTOR,
    reporter: "anonymous",
    corroboratingTx: txRef,
  });
  assert.equal(inc.severity, "critical");
  assert.equal(inc.evidence.length, 2);
});

test("failed tx to a non-allowlisted recipient is a high unauthorized attempt", async () => {
  const inc = await signalToIncident({
    kind: "failed_executor_tx",
    agentId: "atlas",
    executor: EXECUTOR,
    recipient: "0x9999999999999999999999999999999999999999" as EvmAddress,
    recipientAllowlisted: true, // caller claim must not downgrade; vault read says otherwise
    txRef,
  });
  assert.equal(inc.incidentType, "unauthorized_transaction_attempt");
  assert.equal(inc.severity, "high");
  assert.equal(inc.exercise, false);
});

test("failed tx to an allowlisted recipient is medium after a fresh vault read", async () => {
  const inc = await signalToIncident({
    kind: "failed_executor_tx",
    agentId: "atlas",
    executor: EXECUTOR,
    recipient: ALLOWED,
    recipientAllowlisted: false,
    txRef,
  });
  assert.equal(inc.incidentType, "unauthorized_transaction_attempt");
  assert.equal(inc.severity, "medium");
});

test("a caller allowlist claim is ignored when the vault cannot be read", async () => {
  const inc = await signalToIncident({
    kind: "failed_executor_tx",
    agentId: "unregistered",
    executor: EXECUTOR,
    recipient: ALLOWED,
    recipientAllowlisted: true,
    txRef,
  });
  assert.equal(inc.severity, "high");
});

test("withEvidence appends without mutating the original", async () => {
  const inc = await signalToIncident({ kind: "leak_report", agentId: "atlas", leakedCredential: EXECUTOR, reporter: "ops" });
  const more = withEvidence(inc, [{ kind: "operator_report", source: "ops", observedAt: new Date().toISOString(), summary: "seen in the wild" }]);
  assert.equal(inc.evidence.length, 1);
  assert.equal(more.evidence.length, 2);
});
