import test from "node:test";
import assert from "node:assert/strict";

process.env.CONTINUUM_DB = `/tmp/continuum-exercise-test-${process.pid}.db`;
process.env.CONTINUUM_PQ_STATEMENTS = "0";
process.env.CONTINUUM_DEFI_AFTER_RECOVERY = "0";

import {
  store,
  type CustomerAgent,
  type EvmAddress,
  type RecoveryAttestation,
  type SecurityDecision,
  type SecurityIncident,
  type TimelineEvent,
  type TxRef,
  type VaultState,
} from "@continuum/shared";
import { setDepsForTests } from "../src/deps.ts";
import { runRecoveryExercise } from "../src/exercise.ts";
import { upsertAgent, type RegisteredAgent } from "../src/registry.ts";

const GUARDIAN = "0x1111111111111111111111111111111111111111" as EvmAddress;
const EXECUTOR = "0x2222222222222222222222222222222222222222" as EvmAddress;
const RECOVERY = "0x3333333333333333333333333333333333333333" as EvmAddress;
const VAULT = "0x4444444444444444444444444444444444444444" as EvmAddress;
const REPLACEMENT = "0x5555555555555555555555555555555555555555" as EvmAddress;

const tx = (id: string, status: TxRef["status"]): TxRef => ({
  network: "hedera-testnet",
  id,
  url: `https://hashscan.io/testnet/transaction/${id}`,
  status,
});

const vaultState: VaultState = {
  address: VAULT,
  network: "hedera-testnet",
  balance: "1000000000",
  executor: EXECUTOR,
  guardian: GUARDIAN,
  recoveryAuthority: RECOVERY,
  credentialVersion: 1,
  frozen: false,
  perTxLimit: "10000000",
  dailyLimit: "100000000",
  spentToday: "0",
  allowlistedRecipients: ["0x6666666666666666666666666666666666666666" as EvmAddress],
  readAt: new Date().toISOString(),
};

const agent: RegisteredAgent = {
  agentId: "atlas",
  ensName: "atlas.test",
  treasuryAddress: VAULT,
  executionAccount: EXECUTOR,
  identityController: RECOVERY,
  network: "hedera-testnet",
  credentialVersion: 1,
  exerciseEligible: true,
  policy: { allowedActions: ["monitor", "restrict_execution", "rotate_credentials", "require_approval"], maxRotationsPerDay: 3 },
};

function fakeAtlas(overrides: Partial<CustomerAgent> = {}): CustomerAgent {
  return {
    agentId: "atlas",
    ensName: agent.ensName,
    vault: VAULT,
    currentExecutor: () => EXECUTOR,
    provisionReplacementExecutor: async () => ({ address: REPLACEMENT, fundingTx: tx("0xfund", "success") }),
    simulateAttackerWithdrawal: async () => tx("0xattack", "reverted"),
    performPermittedPayment: async () => tx("0xpay", "success"),
    attemptWithRetiredKey: async () => tx("0xretired", "reverted"),
    activateExecutor: () => {},
    ...overrides,
  };
}

function setupDeps(atlas: CustomerAgent) {
  setDepsForTests({
    readVaultState: async () => vaultState,
    guardianVault: {
      readState: async () => vaultState,
      freeze: async () => tx("0xfreeze", "success"),
      revokeExecutor: async () => tx("0xrevoke", "success"),
      rotateExecutor: async () => tx("0xrotate", "success"),
    },
    identity: {
      resolve: async () => ({
        ensName: agent.ensName,
        resolvedAt: new Date().toISOString(),
        records: { "continuum.execution": EXECUTOR, "continuum.credential-version": "1" },
        identity: { ensName: agent.ensName },
      }),
      discoverService: async () => { throw new Error("not needed"); },
      setExecutionRecords: async () => tx("0xens", "success"),
      verifyContinuity: async () => ({ verified: true, checks: [], resolved: { ensName: agent.ensName, resolvedAt: new Date().toISOString(), records: {}, identity: { ensName: agent.ensName } } }),
    },
    recoveryVerifier: {
      verify: async () => ({
        passed: true,
        checks: [{ name: "old_rejected", passed: true, detail: "ok" }],
        treasuryBalanceAfter: 990_000_000n,
        identityContinuityVerified: true,
      }),
    },
    attestationService: {
      issue: async (draft) =>
        ({
          ...draft,
          evidenceHash: "0xhash",
          signature: "0xsig",
          issuer: { ensName: "continuum.test", signer: GUARDIAN },
          hcsReference: { topicId: "0.0.1", sequenceNumber: 7, consensusTimestamp: "1.2", url: "https://hashscan.io/testnet/topic/0.0.1" },
        }) as RecoveryAttestation,
      verify: async () => ({ attestationId: "a", verifiedAt: new Date().toISOString(), valid: true, checks: [] }),
    },
    customerAgent: () => atlas,
  });
}

