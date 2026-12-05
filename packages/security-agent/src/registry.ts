/**
 * Registry of protected agents. An agent is a store doc of kind "agent":
 * AgentIdentity plus exercise eligibility and the subscribed policy the
 * deterministic policy checker enforces before any signer is touched.
 */
import {
  env,
  store,
  type AgentIdentity,
  type EvmAddress,
  type RecommendedAction,
} from "@continuum/shared";
import { readVaultState } from "./deps.ts";

export interface AgentPolicy {
  allowedActions: RecommendedAction[];
  maxRotationsPerDay: number;
}

export interface RegisteredAgent extends AgentIdentity {
  exerciseEligible: boolean;
  policy: AgentPolicy;
}

const ALL_ACTIONS: RecommendedAction[] = [
  "monitor",
  "restrict_execution",
  "rotate_credentials",
  "require_approval",
];

export const DEFAULT_POLICY: AgentPolicy = {
  allowedActions: ALL_ACTIONS,
  maxRotationsPerDay: Number(env.opt("ATLAS_MAX_ROTATIONS_PER_DAY") ?? 3),
};

export function getAgent(agentId: string): RegisteredAgent | undefined {
  return store.get<RegisteredAgent>("agent", agentId);
}

export function requireAgent(agentId: string): RegisteredAgent {
  const a = getAgent(agentId);
  if (!a) throw new Error(`Agent ${agentId} is not registered (no "agent" doc in store)`);
  return a;
}

export function listAgents(): RegisteredAgent[] {
  return store.list<RegisteredAgent>("agent");
}

/** Sync the registry entry with the vault's on-chain executor and credential version. */
export async function syncAgentFromVault(agentId: string): Promise<RegisteredAgent> {
  const agent = requireAgent(agentId);
  const state = await readVaultState(agent.treasuryAddress);
  return upsertAgent({ ...agent, executionAccount: state.executor, credentialVersion: state.credentialVersion });
}

export function upsertAgent(agent: RegisteredAgent): RegisteredAgent {
  return store.put("agent", agent.agentId, agent, agent.agentId);
}

/**
 * Register (or refresh) the Atlas demo agent from env. Returns null when the
 * env is not filled in yet (ATLAS_ENS_NAME / ATLAS_VAULT_ADDRESS), so callers
 * can boot before the contracts workstream has deployed.
 * The executor and credential version are read from the vault itself. If that
 * read fails, the agent is registered not exercise-eligible so a stale env
 * executor can never be the target of a recovery exercise.
 */
export async function registerAtlasFromEnv(): Promise<RegisteredAgent | null> {
  const vault = env.opt("ATLAS_VAULT_ADDRESS") as EvmAddress | undefined;
  if (!vault) return null;
  // ENS may still be pending; register anyway so vault-side assessment works.
  const ensName = env.opt("ATLAS_ENS_NAME") ?? "atlas (ens pending)";

  let executionAccount = env.opt("ATLAS_EXECUTOR_ADDRESS") as EvmAddress | undefined;
  let credentialVersion = 0;
  let vaultReadable = false;
  try {
    const state = await readVaultState(vault);
    executionAccount = state.executor;
    credentialVersion = state.credentialVersion;
    vaultReadable = true;
  } catch {
    // Vault unreadable: keep any env executor only so the row exists, and
    // refuse exercises until a later refresh can read the chain.
  }
  if (!executionAccount) throw new Error("ATLAS_EXECUTOR_ADDRESS missing and vault state unavailable");

  const agent: RegisteredAgent = {
    agentId: "atlas",
    ensName,
    treasuryAddress: vault,
    executionAccount,
    identityController: env.req("ATLAS_ENS_CONTROLLER_ADDRESS") as EvmAddress,
    network: "hedera-testnet",
    credentialVersion,
    exerciseEligible: vaultReadable,
    policy: DEFAULT_POLICY,
  };
  return upsertAgent(agent);
}
