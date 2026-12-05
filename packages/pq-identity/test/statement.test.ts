import { test } from "node:test";
import assert from "node:assert/strict";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
  issueCredentialStatement,
  verifyCredentialStatement,
  type VerificationOptions,
} from "../src/index.ts";

const VAULT = "0x1111111111111111111111111111111111111111";
const EXECUTOR = "0x2222222222222222222222222222222222222222";
const OLD_EXECUTOR = "0x3333333333333333333333333333333333333333";

const identityKey = ml_dsa65.keygen(new Uint8Array(32).fill(1));
const otherKey = ml_dsa65.keygen(new Uint8Array(32).fill(2));

function baseOpts(overrides: Partial<VerificationOptions> = {}): VerificationOptions {
  return {
    trustedPublicKey: identityKey.publicKey,
    expectedVault: VAULT,
    expectedNetwork: "hedera-testnet",
    minCredentialVersion: 1,
    ...overrides,
  };
}

function freshStatement() {
  return issueCredentialStatement(identityKey.secretKey, {
    agentId: "atlas",
    ensName: "atlas.test.eth",
    vault: VAULT,
    executionAccount: EXECUTOR,
    credentialVersion: 2,
    revokes: [OLD_EXECUTOR],
  });
}

test("sign/verify round trip", () => {
  const res = verifyCredentialStatement(freshStatement(), baseOpts());
  assert.equal(res.valid, true, JSON.stringify(res.checks));
});

test("tampered field rejected", () => {
  const signed = freshStatement();
  const tampered = { ...signed, statement: { ...signed.statement, executionAccount: OLD_EXECUTOR } };
  const res = verifyCredentialStatement(tampered, baseOpts());
  assert.equal(res.valid, false);
  assert.equal(res.checks.find((c) => c.name === "signatureValid")?.passed, false);
});

test("wrong key rejected", () => {
  const signed = issueCredentialStatement(otherKey.secretKey, {
    agentId: "atlas",
    ensName: "atlas.test.eth",
    vault: VAULT,
    executionAccount: EXECUTOR,
    credentialVersion: 2,
  });
  const res = verifyCredentialStatement(signed, baseOpts());
  assert.equal(res.valid, false);
  assert.equal(res.checks.find((c) => c.name === "trustedKey")?.passed, false);
});

test("older credential version rejected", () => {
  const signed = issueCredentialStatement(identityKey.secretKey, {
    agentId: "atlas",
    ensName: "atlas.test.eth",
    vault: VAULT,
    executionAccount: EXECUTOR,
    credentialVersion: 1,
  });
  const res = verifyCredentialStatement(signed, baseOpts({ minCredentialVersion: 2 }));
  assert.equal(res.valid, false);
  assert.equal(res.checks.find((c) => c.name === "credentialVersionFresh")?.passed, false);
});

test("expired statement rejected", () => {
  const past = new Date(Date.now() - 48 * 60 * 60 * 1000);
  const signed = issueCredentialStatement(identityKey.secretKey, {
    agentId: "atlas",
    ensName: "atlas.test.eth",
    vault: VAULT,
    executionAccount: EXECUTOR,
    credentialVersion: 2,
    ttlMs: 60 * 60 * 1000,
    now: past,
  });
  const res = verifyCredentialStatement(signed, baseOpts());
  assert.equal(res.valid, false);
  assert.equal(res.checks.find((c) => c.name === "notExpired")?.passed, false);
});

test("wrong vault rejected", () => {
  const res = verifyCredentialStatement(
    freshStatement(),
    baseOpts({ expectedVault: "0x9999999999999999999999999999999999999999" }),
  );
  assert.equal(res.valid, false);
  assert.equal(res.checks.find((c) => c.name === "vaultBinding")?.passed, false);
});

test("wrong network rejected at schema level", () => {
  const signed = freshStatement();
  const wrongNetwork = {
    ...signed,
    statement: { ...signed.statement, network: "sepolia" as never },
  };
  const res = verifyCredentialStatement(wrongNetwork, baseOpts());
  assert.equal(res.valid, false);
  assert.equal(res.checks.find((c) => c.name === "wellFormed")?.passed, false);
});

test("revoked executor rejected", () => {
  const res = verifyCredentialStatement(
    freshStatement(),
    baseOpts({ revokedExecutionAccounts: [EXECUTOR] }),
  );
  assert.equal(res.valid, false);
  assert.equal(res.checks.find((c) => c.name === "executionAccountNotRevoked")?.passed, false);
});