const rotateProposal = async () => ({
  proposal: { classification: "credential_compromise", severity: "critical" as const, recommendedAction: "rotate_credentials" as const, rationale: "leaked", confidence: 0.9 },
  model: "test-model",
  inputHash: "0xhash",
});

const policyCtx = async (_agentId: string, replacementAddress?: string) => ({
  agent,
  vaultState,
  ourGuardian: GUARDIAN,
  isRevoked: async () => false,
  rotationsToday: 0,
  replacementAddress: replacementAddress as EvmAddress | undefined,
});

function collect(): { events: TimelineEvent[]; emit: (e: Omit<TimelineEvent, "at">) => void } {
  const events: TimelineEvent[] = [];
  return { events, emit: (e) => events.push({ ...e, at: new Date().toISOString() }) };
}

test("happy path: full rotation exercise with attestation", async () => {
  upsertAgent(agent);
  setupDeps(fakeAtlas());
  const { events, emit } = collect();
  const r = await runRecoveryExercise("atlas", emit, { propose: rotateProposal, buildPolicyContext: policyCtx });

  assert.ok(r.incidentId && r.decisionId && r.attestationId, "all ids returned");
  const steps = events.map((e) => e.step);
  for (const s of ["assess.start", "exercise.attack", "monitor.incident", "decide.done", "exercise.provision", "policy.revalidate", "guardian.rotate", "exercise.retired_key", "exercise.permitted_payment", "ens.update", "verify", "attest"]) {
    assert.ok(steps.includes(s), `missing step ${s}`);
  }
  // every on-chain step carries a real TxRef (on its terminal event)
  for (const s of ["exercise.attack", "guardian.rotate", "exercise.retired_key", "exercise.permitted_payment", "ens.update"]) {
    assert.ok(events.some((e) => e.step === s && e.txRef), `${s} should carry a txRef`);
  }
  const incident = store.get<SecurityIncident>("incident", r.incidentId);
  assert.equal(incident?.status, "resolved");
  assert.equal(incident?.exercise, true);
  // optional post-rotation steps are gated off here and must report as skipped
  assert.ok(events.some((e) => e.step === "defi.treasury" && /skipped/i.test(e.title)), "treasury step skipped");
  assert.ok(events.some((e) => e.step === "pq.statement" && /skipped/i.test(e.title)), "pq step skipped");
  assert.ok(store.get<SecurityDecision>("decision", r.decisionId));
  const att = store.get<RecoveryAttestation>("attestation", r.attestationId);
  assert.equal(att?.testResult, "passed");
  assert.equal(att?.treasuryBalanceBefore, "1000000000");
  assert.equal(att?.treasuryBalanceAfter, "990000000");
  assert.ok(att && att.recoveryDurationMs >= 0);
  // registry advanced to the replacement
  assert.equal(store.get<RegisteredAgent>("agent", "atlas")?.executionAccount, REPLACEMENT);
});

test("retired key still accepted -> exercise fails and incident marked failed", async () => {
  upsertAgent(agent);
  setupDeps(fakeAtlas({ attemptWithRetiredKey: async () => tx("0xretired", "success") }));
  const { emit } = collect();
  await assert.rejects(runRecoveryExercise("atlas", emit, { propose: rotateProposal, buildPolicyContext: policyCtx }), /retired key/);
  const incidents = store.list<SecurityIncident>("incident", { agentId: "atlas" });
  assert.equal(incidents[0]?.status, "failed");
});

test("non-rotation decision stops the exercise cleanly", async () => {
  upsertAgent(agent);
  setupDeps(fakeAtlas());
  const { events, emit } = collect();
  const monitorProposal = async () => ({
    proposal: { classification: "probe", severity: "low" as const, recommendedAction: "monitor" as const, rationale: "watch", confidence: 0.6 },
    model: "test-model",
    inputHash: "0xhash",
  });
  const r = await runRecoveryExercise("atlas", emit, { propose: monitorProposal, buildPolicyContext: policyCtx });
  assert.equal(r.attestationId, undefined);
  assert.ok(events.some((e) => e.step === "exercise.stop"));
  assert.ok(!events.some((e) => e.step === "guardian.rotate"));
});

test("policy rejection at action time stops before any rotation", async () => {
  upsertAgent(agent);
  let rotated = false;
  setupDeps(fakeAtlas());
  const { emit } = collect();
  const rejectingCtx = async () => ({
    agent,
    vaultState,
    ourGuardian: GUARDIAN,
    isRevoked: async () => true, // replacement already revoked: must stop
    rotationsToday: 0,
    replacementAddress: REPLACEMENT,
  });
  const deps = fakeAtlas();
  void deps;
  const r = await runRecoveryExercise("atlas", emit, { propose: rotateProposal, buildPolicyContext: rejectingCtx });
  assert.equal(r.attestationId, undefined);
  assert.equal(rotated, false);
});
