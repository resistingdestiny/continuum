/**
 * Recovery exercise orchestration. Emits a timeline event for every step so the
 * dashboard can follow along. Every on-chain claim carries a real TxRef from a
 * receipt or mirror node read, produced by the dependency packages.
 */
import {
  canonicalJson,
  env,
  newId,
  nowIso,
  sha256Hex,
  store,
  type EmitFn,
  type RecoveryAttestation,
  type SecurityIncident,
  type TxRef,
} from "@continuum/shared";
import {
  getAttestationService,
  getCustomerAgent,
  getGuardianVault,
  getIdentity,
  getRecoveryVerifier,
} from "./deps.ts";
import { decide, buildDefaultPolicyContext, type ProposeFn } from "./decide.ts";
import { validateAction, type PolicyContext } from "./policy.ts";
import { signalToIncident, withEvidence } from "./monitor.ts";
import { assessAgent } from "./assess.ts";
import { acquireExerciseLock, releaseExerciseLock } from "./lock.ts";
import { requireAgent, syncAgentFromVault, upsertAgent } from "./registry.ts";
import { maybeIssuePqStatement, maybeRunTreasuryCycle } from "./post-rotation.ts";
import { readVaultState } from "./deps.ts";
import { assertExerciseReady } from "./vault-read.ts";

const PERMITTED_PAYMENT_TINYBARS = 10_000_000n; // 0.1 HBAR

function setIncidentStatus(incident: SecurityIncident, status: SecurityIncident["status"]): SecurityIncident {
  const next = { ...incident, status };
  store.put("incident", next.incidentId, next, next.agentId);
  return next;
}

export interface ExerciseHooks {
  /** Override the LLM proposer (tests). */
  propose?: ProposeFn;
  /** Override policy context construction (tests). */
  buildPolicyContext?: (
    agentId: string,
    replacementAddress?: string,
    excludeDecisionId?: string,
  ) => Promise<PolicyContext | import("@continuum/shared").PolicyValidationResult>;
}

export async function runRecoveryExercise(
  agentId: string,
  emit: EmitFn,
  hooks: ExerciseHooks = {},
): Promise<{ incidentId: string; decisionId: string; attestationId?: string }> {
  const token = acquireExerciseLock(agentId);
  try {
    return await runRecoveryExerciseLocked(agentId, emit, hooks);
  } finally {
    releaseExerciseLock(agentId, token);
  }
}

