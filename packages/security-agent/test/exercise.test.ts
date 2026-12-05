import test from "node:test";
import assert from "node:assert/strict";

process.env.CONTINUUM_DB = `/tmp/continuum-exercise-test-${process.pid}.db`;
process.env.CONTINUUM_PQ_STATEMENTS = "0";
process.env.CONTINUUM_DEFI_AFTER_RECOVERY = "0";

import {
  store,
  type CustomerAgent,
  type EvmAddress,
  type ExecutionRecordUpdate,
  type RecoveryAttestation,
  type SecurityDecision,
  type SecurityIncident,
  type TimelineEvent,
  type TxRef,
  type VaultState,
} from "@continuum/shared";
import { setDepsForTests } from "../src/deps.ts";
import { setExerciseChainProbeForTests } from "../src/vault-read.ts";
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

function baseVaultState(): VaultState {
  return {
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
}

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

interface FakeWorld {
  vaultState: VaultState;
  ensRecords: Record<string, string>;
  ensUpdates: ExecutionRecordUpdate[];
  failAttestationPointer?: boolean;
  /** When set, rotateExecutor updates the vault then throws, as a receipt wait can after a send. */
  rotateThrows?: Error;
  verifyResult: {
    passed: boolean;
    outcome?: string;
    checks: { name: string; passed: boolean; status?: "pass" | "fail" | "skip"; detail: string }[];
    treasuryBalanceAfter: bigint;
    identityContinuityVerified: boolean;
  };
}

function setupDeps(atlas: CustomerAgent, world?: Partial<FakeWorld>): FakeWorld {
  const w: FakeWorld = {
    vaultState: baseVaultState(),
    ensRecords: { "continuum.execution": EXECUTOR, "continuum.credential-version": "1" },
    ensUpdates: [],
    verifyResult: {
      passed: true,
      checks: [{ name: "old_rejected", passed: true, detail: "ok" }],
      treasuryBalanceAfter: 990_000_000n,
      identityContinuityVerified: true,
    },
    ...world,
  };
  setDepsForTests({
    readVaultState: async () => w.vaultState,
    guardianVault: {
      readState: async () => w.vaultState,
      freeze: async () => tx("0xfreeze", "success"),
      revokeExecutor: async () => tx("0xrevoke", "success"),
      rotateExecutor: async () => {
        // the chain moves on: executor and version change after rotation
        w.vaultState = { ...w.vaultState, executor: REPLACEMENT, credentialVersion: 2, balance: "990000000" };
        if (w.rotateThrows) throw w.rotateThrows;
        return tx("0xrotate", "success");
      },
    },
    identity: {
      resolve: async () => ({
        ensName: agent.ensName,
        resolvedAt: new Date().toISOString(),
        records: { ...w.ensRecords },
        identity: { ensName: agent.ensName },
      }),
      discoverService: async () => { throw new Error("not needed"); },
      setExecutionRecords: async (_name: string, update: ExecutionRecordUpdate) => {
        if (update.attestationRef && w.failAttestationPointer) throw new Error("resolver reverted");
        w.ensUpdates.push(update);
        w.ensRecords["continuum.execution"] = update.executionAccount;
        w.ensRecords["continuum.credential-version"] = String(update.credentialVersion);
        if (update.attestationRef) w.ensRecords["continuum.attestation"] = update.attestationRef;
        if (update.status) w.ensRecords["continuum.status"] = update.status;
        return tx(`0xens${w.ensUpdates.length}`, "success");
      },
      verifyContinuity: async () => ({ verified: true, checks: [], resolved: { ensName: agent.ensName, resolvedAt: new Date().toISOString(), records: {}, identity: { ensName: agent.ensName } } }),
    },
    recoveryVerifier: { verify: async () => w.verifyResult },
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
  setExerciseChainProbeForTests(async () => ({ chainId: 296, executor: w.vaultState.executor }));
  return w;
}

const rotateProposal = async () => ({
  proposal: { classification: "credential_compromise", severity: "critical" as const, recommendedAction: "rotate_credentials" as const, rationale: "leaked", confidence: 0.9 },
  model: "test-model",
  inputHash: "0xhash",
});

const policyCtx = async (_agentId: string, replacementAddress?: string) => ({
  agent,
  vaultState: baseVaultState(),
  ourGuardian: GUARDIAN,
  isRevoked: async () => false,
  rotationsToday: 0,
  replacementAddress: replacementAddress as EvmAddress | undefined,
});

function collect(): { events: TimelineEvent[]; emit: (e: Omit<TimelineEvent, "at">) => void } {
  const events: TimelineEvent[] = [];
  return { events, emit: (e) => events.push({ ...e, at: new Date().toISOString() }) };
}

test("happy path: full rotation exercise with attestation, ENS pointer and post-assessment", async () => {
  upsertAgent(agent);
  const w = setupDeps(fakeAtlas());
  const { events, emit } = collect();
  const r = await runRecoveryExercise("atlas", emit, { propose: rotateProposal, buildPolicyContext: policyCtx });

  assert.ok(r.incidentId && r.decisionId && r.attestationId, "all ids returned");
  const steps = events.map((e) => e.step);
  for (const s of ["assess.start", "exercise.attack", "monitor.incident", "decide.done", "exercise.provision", "policy.revalidate", "guardian.rotate", "exercise.retired_key", "exercise.permitted_payment", "ens.update", "verify", "attest", "ens.attestation", "assess.after"]) {
    assert.ok(steps.includes(s), `missing step ${s}`);
  }
  // every on-chain step carries a real TxRef (on its terminal event)
  for (const s of ["exercise.attack", "guardian.rotate", "exercise.retired_key", "exercise.permitted_payment", "ens.update", "ens.attestation"]) {
    assert.ok(events.some((e) => e.step === s && e.txRef), `${s} should carry a txRef`);
  }
  // ENS attestation pointer references the issued attestation
  const pointer = w.ensUpdates.find((u) => u.attestationRef);
  assert.ok(pointer, "setExecutionRecords called with attestationRef");
  assert.match(pointer!.attestationRef!, new RegExp(r.attestationId!));
  assert.equal(pointer!.executionAccount, REPLACEMENT);
  assert.equal(pointer!.credentialVersion, 2);
  // post-recovery assessment ran after the registry was synced from the vault
  const after = events.find((e) => e.step === "assess.after");
  assert.match(after?.title ?? "", /^Posture after recovery: score \d+\/100 \(/);
  const postures = store.list<{ assessedAt: string }>("posture", { agentId: "atlas" });
  assert.ok(postures.length >= 2, "post-recovery posture stored");
  // registry now tracks the post-rotation vault state
  const reg = store.get<RegisteredAgent>("agent", "atlas");
  assert.equal(reg?.executionAccount, REPLACEMENT);
  assert.equal(reg?.credentialVersion, 2);

  const incident = store.get<SecurityIncident>("incident", r.incidentId);
  assert.equal(incident?.status, "resolved");
  assert.equal(incident?.exercise, true);
  // optional post-rotation steps are gated off here and must report as skipped
  assert.ok(events.some((e) => e.step === "defi.treasury" && /skipped/i.test(e.title)), "treasury step skipped");
  assert.ok(events.some((e) => e.step === "pq.statement" && /skipped/i.test(e.title)), "pq step skipped");
  const att = store.get<RecoveryAttestation>("attestation", r.attestationId);
  assert.equal(att?.testResult, "passed");
  assert.equal(att?.treasuryBalanceBefore, "1000000000");
  assert.equal(att?.treasuryBalanceAfter, "990000000");
  assert.ok(att && att.recoveryDurationMs >= 0);
});

test("verification failure names the failed checks and escalates", async () => {
  upsertAgent(agent);
  setupDeps(fakeAtlas(), {
    verifyResult: {
      passed: false,
      checks: [
        { name: "old_rejected", passed: true, detail: "ok" },
        { name: "treasury_reconciliation", passed: false, detail: "balance mismatch" },
      ],
      treasuryBalanceAfter: 900_000_000n,
      identityContinuityVerified: true,
    },
  });
  const { events, emit } = collect();
  const r = await runRecoveryExercise("atlas", emit, { propose: rotateProposal, buildPolicyContext: policyCtx });
  const verifyEvent = events.find((e) => e.step === "verify" && e.status === "error");
  assert.match(verifyEvent?.title ?? "", /Verification failed: treasury_reconciliation/);
  assert.ok(Array.isArray((verifyEvent?.data as { checks?: unknown[] })?.checks), "checks carried in event data");
  assert.ok(r.attestationId, "attestation still issued with testResult failed");
  const incident = store.get<SecurityIncident>("incident", r.incidentId);
  assert.equal(incident?.status, "escalated");
  // post-recovery assessment still runs on the failure path
  assert.ok(events.some((e) => e.step === "assess.after"));
});

test("verification failure lists failed checks separately from skipped ones", async () => {
  upsertAgent(agent);
  setupDeps(fakeAtlas(), {
    verifyResult: {
      passed: false,
      checks: [
        { name: "treasury_reconciliation", passed: false, status: "fail", detail: "balance mismatch" },
        { name: "attack_refused", passed: false, status: "skip", detail: "not read" },
      ],
      treasuryBalanceAfter: 900_000_000n,
      identityContinuityVerified: true,
    },
  });
  const { events, emit } = collect();
  await runRecoveryExercise("atlas", emit, { propose: rotateProposal, buildPolicyContext: policyCtx });
  const verifyEvent = events.find((e) => e.step === "verify" && e.status === "error");
  assert.equal(verifyEvent?.title, "Verification failed: treasury_reconciliation; skipped: attack_refused");
});

test("skipped checks with no failure warn with the verifier's outcome text", async () => {
  upsertAgent(agent);
  setupDeps(fakeAtlas(), {
    verifyResult: {
      passed: false,
      outcome: "not a pass and not a failure: the document predates the refused-call check",
      checks: [
        { name: "old_rejected", passed: true, status: "pass", detail: "ok" },
        { name: "attack_refused", passed: false, status: "skip", detail: "document predates the refused-call field" },
      ],
      treasuryBalanceAfter: 990_000_000n,
      identityContinuityVerified: true,
    },
  });
  const { events, emit } = collect();
  await runRecoveryExercise("atlas", emit, { propose: rotateProposal, buildPolicyContext: policyCtx });
  const verifyEvent = events.find((e) => e.step === "verify" && e.status !== "running");
  assert.equal(verifyEvent?.status, "warning");
  assert.match(verifyEvent?.title ?? "", /predates the refused-call check/);
  assert.doesNotMatch(verifyEvent?.title ?? "", /Verification failed/);
});

test("an empty check list is an error, never a warning", async () => {
  upsertAgent(agent);
  setupDeps(fakeAtlas(), {
    verifyResult: {
      passed: false,
      checks: [],
      treasuryBalanceAfter: 990_000_000n,
      identityContinuityVerified: true,
    },
  });
  const { events, emit } = collect();
  await runRecoveryExercise("atlas", emit, { propose: rotateProposal, buildPolicyContext: policyCtx });
  const verifyEvent = events.find((e) => e.step === "verify" && e.status !== "running");
  assert.equal(verifyEvent?.status, "error");
  assert.equal(verifyEvent?.title, "Verification failed: no checks");
});

test("ENS attestation pointer failure is non-fatal", async () => {
  upsertAgent(agent);
  setupDeps(fakeAtlas(), { failAttestationPointer: true });
  const { events, emit } = collect();
  const r = await runRecoveryExercise("atlas", emit, { propose: rotateProposal, buildPolicyContext: policyCtx });
  assert.ok(r.attestationId, "attestation still issued");
  const pointerEvent = events.find((e) => e.step === "ens.attestation");
  assert.equal(pointerEvent?.status, "warning");
  assert.match(pointerEvent?.title ?? "", /skipped/);
  const incident = store.get<SecurityIncident>("incident", r.incidentId);
  assert.equal(incident?.status, "resolved");
});

test("retired key still accepted -> exercise fails and incident marked failed", async () => {
  upsertAgent(agent);
  setupDeps(fakeAtlas({ attemptWithRetiredKey: async () => tx("0xretired", "success") }));
  const { emit } = collect();
  await assert.rejects(runRecoveryExercise("atlas", emit, { propose: rotateProposal, buildPolicyContext: policyCtx }), /retired key/);
  const incidents = store.list<SecurityIncident>("incident", { agentId: "atlas" });
  assert.equal(incidents[0]?.status, "failed");
});

test("a failure after rotation syncs the registry from the vault", async () => {
  upsertAgent(agent);
  setupDeps(fakeAtlas({ performPermittedPayment: async () => { throw new Error("payment send failed"); } }));
  const { events, emit } = collect();
  await assert.rejects(
    runRecoveryExercise("atlas", emit, { propose: rotateProposal, buildPolicyContext: policyCtx }),
    /payment send failed/,
  );
  const reg = store.get<RegisteredAgent>("agent", "atlas");
  assert.equal(reg?.executionAccount, REPLACEMENT);
  assert.equal(reg?.credentialVersion, 2);
  const syncAt = events.findIndex((e) => e.step === "registry.sync" && e.status === "warning");
  const errorAt = events.findIndex((e) => e.step === "exercise.error");
  assert.ok(syncAt >= 0 && errorAt > syncAt, "registry sync is emitted before the error event");
  // A failure before the rotation leaves the registry on the executor the run started from.
  upsertAgent(agent);
  setupDeps(fakeAtlas({ simulateAttackerWithdrawal: async () => { throw new Error("attack send failed"); } }));
  await assert.rejects(
    runRecoveryExercise("atlas", emit, { propose: rotateProposal, buildPolicyContext: policyCtx }),
    /attack send failed/,
  );
  const untouched = store.get<RegisteredAgent>("agent", "atlas");
  assert.equal(untouched?.executionAccount, EXECUTOR);
  assert.equal(untouched?.credentialVersion, 1);
});

test("a rotation that throws after sending still syncs the registry", async () => {
  upsertAgent(agent);
  setupDeps(fakeAtlas(), { rotateThrows: new Error("receipt wait timed out") });
  const { events, emit } = collect();
  await assert.rejects(
    runRecoveryExercise("atlas", emit, { propose: rotateProposal, buildPolicyContext: policyCtx }),
    /receipt wait timed out/,
  );
  const reg = store.get<RegisteredAgent>("agent", "atlas");
  assert.equal(reg?.executionAccount, REPLACEMENT);
  assert.equal(reg?.credentialVersion, 2);
  assert.ok(!events.some((e) => e.step === "guardian.rotate" && e.status === "success"));
  const errorAt = events.findIndex((e) => e.step === "exercise.error");
  const syncAt = events.findIndex((e) => e.step === "registry.sync");
  assert.ok(syncAt >= 0 && errorAt > syncAt);
  upsertAgent(agent);
});

test("a reverted rotation receipt fails the exercise and names the transaction", async () => {
  upsertAgent(agent);
  const world = setupDeps(fakeAtlas());
  const { getGuardianVault } = await import("../src/deps.ts");
  const guardian = await getGuardianVault();
  const realRotate = guardian.rotateExecutor.bind(guardian);
  guardian.rotateExecutor = async (...args) => {
    const sent = await realRotate(...args);
    return { ...sent, status: "reverted" as const };
  };
  const { events, emit } = collect();
  await assert.rejects(
    runRecoveryExercise("atlas", emit, { propose: rotateProposal, buildPolicyContext: policyCtx }),
    /executor rotation reverted \(https:\/\/hashscan.io\/testnet\/transaction\//,
  );
  assert.equal(world.vaultState.executor, REPLACEMENT);
  assert.ok(!events.some((e) => e.step === "guardian.rotate" && e.status === "success"));
  assert.ok(!events.some((e) => e.step === "exercise.retired_key"));
  const reg = store.get<RegisteredAgent>("agent", "atlas");
  assert.equal(reg?.executionAccount, REPLACEMENT);
  upsertAgent(agent);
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

test("executor mismatch refuses before any spend", async () => {
  upsertAgent(agent);
  const calls = { send: 0, propose: 0, provision: 0 };
  const world = setupDeps(
    fakeAtlas({
      simulateAttackerWithdrawal: async () => {
        calls.send += 1;
        return tx("0xattack", "reverted");
      },
      provisionReplacementExecutor: async () => {
        calls.provision += 1;
        return { address: REPLACEMENT, fundingTx: tx("0xfund", "success") };
      },
    }),
  );
  world.vaultState = { ...world.vaultState, executor: REPLACEMENT };
  const { emit } = collect();
  const propose = async () => {
    calls.propose += 1;
    return rotateProposal();
  };
  await assert.rejects(
    runRecoveryExercise("atlas", emit, { propose, buildPolicyContext: policyCtx }),
    /not the registered executor/,
  );
  assert.deepEqual(calls, { send: 0, propose: 0, provision: 0 });
});

test("chain id other than 296 refuses before any spend", async () => {
  upsertAgent(agent);
  const calls = { send: 0, propose: 0, provision: 0 };
  setupDeps(
    fakeAtlas({
      simulateAttackerWithdrawal: async () => {
        calls.send += 1;
        return tx("0xattack", "reverted");
      },
      provisionReplacementExecutor: async () => {
        calls.provision += 1;
        return { address: REPLACEMENT, fundingTx: tx("0xfund", "success") };
      },
    }),
  );
  setExerciseChainProbeForTests(async () => ({ chainId: 1, executor: EXECUTOR }));
  const { emit } = collect();
  const propose = async () => {
    calls.propose += 1;
    return rotateProposal();
  };
  await assert.rejects(
    runRecoveryExercise("atlas", emit, { propose, buildPolicyContext: policyCtx }),
    /chainId 1/,
  );
  assert.deepEqual(calls, { send: 0, propose: 0, provision: 0 });
});

test("an agent that is not exercise-eligible is refused", async () => {
  upsertAgent({ ...agent, exerciseEligible: false });
  setupDeps(fakeAtlas());
  const { emit } = collect();
  await assert.rejects(
    runRecoveryExercise("atlas", emit, { propose: rotateProposal, buildPolicyContext: policyCtx }),
    /not registered as exercise-eligible/,
  );
  upsertAgent(agent);
});

test("an allowed restrict_execution decision in an exercise is recorded without freezing the shared vault", async () => {
  upsertAgent(agent);
  let frozen = 0;
  const world = setupDeps(fakeAtlas());
  setDepsForTests({
    readVaultState: async () => world.vaultState,
    guardianVault: {
      readState: async () => world.vaultState,
      freeze: async (vault, reason) => {
        frozen += 1;
        assert.equal(vault, VAULT);
        assert.match(reason, /restrict_execution/);
        return tx("0xfreeze", "success");
      },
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
    recoveryVerifier: { verify: async () => world.verifyResult },
    attestationService: {
      issue: async () => { throw new Error("should not attest"); },
      verify: async () => ({ attestationId: "a", verifiedAt: new Date().toISOString(), valid: true, checks: [] }),
    },
    customerAgent: () => fakeAtlas(),
  });
  const { events, emit } = collect();
  const restrictProposal = async () => ({
    proposal: {
      classification: "active_probe",
      severity: "high" as const,
      recommendedAction: "restrict_execution" as const,
      rationale: "freeze",
      confidence: 0.8,
    },
    model: "test-model",
    inputHash: "0xhash",
  });
  const r = await runRecoveryExercise("atlas", emit, { propose: restrictProposal, buildPolicyContext: policyCtx });
  assert.equal(frozen, 0, "an exercise must never freeze the shared exercise vault");
  assert.equal(r.attestationId, undefined);
  assert.ok(events.some((e) => e.step === "exercise.stop" && e.status === "warning"));
  assert.ok(!events.some((e) => e.step === "guardian.freeze"));
  assert.ok(!events.some((e) => e.step === "guardian.rotate"));
  const incident = store.get<SecurityIncident>("incident", r.incidentId);
  assert.equal(incident?.status, "escalated");
});

test("a second concurrent exercise for the same agent is refused", async () => {
  upsertAgent(agent);
  let releaseWithdrawal: (() => void) | undefined;
  const withdrawalStarted = new Promise<void>((resolve) => {
    setupDeps(
      fakeAtlas({
        simulateAttackerWithdrawal: () =>
          new Promise((resolveTx) => {
            releaseWithdrawal = () => resolveTx(tx("0xattack", "reverted"));
            resolve();
          }),
      }),
    );
  });
  const first = collect();
  const running = runRecoveryExercise("atlas", first.emit, { propose: rotateProposal, buildPolicyContext: policyCtx });
  await withdrawalStarted;
  const second = collect();
  await assert.rejects(runRecoveryExercise("atlas", second.emit), /already running/);
  releaseWithdrawal?.();
  await running;
});

test("policy rejection at action time stops before any rotation", async () => {
  upsertAgent(agent);
  setupDeps(fakeAtlas());
  const { emit } = collect();
  const rejectingCtx = async () => ({
    agent,
    vaultState: baseVaultState(),
    ourGuardian: GUARDIAN,
    isRevoked: async () => true, // replacement already revoked: must stop
    rotationsToday: 0,
    replacementAddress: REPLACEMENT,
  });
  const r = await runRecoveryExercise("atlas", emit, { propose: rotateProposal, buildPolicyContext: rejectingCtx });
  assert.equal(r.attestationId, undefined);
});

test("tests never reach the live input seller", async () => {
  const { getExternalInput } = await import("../src/deps.ts");
  setDepsForTests({});
  assert.equal(await getExternalInput(), undefined);
});
