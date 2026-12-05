/**
 * The re-validation after provisioning must not count the run's own allowed decision:
 * with maxRotationsPerDay 1, the first rotation of the day must still be allowed.
 */
import test from "node:test";
import assert from "node:assert/strict";

process.env.CONTINUUM_DB = `/tmp/continuum-rotation-count-test-${process.pid}.db`;
// Continuum's public guardian address, so the test runs in a clean checkout without .env.
process.env.CONTINUUM_GUARDIAN_ADDRESS = "0x17db64b032fC5371bb09ef5B1b76eE288f9B0CCB";

import { store, nowIso, type EvmAddress, type VaultState } from "@continuum/shared";
import { ourGuardianAddress, setDepsForTests } from "../src/deps.ts";
import { upsertAgent, type RegisteredAgent } from "../src/registry.ts";
import { buildDefaultPolicyContext } from "../src/decide.ts";

const VAULT = "0x4444444444444444444444444444444444444444" as EvmAddress;
const EXECUTOR = "0x2222222222222222222222222222222222222222" as EvmAddress;
const REPLACEMENT = "0x5555555555555555555555555555555555555555" as EvmAddress;

const agent: RegisteredAgent = {
  agentId: "solo",
  ensName: "solo.test",
  treasuryAddress: VAULT,
  executionAccount: EXECUTOR,
  identityController: "0x3333333333333333333333333333333333333333" as EvmAddress,
  network: "hedera-testnet",
  credentialVersion: 1,
  exerciseEligible: true,
  policy: { allowedActions: ["rotate_credentials"], maxRotationsPerDay: 1 },
};

const vault: VaultState = {
  address: VAULT,
  network: "hedera-testnet",
  balance: "1000000000",
  executor: EXECUTOR,
  guardian: ourGuardianAddress(),
  recoveryAuthority: "0x3333333333333333333333333333333333333333" as EvmAddress,
  credentialVersion: 1,
  frozen: false,
  perTxLimit: "10000000",
  dailyLimit: "100000000",
  spentToday: "0",
  allowlistedRecipients: [],
  readAt: nowIso(),
};

function storeAllowedRotation(decisionId: string): void {
  store.put(
    "decision",
    decisionId,
    {
      decisionId,
      agentId: agent.agentId,
      recommendedAction: "rotate_credentials",
      policyValidationResult: { allowed: true, checks: [] },
      decisionTimestamp: nowIso(),
    },
    agent.agentId,
  );
}

test("the run's own decision is left out of the re-validation count", async () => {
  upsertAgent(agent);
  setDepsForTests({ readVaultState: async () => vault });
  storeAllowedRotation("dec_this_run");

  const mine = await buildDefaultPolicyContext(agent.agentId, REPLACEMENT, "dec_this_run");
  assert.ok("agent" in mine);
  // With maxRotationsPerDay 1 the policy allows only while rotationsToday < 1.
  assert.equal(mine.rotationsToday, 0);
  assert.ok(mine.rotationsToday < mine.agent.policy.maxRotationsPerDay);

  // Without the exclusion the same run would be refused by its own decision.
  const counted = await buildDefaultPolicyContext(agent.agentId, REPLACEMENT);
  assert.ok("agent" in counted);
  assert.equal(counted.rotationsToday, 1);

  // Another run's decision still counts.
  storeAllowedRotation("dec_other_run");
  const second = await buildDefaultPolicyContext(agent.agentId, REPLACEMENT, "dec_this_run");
  assert.ok("agent" in second);
  assert.equal(second.rotationsToday, 1);
  assert.equal(second.rotationsToday < second.agent.policy.maxRotationsPerDay, false);
});
