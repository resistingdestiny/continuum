/**
 * Continuum security agent. The API's job runner calls securityAgent.assess and
 * securityAgent.runRecoveryExercise; assessAccount is the standalone paid
 * product for accounts without a Continuum vault.
 */
import type { SecurityAgent } from "@continuum/shared";
import { assessAgent } from "./assess.ts";
import { decide } from "./decide.ts";
import { runRecoveryExercise } from "./exercise.ts";

export const securityAgent: SecurityAgent = {
  assess: (agentId, emit) => assessAgent(agentId, emit),
  decide: (incident, posture) => decide(incident, posture),
  runRecoveryExercise: (agentId, emit) => runRecoveryExercise(agentId, emit),
};

export { assessAccount, assessAgent, type AccountAssessmentTarget } from "./assess.ts";
export { decide, proposeWithLlm, buildEvidenceBundle } from "./decide.ts";
export { signalToIncident, withEvidence, type RawSignal } from "./monitor.ts";
export { validateAction, countRotationsToday, type PolicyContext } from "./policy.ts";
export { getAgent, listAgents, registerAtlasFromEnv, requireAgent, upsertAgent, type RegisteredAgent, type AgentPolicy } from "./registry.ts";
export { setDepsForTests, readVaultState, getExternalInput } from "./deps.ts";
export { acquireExerciseLock, exerciseLockHeld, releaseExerciseLocksFor, releaseExerciseLock } from "./lock.ts";
export { assertExerciseReady, setExerciseChainProbeForTests } from "./vault-read.ts";