async function runRecoveryExerciseLocked(
  agentId: string,
  emit: EmitFn,
  hooks: ExerciseHooks,
): Promise<{ incidentId: string; decisionId: string; attestationId?: string }> {
  const agent = requireAgent(agentId);
  if (!agent.exerciseEligible) {
    emit({ step: "exercise.stop", title: `Agent ${agentId} is not registered as exercise-eligible`, status: "error" });
    throw new Error(`Agent ${agentId} is not registered as exercise-eligible`);
  }

  // Preconditions that can refuse the run, before any spend: the simulation
  // transaction, the model call, and provisioning a replacement key all come later.
  // Chain id is read from the RPC (eth_chainId must be 296). VaultState.network is a constant.
  try {
    await assertExerciseReady(agent.treasuryAddress, agent.executionAccount);
  } catch (e) {
    const title = (e as Error).message;
    emit({ step: "exercise.stop", title, status: "error" });
    throw e;
  }

  // 1. Assess: captures the treasury balance before anything happens.
  const posture = await assessAgent(agentId, emit);
  const balanceBefore = BigInt(posture.vault?.balance ?? "0");
  const previousExecutor = agent.executionAccount;
  const detectedAt = Date.now();

  // 2. Controlled compromise: leak report + real reverted attacker withdrawal.
  emit({ step: "exercise.leak", title: `Harness marks executor ${previousExecutor} as leaked`, status: "running" });
  const atlas = await getCustomerAgent(agentId);
  const attackerTx = await atlas.simulateAttackerWithdrawal(previousExecutor);
  emit({
    step: "exercise.attack",
    title: "Leaked key attempted a non-permitted withdrawal; the vault rejected it",
    status: "warning",
    txRef: attackerTx,
  });

  // 3. Monitor: harness leak report, corroborated by the reverted withdrawal.
  let incident = await signalToIncident(
    {
      kind: "leak_report",
      agentId,
      leakedCredential: previousExecutor,
      reporter: "exercise-harness",
      detail: `Controlled exercise: executor ${previousExecutor} marked as leaked.`,
      corroboratingTx: attackerTx,
    },
    { exercise: true },
  );
  incident = withEvidence(incident, [
    {
      kind: "failed_transaction",
      source: "exercise-harness",
      observedAt: nowIso(),
      summary: `Attacker withdrawal with the leaked key reverted (${attackerTx.id}).`,
      txRef: attackerTx,
    },
  ]);
  store.put("incident", incident.incidentId, incident, agentId);
  incident = setIncidentStatus(incident, "assessing");
  emit({ step: "monitor.incident", title: `Incident ${incident.incidentId}: credential compromise reported`, status: "warning" });

  // 4. Decide (LLM proposes, policy disposes).
  const decision = await decide(incident, posture, { emit, propose: hooks.propose, buildPolicyContext: hooks.buildPolicyContext });
  incident = setIncidentStatus(incident, "decided");

  // 5. An approved restrict_execution freezes the vault. Anything else that is
  // not an approved rotation is a valid terminal outcome with no signer use.
  if (decision.recommendedAction === "restrict_execution") {
    if (!decision.policyValidationResult.allowed) {
      emit({
        step: "exercise.stop",
        title: `Policy rejected freeze: ${decision.policyValidationResult.rejectedReason ?? "unknown"}.`,
        status: "warning",
      });
      setIncidentStatus(incident, "escalated");
      return { incidentId: incident.incidentId, decisionId: decision.decisionId };
    }
    if (incident.exercise) {
      // A controlled exercise tests rotation on a shared exercise vault. Freezing it would block every
      // later exercise until the agent's cold recovery key unfreezes it, so the exercise records the
      // decision and stops; a real incident executes the freeze below.
      emit({
        step: "exercise.stop",
        title: "Decision was to restrict execution; the exercise records it without freezing the exercise vault.",
        status: "warning",
      });
      setIncidentStatus(incident, "escalated");
      return { incidentId: incident.incidentId, decisionId: decision.decisionId };
    }
    return executeRestrict(agent, incident, decision.decisionId, emit);
  }
  if (decision.recommendedAction !== "rotate_credentials" || !decision.policyValidationResult.allowed) {
    const reason =
      decision.recommendedAction !== "rotate_credentials"
        ? `Decision was ${decision.recommendedAction}; no rotation performed.`
        : `Policy rejected rotation: ${decision.policyValidationResult.rejectedReason ?? "unknown"}.`;
    emit({ step: "exercise.stop", title: reason, status: "info" });
    setIncidentStatus(incident, "resolved");
    return { incidentId: incident.incidentId, decisionId: decision.decisionId };
  }

  incident = setIncidentStatus(incident, "responding");
  let rotationTx: TxRef | undefined;
  // Set just before the rotation call. A throw during the receipt wait still means the
  // transaction may have landed, so the catch syncs the registry from this agent's vault.
  let rotationSent = false;
  try {
    // 6. Atlas generates the replacement key; Continuum only sees the address.
    emit({ step: "exercise.provision", title: "Atlas provisions a fresh replacement executor key", status: "running" });
    const replacement = await atlas.provisionReplacementExecutor();
    emit({ step: "exercise.provision", title: `Replacement executor ${replacement.address} provisioned by Atlas`, status: "success", txRef: replacement.fundingTx });

    // Decision-time policy deferred the replacement checks; re-validate now
    // against the concrete address with a fresh vault read before any signer acts.
    // This run's own allowed decision is already stored: leave it out of today's count.
    const ctxOrRejection = await (hooks.buildPolicyContext ?? buildDefaultPolicyContext)(
      agentId,
      replacement.address as `0x${string}`,
      decision.decisionId,
    );
    const revalidation =
      "agent" in ctxOrRejection
        ? await validateAction("rotate_credentials", ctxOrRejection)
        : ctxOrRejection;
    if (!revalidation.allowed) {
      emit({ step: "policy.revalidate", title: `Policy rejected the concrete rotation: ${revalidation.rejectedReason ?? "unknown"}`, status: "error" });
      setIncidentStatus(incident, "escalated");
      return { incidentId: incident.incidentId, decisionId: decision.decisionId };
    }
    emit({ step: "policy.revalidate", title: "Policy approved the concrete replacement key", status: "success" });

    // 7. Guardian rotates atomically (revoke old + authorise new, same limits).
    // Re-read immediately before the signer: a concurrent change must not rotate twice.
    const live = await readVaultState(agent.treasuryAddress);
    if (live.executor.toLowerCase() !== previousExecutor.toLowerCase()) {
      throw new Error(
        `vault executor is ${live.executor}, not ${previousExecutor} that this exercise started from; not rotating again (sync the agent from the vault first)`,
      );
    }
    emit({ step: "guardian.rotate", title: "Guardian rotates the executor on the vault", status: "running" });
    const guardian = await getGuardianVault();
    rotationSent = true;
    rotationTx = await guardian.rotateExecutor(
      agent.treasuryAddress,
      replacement.address,
      `Continuum recovery exercise ${incident.incidentId}`,
    );
    if (rotationTx.status === "reverted") {
      throw new Error(`executor rotation reverted (${rotationTx.url})`);
    }
    if (rotationTx.status !== "success") {
      throw new Error(`executor rotation did not succeed (${rotationTx.status}; ${rotationTx.url})`);
    }
    emit({ step: "guardian.rotate", title: `Executor rotated: ${previousExecutor} replaced by ${replacement.address}`, status: "success", txRef: rotationTx });

    // 8. Atlas switches to the new key.
    atlas.activateExecutor(replacement.address);

    // 9. Old key must now be rejected.
    emit({ step: "exercise.retired_key", title: "Retired key attempts a vault call (must revert)", status: "running" });
    const rejectedTx = await atlas.attemptWithRetiredKey(previousExecutor);
    const oldRejected = rejectedTx.status === "reverted";
    emit({
      step: "exercise.retired_key",
      title: oldRejected ? "Vault rejected the retired key" : "Retired key was NOT rejected; exercise fails",
      status: oldRejected ? "success" : "error",
      txRef: rejectedTx,
    });
    if (!oldRejected) throw new Error("retired key was still accepted by the vault");

    // 10. New key performs a permitted payment (0.1 HBAR).
    emit({ step: "exercise.permitted_payment", title: "New executor performs a permitted payment (0.1 HBAR)", status: "running" });
    const permittedTx = await atlas.performPermittedPayment(PERMITTED_PAYMENT_TINYBARS);
    const paymentOk = permittedTx.status === "success";
    emit({
      step: "exercise.permitted_payment",
      title: paymentOk ? "Permitted payment succeeded under the new key" : "Permitted payment failed; exercise fails",
      status: paymentOk ? "success" : "error",
      txRef: permittedTx,
    });
    if (!paymentOk) throw new Error("permitted payment with the new executor failed");

    // 10b. Treasury: one DeFi cycle under a "recovering" posture (non-fatal).
    await maybeRunTreasuryCycle({ agentId, vault: agent.treasuryAddress, postureSummary: posture.summary, emit });

    // 11. ENS records point at the new executor.
    emit({ step: "ens.update", title: `Updating ENS records on ${agent.ensName}`, status: "running" });
    const identity = await getIdentity();
    const ensTx = await identity.setExecutionRecords(agent.ensName, {
      executionAccount: replacement.address,
      credentialVersion: agent.credentialVersion + 1,
      status: "protected",
    });
    emit({ step: "ens.update", title: "ENS execution record now names the new executor", status: "success", txRef: ensTx });

    // Registry follows the chain: the new executor is now the agent's execution account.
    const newCredentialVersion = agent.credentialVersion + 1;
    upsertAgent({ ...agent, executionAccount: replacement.address, credentialVersion: newCredentialVersion });

    // 11b. PQ credential statement for the new executor, hashes to HCS (non-fatal).
    const pq = await maybeIssuePqStatement({
      agentId,
      ensName: agent.ensName,
      vault: agent.treasuryAddress,
      executionAccount: replacement.address,
      credentialVersion: newCredentialVersion,
      revokes: [previousExecutor],
      emit,
    });

    // 12. Independent verification (the verifier re-reads the chain itself).
    incident = setIncidentStatus(incident, "verifying");
    emit({ step: "verify", title: "Independent verifier re-checks the chain", status: "running" });
    const verifier = await getRecoveryVerifier();
    const verification = await verifier.verify({
      agentId,
      ensName: agent.ensName,
      vault: agent.treasuryAddress,
      previousExecutor,
      replacementExecutor: replacement.address,
      revocationTx: rotationTx, // rotateExecutor revokes and authorises atomically
      rotationTx,
      rejectedOldAuthorityTx: rejectedTx,
      permittedActionTx: permittedTx,
      treasuryBalanceBefore: balanceBefore,
      permittedOutflows: PERMITTED_PAYMENT_TINYBARS,
      ensUpdateTx: ensTx,
      attackTx: attackerTx,
      pqStatement: pq.statement,
    });
    // A skipped check did not run; it is not a failure and must not be listed as one.
    const namedChecks = verification.checks as { name: string; passed: boolean; status?: "pass" | "fail" | "skip"; detail: string }[];
    const failedChecks = namedChecks.filter((c) => c.status === "fail" || (!c.passed && c.status !== "skip")).map((c) => c.name);
    const skippedChecks = namedChecks.filter((c) => c.status === "skip").map((c) => c.name);
    const outcomeText = (verification as { outcome?: string }).outcome;
    let verifyTitle: string;
    let verifyStatus: "success" | "warning" | "error";
    if (namedChecks.length === 0) {
      // The verifier produced nothing: that is a failure, never a quiet pass.
      verifyTitle = "Verification failed: no checks";
      verifyStatus = "error";
    } else if (failedChecks.length > 0) {
      verifyTitle = `Verification failed: ${failedChecks.join(", ")}${skippedChecks.length ? `; skipped: ${skippedChecks.join(", ")}` : ""}`;
      verifyStatus = "error";
    } else if (verification.passed) {
      verifyTitle = `Verification passed${skippedChecks.length ? `; skipped: ${skippedChecks.join(", ")}` : ""}`;
      verifyStatus = "success";
    } else {
      verifyTitle = outcomeText ?? `Verification did not pass; skipped: ${skippedChecks.join(", ") || "unknown"}`;
      verifyStatus = "warning";
    }
    emit({
      step: "verify",
      title: verifyTitle,
      status: verifyStatus,
      data: { checks: verification.checks },
    });

    // 13. Attestation.
    emit({ step: "attest", title: "Issuing recovery attestation", status: "running" });
    const attestationService = await getAttestationService();
    let postRecoveryConfigurationHash: string | undefined;
    try {
      const after = await readVaultState(agent.treasuryAddress);
      postRecoveryConfigurationHash = sha256Hex(canonicalJson({ vault: after, policy: agent.policy }));
    } catch (e) {
      emit({ step: "attest", title: `Post-recovery configuration not read: ${(e as Error).message}`, status: "warning" });
    }
    const draft: Omit<RecoveryAttestation, "evidenceHash" | "signature" | "hcsReference" | "issuer"> = {
      attestationId: newId("att"),
      agentId,
      incidentId: incident.incidentId,
      testScenario: "controlled_executor_key_compromise",
      configurationHash: sha256Hex(canonicalJson({ vault: posture.vault, policy: agent.policy })),
      vault: agent.treasuryAddress,
      postRecoveryConfigurationHash,
      previousExecutionAccount: previousExecutor,
      replacementExecutionAccount: replacement.address,
      revocationTransaction: rotationTx,
      replacementTransaction: rotationTx,
      verificationTransaction: permittedTx,
      rejectedOldAuthorityTransaction: rejectedTx,
      attackTransaction: attackerTx,
      ensUpdateTransaction: ensTx,
      treasuryBalanceBefore: balanceBefore.toString(),
      treasuryBalanceAfter: verification.treasuryBalanceAfter.toString(),
      recoveryDurationMs: Date.now() - detectedAt,
      identityContinuityVerified: verification.identityContinuityVerified,
      testResult: verification.passed ? "passed" : "failed",
      checks: verification.checks,
      pqStatement:
        pq.statementHash && pq.publicKeyHash
          ? {
              statementHash: pq.statementHash,
              publicKeyHash: pq.publicKeyHash,
              url: `${env.publicApiBase()}/api/pq/statements/${pq.statementHash}`,
              hcsUrl: pq.publishTxRef?.url,
              selfSignatureValid: pq.selfSignatureValid ?? false,
              matchesRotation: verification.pqMatchesRotation ?? false,
            }
          : undefined,
      issuedAt: nowIso(),
      expiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
      limitations: [
        "Exercise performed on Hedera testnet with a controlled, consented key compromise.",
        "Revocation and rotation are a single atomic rotateExecutor transaction.",
        "Covers executor key compromise only; recovery authority and guardian compromise are out of scope.",
        "Covers the vault named in this attestation; other vaults the same key may control are not checked.",
        "In this demo the harness plays the customer agent (Atlas) and signs its executor transactions from Atlas's keystore on the same host as Continuum.",
        "The post-quantum statement is an experiment: its signature and fields are checked, but its key is not anchored on chain or in ENS, so it is not part of the result.",
      ],
    };
    const attestation = await attestationService.issue(draft);
    store.put("attestation", attestation.attestationId, attestation, agentId);
    emit({
      step: "attest",
      title: `Attestation ${attestation.attestationId} issued`,
      status: "success",
      txRef: attestation.hcsReference ? hcsRefAsTxRef(attestation.hcsReference) : undefined,
    });

    // 14. ENS attestation pointer: a customer reading ENS finds the proof. Non-fatal.
    try {
      const attestationRef = `${env.publicApiBase()}/api/attestations/${attestation.attestationId}`;
      const ensAttTx = await identity.setExecutionRecords(agent.ensName, {
        executionAccount: replacement.address,
        credentialVersion: newCredentialVersion,
        attestationRef,
        status: "protected",
      });
      emit({ step: "ens.attestation", title: "ENS now points at the recovery attestation", status: "success", txRef: ensAttTx });
    } catch (e) {
      emit({ step: "ens.attestation", title: `ENS attestation pointer skipped: ${(e as Error).message}`, status: "warning" });
    }

    // 15. Post-recovery assessment. Registry syncs from the vault first so ENS,
    // registry and chain agree before the findings are computed.
    const finalStatus: SecurityIncident["status"] = verification.passed ? "resolved" : "escalated";
    try {
      await syncAgentFromVault(agentId);
      const after = await assessAgent(agentId, emit);
      emit({
        step: "assess.after",
        title: `Posture after recovery: score ${after.score}/100 (${after.status})`,
        status: "info",
      });
    } catch (e) {
      emit({ step: "assess.after", title: `Post-recovery assessment skipped: ${(e as Error).message}`, status: "warning" });
    }

    setIncidentStatus(incident, finalStatus);
    return { incidentId: incident.incidentId, decisionId: decision.decisionId, attestationId: attestation.attestationId };
  } catch (e) {
    setIncidentStatus(incident, "failed");
    // Sync before the error event. The last event is what a replay treats as still running,
    // and the registry must follow the vault once a rotation was sent.
    if (rotationSent) {
      try {
        const synced = await syncAgentFromVault(agentId);
        emit({
          step: "registry.sync",
          title: `Registry now follows the vault executor ${synced.executionAccount}`,
          status: "warning",
        });
      } catch (syncErr) {
        emit({ step: "registry.sync", title: `Registry sync skipped: ${(syncErr as Error).message}`, status: "warning" });
      }
    }
    emit({ step: "exercise.error", title: `Recovery exercise failed: ${(e as Error).message}`, status: "error" });
    throw e;
  }
}

