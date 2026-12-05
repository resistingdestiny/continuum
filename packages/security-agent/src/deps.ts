/**
 * Thin adapter to sibling workstream packages. Every import of another Continuum
 * package goes through here so integration stays a one-file change. Until the real
 * implementations land on origin/main the getters throw a clear, actionable error.
 * Tests can inject fakes via setDepsForTests().
 */
import { env, type EvmAddress, type VaultState } from "@continuum/shared";
import type {
  AttestationService,
  CustomerAgent,
  ExternalInputPurchase,
  GuardianVaultClient,
  IdentityService,
  RecoveryVerifier,
} from "@continuum/shared";

export interface Deps {
  guardianVault: GuardianVaultClient;
  identity: IdentityService;
  recoveryVerifier: RecoveryVerifier;
  attestationService: AttestationService;
  /** Atlas, the protected demo agent. Keyed by agentId when several exist. */
  customerAgent: (agentId: string) => CustomerAgent;
  /** Optional autonomous input purchase (x402 expense). */
  externalInput?: ExternalInputPurchase;
  /** Override the fresh vault-state read (tests). */
  readVaultState?: (vault: EvmAddress) => Promise<VaultState>;
}

let overrides: Partial<Deps> = {};
/** Set once a test installs fakes: from then on nothing may spend real money by default. */
let testMode = false;

/** Test hook: replace any dependency with a fake. Pass {} to reset. */
export function setDepsForTests(partial: Partial<Deps>): void {
  overrides = partial;
  testMode = true;
}

function missing(pkg: string, what: string): Error {
  return new Error(
    `${pkg} has not landed yet (missing ${what}). Integrate it in packages/security-agent/src/deps.ts.`,
  );
}

async function loadGuardianVault(): Promise<GuardianVaultClient> {
  const mod = (await import("@continuum/contracts")) as Record<string, unknown>;
  const ready = mod.guardianVault as GuardianVaultClient | undefined;
  if (ready && typeof ready.readState === "function") return ready;
  const factory = mod.createGuardianClient as ((pkHex: string) => GuardianVaultClient) | undefined;
  if (factory) return factory(env.req("CONTINUUM_GUARDIAN_KEY"));
  throw missing("@continuum/contracts", "guardianVault client or createGuardianClient");
}

export async function getGuardianVault(): Promise<GuardianVaultClient> {
  return overrides.guardianVault ?? loadGuardianVault();
}

/** Fresh on-chain vault state. Read-only; never cached across decisions. */
export async function readVaultState(vault: EvmAddress): Promise<VaultState> {
  if (overrides.readVaultState) return overrides.readVaultState(vault);
  const mod = (await import("@continuum/contracts")) as Record<string, unknown>;
  const reader = mod.readVaultState as ((v: EvmAddress) => Promise<VaultState>) | undefined;
  if (reader) return reader(vault);
  const client = await getGuardianVault();
  return client.readState(vault);
}

export async function getIdentity(): Promise<IdentityService> {
  if (overrides.identity) return overrides.identity;
  const mod = (await import("@continuum/identity")) as Record<string, unknown>;
  const identity = (mod.identity ?? mod.identityService) as IdentityService | undefined;
  if (!identity || typeof identity.resolve !== "function") throw missing("@continuum/identity", "identity service");
  return identity;
}

export async function getRecoveryVerifier(): Promise<RecoveryVerifier> {
  if (overrides.recoveryVerifier) return overrides.recoveryVerifier;
  const mod = (await import("@continuum/recovery")) as Record<string, unknown>;
  const v = mod.recoveryVerifier as RecoveryVerifier | undefined;
  if (!v || typeof v.verify !== "function") throw missing("@continuum/recovery", "recoveryVerifier");
  return v;
}

export async function getAttestationService(): Promise<AttestationService> {
  if (overrides.attestationService) return overrides.attestationService;
  const mod = (await import("@continuum/recovery")) as Record<string, unknown>;
  const a = mod.attestationService as AttestationService | undefined;
  if (!a || typeof a.issue !== "function") throw missing("@continuum/recovery", "attestationService");
  return a;
}

export async function getCustomerAgent(agentId: string): Promise<CustomerAgent> {
  if (overrides.customerAgent) return overrides.customerAgent(agentId);
  const mod = (await import("@continuum/customer-agent")) as Record<string, unknown>;
  const byId = mod.customerAgentFor as ((id: string) => CustomerAgent) | undefined;
  if (byId) return byId(agentId);
  const single = (mod.customerAgent ?? mod.atlas) as CustomerAgent | undefined;
  if (single && single.agentId === agentId) return single;
  throw missing("@continuum/customer-agent", `customerAgent for ${agentId}`);
}

/** Optional: present only when the payments workstream exposes externalInput. */
export async function getExternalInput(): Promise<ExternalInputPurchase | undefined> {
  if (overrides.externalInput) return overrides.externalInput;
  // Buying from the live seller spends the business account. Require an explicit opt-in.
  // testMode stays as a second guard so a test that set the flag still cannot buy.
  const optedIn = env.opt("CONTINUUM_LIVE_INPUTS") === "1";
  if (!optedIn || testMode || process.env.NODE_TEST_CONTEXT) return undefined;
  try {
    const mod = (await import("@continuum/payments")) as Record<string, unknown>;
    const ready = mod.externalInput as ExternalInputPurchase | undefined;
    if (ready && typeof ready.buy === "function") return ready;
    const factory = mod.createExternalInput as (() => ExternalInputPurchase) | undefined;
    const made = factory?.();
    return made && typeof made.buy === "function" ? made : undefined;
  } catch {
    return undefined;
  }
}

/** Continuum's guardian EVM address (freeze/revoke/rotate only). */
export function ourGuardianAddress(): EvmAddress {
  return env.req("CONTINUUM_GUARDIAN_ADDRESS") as EvmAddress;
}
