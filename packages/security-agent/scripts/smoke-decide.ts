/**
 * Smoke: run decide() + policy on a sample incident with the REAL configured LLM
 * (env LLM_BASE_URL / LLM_API_KEY / LLM_MODEL). No on-chain writes.
 *
 *   pnpm exec tsx packages/security-agent/scripts/smoke-decide.ts
 *
 * Run twice internally: once against the default policy context (which fails
 * closed while dependencies are not integrated), once against a synthetic but
 * fully-specified policy context to show what an approved rotation looks like.
 */
import { nowIso, type EvmAddress, type SecurityIncident, type SecurityPosture } from "@continuum/shared";
import { decide } from "../src/decide.ts";
import { registerAtlasFromEnv } from "../src/registry.ts";
import { readVaultState } from "../src/deps.ts";

// When the Atlas vault is deployed, register it so run 1 uses the real
// registry, a real vault read and a real on-chain isRevoked check.
const registered = await registerAtlasFromEnv().catch(() => null);

const EXECUTOR = (registered?.executionAccount ?? "0x2222222222222222222222222222222222222222") as EvmAddress;
const VAULT = (registered?.treasuryAddress ?? "0x4444444444444444444444444444444444444444") as EvmAddress;

const incident: SecurityIncident = {
  incidentId: "inc_smoke",
  agentId: "atlas",
  incidentType: "credential_compromise",
  observedAt: nowIso(),
  evidence: [
    { kind: "leak_report", source: "exercise-harness", observedAt: nowIso(), summary: `Executor ${EXECUTOR} marked as leaked by the exercise harness.` },
    {
      kind: "failed_transaction",
      source: "hedera-mirror-node",
      observedAt: nowIso(),
      summary: "Leaked key attempted a withdrawal to a non-allowlisted address; the vault reverted the call.",
      txRef: { network: "hedera-testnet", id: "0xexample", url: "https://hashscan.io/testnet/transaction/0xexample", status: "reverted" },
    },
  ],
  severity: "critical",
  affectedCredentials: [EXECUTOR],
  status: "detected",
  exercise: true,
};

const posture: SecurityPosture = {
  agentId: "atlas",
  ensName: "atlas.continuum.eth",
  assessedAt: nowIso(),
  score: 70,
  status: "at_risk",
  findings: [
    { id: "executor_set", severity: "low", title: "Executor is authorised", detail: `Executor ${EXECUTOR}`, passed: true },
    { id: "recent_failed_executor_txs", severity: "high", title: "1 recent failed executor transaction", detail: "Rejected payment to unknown recipient.", passed: false },
  ],
  summary: "Score 70/100. 1 issue found.",
  vault: {
    address: VAULT,
    network: "hedera-testnet",
    balance: "900000000",
    executor: EXECUTOR,
    guardian: "0x1111111111111111111111111111111111111111" as EvmAddress,
    recoveryAuthority: "0x3333333333333333333333333333333333333333" as EvmAddress,
    credentialVersion: 1,
    frozen: false,
    perTxLimit: "10000000",
    dailyLimit: "100000000",
    spentToday: "0",
    allowlistedRecipients: ["0x6666666666666666666666666666666666666666" as EvmAddress],
    readAt: nowIso(),
  },
};

if (registered) {
  // Real vault state for the posture the model sees.
  const realVault = await readVaultState(VAULT).catch(() => undefined);
  if (realVault) posture.vault = realVault;
}

console.log(`== 1. decide with default policy context (${registered ? "real registry + real vault reads" : "fails closed until Atlas is deployed"}) ==`);
const d1 = await decide(incident, posture);
console.log(JSON.stringify(d1, null, 2));

console.log("\n== 2. same LLM proposal against a fully specified policy context ==");
const d2 = await decide(incident, posture, {
  buildPolicyContext: async () => ({
    agent: {
      agentId: "atlas",
      ensName: posture.ensName,
      treasuryAddress: VAULT,
      executionAccount: EXECUTOR,
      identityController: "0x3333333333333333333333333333333333333333" as EvmAddress,
      network: "hedera-testnet",
      credentialVersion: 1,
      exerciseEligible: true,
      policy: { allowedActions: ["monitor", "restrict_execution", "rotate_credentials", "require_approval"], maxRotationsPerDay: 3 },
    },
    vaultState: posture.vault!,
    ourGuardian: posture.vault!.guardian,
    isRevoked: async () => false,
    rotationsToday: 0,
    replacementAddress: "0x5555555555555555555555555555555555555555" as EvmAddress,
  }),
});
console.log(JSON.stringify(d2, null, 2));

if (d1.model === "deterministic-fallback") {
  console.log("\nNOTE: model was deterministic-fallback (LLM key missing, timeout, or bad JSON).");
} else {
  console.log(`\nReal LLM responded via model ${d1.model}.`);
}
