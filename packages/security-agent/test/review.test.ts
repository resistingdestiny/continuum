import test from "node:test";
import assert from "node:assert/strict";

process.env.CONTINUUM_DB = `/tmp/continuum-review-test-${process.pid}.db`;
process.env.ATLAS_VAULT_ADDRESS = "0x4444444444444444444444444444444444444444";
process.env.ATLAS_ENS_CONTROLLER_ADDRESS = "0x3333333333333333333333333333333333333333";
process.env.ATLAS_EXECUTOR_ADDRESS = "0x2222222222222222222222222222222222222222";

import type { EvmAddress } from "@continuum/shared";
import { setDepsForTests } from "../src/deps.ts";
import { assertMirrorId } from "../src/mirror.ts";
import { registerAtlasFromEnv } from "../src/registry.ts";
import { assertHederaTestnet, resetChainAssertion } from "../src/vault-read.ts";

const EXECUTOR = "0x2222222222222222222222222222222222222222" as EvmAddress;

test("mirror ids are validated before they are interpolated into URLs", () => {
  assert.equal(assertMirrorId("0.0.11743329", "account"), "0.0.11743329");
  assert.equal(assertMirrorId("0x4444444444444444444444444444444444444444", "account"), "0x4444444444444444444444444444444444444444");
  assert.throws(() => assertMirrorId("0.0.1/../../etc", "account"), /not a Hedera account id/);
  assert.throws(() => assertMirrorId("0x4444", "account"), /not a Hedera account id/);
  assert.throws(() => assertMirrorId("not-an-id", "account"), /not a Hedera account id/);
});

test("vault unreadable marks the agent not exercise-eligible", async () => {
  setDepsForTests({
    readVaultState: async () => {
      throw new Error("rpc down");
    },
  });
  const agent = await registerAtlasFromEnv();
  assert.ok(agent);
  assert.equal(agent.exerciseEligible, false);
  assert.equal(agent.executionAccount, EXECUTOR);
});

test("a readable vault keeps the agent exercise-eligible and uses the on-chain executor", async () => {
  const onChain = "0x5555555555555555555555555555555555555555" as EvmAddress;
  setDepsForTests({
    readVaultState: async () => ({
      address: process.env.ATLAS_VAULT_ADDRESS as EvmAddress,
      network: "hedera-testnet",
      balance: "1",
      executor: onChain,
      guardian: EXECUTOR,
      recoveryAuthority: EXECUTOR,
      credentialVersion: 4,
      frozen: false,
      perTxLimit: "1",
      dailyLimit: "1",
      spentToday: "0",
      allowlistedRecipients: [],
      readAt: new Date().toISOString(),
    }),
  });
  const agent = await registerAtlasFromEnv();
  assert.equal(agent?.exerciseEligible, true);
  assert.equal(agent?.executionAccount, onChain);
  assert.equal(agent?.credentialVersion, 4);
});

test("chain id is asserted once and a wrong chain is refused", async () => {
  resetChainAssertion();
  let reads = 0;
  const client = {
    getChainId: async () => {
      reads += 1;
      return 1;
    },
  };
  await assert.rejects(assertHederaTestnet(client as never), /chainId 1/);
  assert.equal(reads, 1);

  resetChainAssertion();
  const good = { getChainId: async () => 296 };
  await assertHederaTestnet(good as never);
  await assertHederaTestnet(good as never);
});