/** Policy-gated freeze. The decision records vault.freeze; this is the call that uses it. */
async function executeRestrict(
  agent: ReturnType<typeof requireAgent>,
  incident: SecurityIncident,
  decisionId: string,
  emit: EmitFn,
): Promise<{ incidentId: string; decisionId: string }> {
  incident = setIncidentStatus(incident, "responding");
  emit({ step: "guardian.freeze", title: "Guardian freezes the vault to restrict execution", status: "running" });
  try {
    const guardian = await getGuardianVault();
    const freezeTx = await guardian.freeze(agent.treasuryAddress, `Continuum restrict_execution ${incident.incidentId}`);
    if (freezeTx.status !== "success") throw new Error(`freeze transaction status ${freezeTx.status}`);
    emit({
      step: "guardian.freeze",
      title: "Vault frozen; executor payments are blocked until the recovery authority unfreezes it",
      status: "success",
      txRef: freezeTx,
    });
    setIncidentStatus(incident, "resolved");
    return { incidentId: incident.incidentId, decisionId };
  } catch (e) {
    setIncidentStatus(incident, "failed");
    emit({ step: "guardian.freeze", title: `Freeze failed: ${(e as Error).message}`, status: "error" });
    throw e;
  }
}

function hcsRefAsTxRef(ref: NonNullable<RecoveryAttestation["hcsReference"]>): TxRef {
  return {
    network: "hedera-testnet",
    id: `${ref.topicId}#${ref.sequenceNumber}`,
    url: ref.url,
    status: "success",
    consensusTimestamp: ref.consensusTimestamp,
    description: "HCS attestation message",
  };
}
