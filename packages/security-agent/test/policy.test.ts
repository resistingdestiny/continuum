import test from "node:test";
import assert from "node:assert/strict";

process.env.CONTINUUM_DB = `/tmp/continuum-policy-test-${process.pid}.db`;

import type { EvmAddress, VaultState } from "@continuum/shared";
import { countRotationsToday, validateAction, type PolicyContext } from "../src/policy.ts";
import type { RegisteredAgent } from "../src/registry.ts";

const GUARDIAN = "0x1111111111111111111111111111111111111111" as EvmAddress;
const EXECUTOR = "0x2222222222222222222222222222222222222222" as EvmAddress;
const RECOVERY = "0x3333333333333333333333333333333333333333" as EvmAddress;
const VAULT = "0x4444444444444444444444444444444444444444" as EvmAddress;
const FRESH = "0x5555555555555555555555555555555555555555" as EvmAddress;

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

function ctx(overrides: Partial<PolicyContext> = {}): PolicyContext {
  return {
    agent,
    vaultState,
    ourGuardian: GUARDIAN,
    isRevoked: async () => false,
    rotationsToday: 0,
    replacementAddress: FRESH,
    ...overrides,
  };
}

test("rotation allowed when every check passes", async () => {
  const r = await validateAction("rotate_credentials", ctx());
  assert.equal(r.allowed, true, r.rejectedReason);
  assert.ok(r.checks.length >= 8);
});

test("rejected when the action is not in the subscription", async () => {
  const a = { ...agent, policy: { ...agent.policy, allowedActions: ["monitor" as const] } };
  const r = await validateAction("rotate_credentials", ctx({ agent: a }));
  assert.equal(r.allowed, false);
  assert.match(r.rejectedReason ?? "", /action_in_subscription/);
});

test("rejected when the target vault differs from the registry", async () => {
  const r = await validateAction("rotate_credentials", ctx({ vaultState: { ...vaultState, address: FRESH } }));
  assert.equal(r.allowed, false);
  assert.match(r.rejectedReason ?? "", /vault_matches_registry/);
});

test("rejected when the vault guardian is not ours", async () => {
  const r = await validateAction("rotate_credentials", ctx({ vaultState: { ...vaultState, guardian: FRESH } }));
  assert.equal(r.allowed, false);
  assert.match(r.rejectedReason ?? "", /guardian_is_ours/);
});

test("rejected when the replacement is the current executor", async () => {
  const r = await validateAction("rotate_credentials", ctx({ replacementAddress: EXECUTOR }));
  assert.equal(r.allowed, false);
  assert.match(r.rejectedReason ?? "", /replacement_not_current_executor/);
});

test("rejected when the replacement is the guardian or recovery authority", async () => {
  for (const bad of [GUARDIAN, RECOVERY]) {
    const r = await validateAction("rotate_credentials", ctx({ replacementAddress: bad }));
    assert.equal(r.allowed, false);
    assert.match(r.rejectedReason ?? "", /replacement_not_guardian_or_recovery/);
  }
});

test("rejected when the replacement was previously revoked", async () => {
  const r = await validateAction("rotate_credentials", ctx({ isRevoked: async () => true }));
  assert.equal(r.allowed, false);
  assert.match(r.rejectedReason ?? "", /replacement_not_previously_revoked/);
});

test("fails closed when revocation status cannot be checked", async () => {
  const r = await validateAction("rotate_credentials", ctx({ isRevoked: async () => { throw new Error("rpc down"); } }));
  assert.equal(r.allowed, false);
  assert.match(r.rejectedReason ?? "", /replacement_not_previously_revoked/);
});

test("rejected at the daily rotation limit", async () => {
  const r = await validateAction("rotate_credentials", ctx({ rotationsToday: 3 }));
  assert.equal(r.allowed, false);
  assert.match(r.rejectedReason ?? "", /rotation_rate_limit/);
});

test("replacement checks defer when the replacement is not yet provisioned", async () => {
  const r = await validateAction("rotate_credentials", ctx({ replacementAddress: undefined }));
  assert.equal(r.allowed, true, r.rejectedReason);
  const deferred = r.checks.find((c) => c.name === "replacement_checks_deferred");
  assert.ok(deferred, "deferral check recorded");
  assert.ok(r.checks.some((c) => c.name === "rotation_rate_limit" && c.passed), "rate limit still runs");
});

test("deferred rotation still hits the daily rate limit", async () => {
  const r = await validateAction("rotate_credentials", ctx({ replacementAddress: undefined, rotationsToday: 3 }));
  assert.equal(r.allowed, false);
  assert.match(r.rejectedReason ?? "", /rotation_rate_limit/);
});

test("rejected when the network is not hedera-testnet", async () => {
  const r = await validateAction("rotate_credentials", ctx({ vaultState: { ...vaultState, network: "sepolia" as "hedera-testnet" } }));
  assert.equal(r.allowed, false);
  assert.match(r.rejectedReason ?? "", /network_is_hedera_testnet/);
});

test("address compares are case-insensitive", async () => {
  const mixed = EXECUTOR.toUpperCase().replace("0X", "0x") as EvmAddress;
  const r = await validateAction("rotate_credentials", ctx({ replacementAddress: mixed }));
  assert.equal(r.allowed, false);
  assert.match(r.rejectedReason ?? "", /replacement_not_current_executor/);
  const guardianMixed = GUARDIAN.slice(0, 2) + GUARDIAN.slice(2).toUpperCase();
  const ok = await validateAction("restrict_execution", ctx({ ourGuardian: guardianMixed as EvmAddress }));
  assert.equal(ok.allowed, true, ok.rejectedReason);
});

test("monitor and require_approval are always allowed", async () => {
  for (const action of ["monitor", "require_approval"] as const) {
    const r = await validateAction(action, ctx({ vaultState: { ...vaultState, guardian: FRESH } }));
    assert.equal(r.allowed, true, action);
  }
});

test("restrict_execution runs base checks but no rotation checks", async () => {
  const r = await validateAction("restrict_execution", ctx({ replacementAddress: undefined }));
  assert.equal(r.allowed, true, r.rejectedReason);
  assert.ok(!r.checks.some((c) => c.name.startsWith("replacement_")));
});

test("countRotationsToday counts only allowed rotations from today", () => {
  const today = new Date().toISOString();
  const old = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
  const n = countRotationsToday([
    { recommendedAction: "rotate_credentials", policyValidationResult: { allowed: true }, decisionTimestamp: today },
    { recommendedAction: "rotate_credentials", policyValidationResult: { allowed: false }, decisionTimestamp: today },
    { recommendedAction: "monitor", policyValidationResult: { allowed: true }, decisionTimestamp: today },
    { recommendedAction: "rotate_credentials", policyValidationResult: { allowed: true }, decisionTimestamp: old },
  ]);
  assert.equal(n, 1);
});
