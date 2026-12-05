/**
 * Documents shaped like the two published examples: one issued before the vault and
 * refused-call fields, and one that carries both. Network reads are stubbed.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import type { Hex } from "viem";
import type { RecoveryAttestation, TxRef } from "@continuum/shared";
import { LEGACY_OUTCOME_PREFIX, REFUSED_CALL_SKIP_DETAIL } from "../src/boundaries.ts";

// The paid verifier pins the topic from env. Set it here so a clean checkout runs these tests.
process.env.CONTINUUM_HCS_TOPIC_ID ??= "0.0.11743343";
import { evidenceDigest } from "../src/digest.ts";

const VAULT = "0xaa371836a5af0f049e32be72ddeb81a865610b4a";
const PREV = "0x1111111111111111111111111111111111111111";
const NEXT = "0x2222222222222222222222222222222222222222";
const SIGNER = "0x14ea2a533c34b17088dd5b97e2c354d5327fee31";
const ROT = "0x" + "11".repeat(32);
const PAY = "0x" + "22".repeat(32);
const REJ = "0x" + "33".repeat(32);
const ATK = "0x" + "44".repeat(32);

function tx(id: string, status: TxRef["status"] = "success"): TxRef {
  return { network: "hedera-testnet", id, evmHash: id, url: `https://hashscan.io/testnet/transaction/${id}`, status };
}

function document(over: Partial<RecoveryAttestation> = {}): RecoveryAttestation {
  return {
    attestationId: "att_fixture_legacy",
    agentId: "atlas",
    incidentId: "inc_fixture",
    testScenario: "controlled_executor_key_compromise",
    configurationHash: "00",
    previousExecutionAccount: PREV,
    replacementExecutionAccount: NEXT,
    revocationTransaction: tx(ROT),
    replacementTransaction: tx(ROT),
    verificationTransaction: tx(PAY),
    rejectedOldAuthorityTransaction: tx(REJ, "reverted"),
    treasuryBalanceBefore: "1",
    treasuryBalanceAfter: "1",
    recoveryDurationMs: 1,
    identityContinuityVerified: false,
    testResult: "passed",
    checks: [],
    evidenceHash: "0x" + "ab".repeat(32),
    issuer: { ensName: "continuum-security.eth", signer: SIGNER },
    issuedAt: "2026-12-05T00:00:00.000Z",
    expiresAt: "2099-01-04T00:00:00.000Z",
    limitations: ["fixture"],
    ...over,
  };
}

function mirrorResult(to: string, id: string) {
  return { result: "SUCCESS", from: PREV, to, hash: id, timestamp: "1.000000000", error_message: null, logs: [] };
}

function readsFor(vault: string, results: Record<string, string> = {}) {
  return {
    contractResult: async (id: string) => ({ ...mirrorResult(vault, id), result: results[id] ?? "SUCCESS" }),
    hederaTransaction: async () => ({ result: "SUCCESS" }),
    topicMessage: async () => {
      throw new Error("no anchor in this fixture");
    },
    // The fixture has no HCS reference, so the paid verifier skips that read.
    vaultFromRotation: async (id: string) => {
      assert.equal(id, ROT);
      return vault;
    },
    sepoliaReceipt: async () => ({ status: "success" }),
  };
}

test("a document with no vault and no refused-call field takes the vault from the rotation and skips that field", async () => {
  const { attestationService, useAttestReads } = await import("../src/attest.ts");
  const account = privateKeyToAccount(generatePrivateKey());
  const legacy = document({
    issuer: { ensName: "continuum-security.eth", signer: account.address },
    hcsReference: {
      topicId: "0.0.11743343",
      sequenceNumber: 21,
      consensusTimestamp: "1.0",
      url: "https://hashscan.io/testnet/topic/0.0.11743343",
    },
  });
  delete (legacy as { vault?: string }).vault;
  delete (legacy as { attackTransaction?: TxRef }).attackTransaction;
  legacy.evidenceHash = await evidenceDigest(legacy);
  legacy.signature = await account.signMessage({ message: { raw: legacy.evidenceHash as Hex } });
  useAttestReads({
    ...readsFor(VAULT, { [REJ]: "CONTRACT_REVERT_EXECUTED" }),
    topicMessage: async () => ({
      message: Buffer.from(JSON.stringify({
        attestationId: legacy.attestationId,
        evidenceHash: legacy.evidenceHash,
        signature: legacy.signature,
        txs: { rev: ROT, rot: ROT, pay: PAY, rej: REJ },
      })).toString("base64"),
      sequence_number: 21,
      consensus_timestamp: "1.0",
    }),
  });
  let result;
  try {
    result = await attestationService.verify(legacy);
  } finally {
    useAttestReads(undefined);
  }
  const byName = new Map(result.checks.map((c) => [c.name, c]));
  assert.equal(byName.get("attack_reverted")?.detail, REFUSED_CALL_SKIP_DETAIL);
  assert.equal(byName.get("evidence_sent_to_vault")?.passed, true);
  assert.match(byName.get("evidence_sent_to_vault")?.detail ?? "", new RegExp(VAULT));
  assert.match(byName.get("evidence_sent_to_vault")?.detail ?? "", /rotation transaction/);
  const refused = result.checks.find((c) => c.name === "attack_reverted");
  assert.equal((refused as { status?: string }).status, "skip");
  assert.equal(result.checks.some((c) => c.name === "attack_reverted" && (c as { status?: string }).status === "fail"), false);
  assert.match((result as { outcome?: string }).outcome ?? "", new RegExp(`^${LEGACY_OUTCOME_PREFIX}`));
  assert.match((result as { outcome?: string }).outcome ?? "", /of \d+ checks re-verified/);
  // Legacy is never valid: the outcome says what was re-verified instead.
  assert.equal(result.valid, false);
});

test("a complete document still requires the refused call and does not report a legacy outcome", async () => {
  const { attestationService, useAttestReads } = await import("../src/attest.ts");
  const full = document({
    vault: VAULT,
    attackTransaction: tx(ATK, "reverted"),
  });
  useAttestReads(readsFor(VAULT, { [REJ]: "CONTRACT_REVERT_EXECUTED" }));
  let result;
  try {
    result = await attestationService.verify(full);
  } finally {
    useAttestReads(undefined);
  }
  const attack = result.checks.find((c) => c.name === "attack_reverted");
  assert.equal((attack as { status?: string }).status, "fail");
  assert.equal(attack?.passed, false);
  assert.match(attack?.detail ?? "", /did not confirm/);
  assert.equal((result as { outcome?: string }).outcome, undefined);
  assert.equal(result.valid, false);
  assert.equal(result.checks.find((c) => c.name === "evidence_sent_to_vault")?.passed, true);
});

test("recomputed digest of a fixture is stable and drops the hash itself", async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const draft = document({ issuer: { ensName: "continuum-security.eth", signer: account.address } });
  const hash = await evidenceDigest(draft);
  draft.evidenceHash = hash;
  draft.signature = await account.signMessage({ message: { raw: hash as Hex } });
  assert.equal(await evidenceDigest(draft), hash);
});
