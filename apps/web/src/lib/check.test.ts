/**
 * Browser check logic, with fakes. No network, no keys, no transactions.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { RecoveryAttestation } from "@continuum/shared/schemas";
import { evidenceDigest } from "@continuum/recovery/digest";
import {
  chainStep,
  checkAnchor,
  createHostLog,
  decodeHcsBody,
  ensNameAfterTouch,
  fetchEnsSuggestion,
  planChainChecks,
  resolveVault,
  runBrowserCheck,
  signerMatches,
  suggestEnsName,
  topicIdFromEns,
  vaultFromContractResult,
  type RunCheckOptions,
} from "./check.ts";

const SIGNER = "0x14eA2a533c34b17088Dd5B97e2C354d5327feE31";
const VAULT = "0xaa371836a5af0f049e32be72ddeb81a865610b4a";
const PREV = "0xFbbcF8F73782BFF4Edd4d724a7459f5f8179B4e3";
const NEXT = "0xEAa97606b81c6C503191Fea2737e1FBF5a880f75";
const TOPIC = "0.0.11743343";

function tx(id: string, status: "success" | "reverted" = "success"): RecoveryAttestation["revocationTransaction"] {
  return {
    network: "hedera-testnet",
    id,
    evmHash: id,
    url: `https://hashscan.io/testnet/transaction/${id}`,
    status,
  };
}

function baseAtt(extra: Record<string, unknown> = {}): RecoveryAttestation {
  return {
    attestationId: "att_example00000001",
    agentId: "atlas",
    incidentId: "inc_1",
    testScenario: "controlled_executor_key_compromise",
    configurationHash: "0xabc",
    previousExecutionAccount: PREV,
    replacementExecutionAccount: NEXT,
    revocationTransaction: tx("0x" + "11".repeat(32)),
    replacementTransaction: tx("0x" + "11".repeat(32)),
    verificationTransaction: tx("0x" + "22".repeat(32)),
    treasuryBalanceBefore: "100",
    treasuryBalanceAfter: "90",
    recoveryDurationMs: 1000,
    identityContinuityVerified: true,
    testResult: "passed",
    checks: [],
    evidenceHash: "0x" + "ab".repeat(32),
    issuer: { ensName: "continuum-security.eth", signer: SIGNER },
    issuedAt: "2026-12-05T12:00:00.000Z",
    expiresAt: "2027-01-04T12:00:00.000Z",
    limitations: ["A controlled testnet exercise, not a certification."],
    ...extra,
  } as RecoveryAttestation;
}

test("topic record accepts a bare id and the hedera:testnet form", () => {
  assert.equal(topicIdFromEns("0.0.11743343").id, TOPIC);
  assert.equal(topicIdFromEns("hedera:testnet:0.0.11743343").id, TOPIC);
  assert.equal(topicIdFromEns(null).id, undefined);
  assert.match(topicIdFromEns("eip155:1:0.0.1").reason ?? "", /not a Hedera testnet topic/);
});

test("signer check requires the recovered key, the document and the ENS record to agree", () => {
  const ok = signerMatches({ recovered: SIGNER, claimed: SIGNER, ensSigner: SIGNER.toLowerCase() });
  assert.equal(ok.passed, true);
  const forged = signerMatches({
    recovered: "0x1111111111111111111111111111111111111111",
    claimed: SIGNER,
    ensSigner: SIGNER,
  });
  assert.equal(forged.passed, false);
  const unset = signerMatches({ recovered: SIGNER, claimed: SIGNER, ensSigner: null });
  assert.equal(unset.passed, false);
  assert.match(unset.detail, /unset/);
});

test("anchor check uses the same tx map the publisher writes", () => {
  const att = baseAtt({
    rejectedOldAuthorityTransaction: tx("0x" + "33".repeat(32), "reverted"),
    ensUpdateTransaction: {
      network: "sepolia",
      id: "0x" + "44".repeat(32),
      url: "https://sepolia.etherscan.io/tx/0x" + "44".repeat(32),
      status: "success",
    },
  });
  const decoded = {
    attestationId: att.attestationId,
    evidenceHash: att.evidenceHash,
    txs: {
      rev: att.revocationTransaction.id,
      rot: att.replacementTransaction.id,
      pay: att.verificationTransaction.id,
      rej: att.rejectedOldAuthorityTransaction!.id,
      ens: att.ensUpdateTransaction!.id,
    },
  };
  const pass = checkAnchor({ topicId: TOPIC, ensTopicId: TOPIC, decoded, att });
  assert.equal(pass.passed, true);
  const wrongHash = checkAnchor({
    topicId: TOPIC,
    ensTopicId: TOPIC,
    decoded: { ...decoded, evidenceHash: "0xdead" },
    att,
  });
  assert.equal(wrongHash.passed, false);
  assert.match(wrongHash.detail, /hash/);
  const wrongTopic = checkAnchor({ topicId: "0.0.1", ensTopicId: TOPIC, decoded, att });
  assert.equal(wrongTopic.passed, false);
});

test("a document without a vault skips every chain check and passes none of them", () => {
  const plan = planChainChecks(baseAtt(), "atlas.continuum-security.eth");
  assert.equal(plan.input, undefined);
  assert.equal(plan.skipped.length, 6);
  for (const s of plan.skipped) assert.match(s.reason, /no vault/);
});

test("a failed attestation and a missing attack tx are reported, not passed", async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const draft = baseAtt({
    vault: VAULT,
    testResult: "failed",
    issuer: { ensName: "continuum-security.eth", signer: account.address },
    hcsReference: {
      topicId: TOPIC,
      sequenceNumber: 23,
      consensusTimestamp: "1796472705.349948249",
      url: "https://hashscan.io/testnet/topic/0.0.11743343",
    },
    rejectedOldAuthorityTransaction: tx("0x" + "33".repeat(32), "reverted"),
  });
  draft.evidenceHash = await evidenceDigest(draft);
  draft.signature = await account.signMessage({ message: { raw: draft.evidenceHash as `0x${string}` } });

  const body = {
    attestationId: draft.attestationId,
    evidenceHash: draft.evidenceHash,
    txs: {
      rev: draft.revocationTransaction.id,
      rot: draft.replacementTransaction.id,
      pay: draft.verificationTransaction.id,
      rej: draft.rejectedOldAuthorityTransaction!.id,
    },
  };
  const log = createHostLog();
  const opts: RunCheckOptions = {
    att: draft,
    source: { kind: "paste" },
    ensName: "atlas.continuum-security.eth",
    log,
    readEns: async (name) => ({
      name,
      resolvedAt: new Date(),
      blockNumber: 1n,
      address: null,
      hederaAddress: null,
      records: [
        { key: "continuum.attestation-signer", label: "signer", value: account.address, operatorManaged: false },
        { key: "continuum.attestation-topic", label: "topic", value: `hedera:testnet:${TOPIC}`, operatorManaged: false },
        { key: "continuum.guardian", label: "guardian", value: "0x17db64b032fc5371bb09ef5b1b76ee288f9b0ccb", operatorManaged: false },
      ],
      dataRecords: [],
      agentRegistrations: [],
    }),
    readTopic: async () => ({
      sequence_number: 23,
      consensus_timestamp: "1796472705.349948249",
      message: btoa(JSON.stringify(body)),
      topic_id: TOPIC,
    }),
    verify: async () => ({
      passed: false,
      checks: [
        { name: "rotation_by_guardian", passed: true, detail: "rotation signed by the guardian" },
        { name: "old_authority_rejected", passed: true, detail: "retired key refused" },
        { name: "permitted_payment", passed: false, detail: "payment not confirmed" },
        { name: "treasury_reconciliation", passed: false, detail: "window open" },
        { name: "identity_continuity", passed: true, detail: "records match" },
      ],
      treasuryBalanceAfter: 0n,
      identityContinuityVerified: true,
    }),
  };

  const result = await runBrowserCheck(opts);
  const byId = new Map(result.steps.map((s) => [s.id, s]));
  assert.equal(byId.get("document_result")?.status, "fail");
  assert.equal(byId.get("signer")?.status, "pass");
  assert.equal(byId.get("anchor")?.status, "pass");
  assert.equal(byId.get("attack_refused")?.status, "skipped");
  assert.match(byId.get("attack_refused")?.read ?? "", /no attack/);
  assert.equal(byId.get("permitted_payment")?.status, "fail");
  assert.equal(result.hosts.includes("ethereum-sepolia-rpc.publicnode.com"), true);
  assert.equal(result.hosts.includes("testnet.mirrornode.hedera.com"), true);
  assert.equal(result.hosts.includes("testnet.hashio.io"), true);
  assert.equal(result.hosts.includes("continuum.benedictaltier.com"), false);
  assert.equal(result.passed + result.failed, result.ran);
  assert.ok(result.skipped >= 1);
  assert.match(byId.get("rotation_by_guardian")?.read ?? "", /continuum.guardian on atlas.continuum-security.eth/);
  assert.equal(byId.get("identity_continuity")?.status, "pass");
});

test("a failed agent lookup does not run identity_continuity as a pass", async () => {
  const log = createHostLog();
  const suggestion = await fetchEnsSuggestion(
    { agentId: "atlas", vault: VAULT },
    async () => {
      throw new Error("agent list unavailable");
    },
    "https://continuum.benedictaltier.com",
    log,
  );
  assert.equal(suggestion.ensName, undefined);
  assert.match(suggestion.note, /agent list unavailable/);
  assert.equal(log.hosts.includes("continuum.benedictaltier.com"), true);
  // A failed suggestion leaves the box empty. The check then skips identity, even if
  // the verifier returns passed:true for that name.
  const name = ensNameAfterTouch("", false, suggestion.ensName);
  assert.equal(name, "");
  const planned = planChainChecks(baseAtt({ vault: VAULT }), name || undefined);
  assert.equal(planned.skipped.find((s) => s.name === "identity_continuity")?.reason.includes("no ENS name"), true);

  const rendered = chainStep(
    "identity_continuity",
    "ENS records updated",
    { name: "identity_continuity", passed: true, status: "skip", detail: "no ENS name supplied, so identity continuity was not checked" },
    planned.skipped.find((s) => s.name === "identity_continuity")?.reason,
    ["testnet.mirrornode.hedera.com"],
  );
  assert.equal(rendered.status, "skipped");

  const account = privateKeyToAccount(generatePrivateKey());
  const draft = baseAtt({
    vault: VAULT,
    issuer: { ensName: "continuum-security.eth", signer: account.address },
    hcsReference: {
      topicId: TOPIC,
      sequenceNumber: 1,
      consensusTimestamp: "1.0",
      url: "https://hashscan.io/testnet/topic/0.0.11743343",
    },
    rejectedOldAuthorityTransaction: tx("0x" + "33".repeat(32), "reverted"),
    attackTransaction: tx("0x" + "55".repeat(32), "reverted"),
  });
  draft.evidenceHash = await evidenceDigest(draft);
  draft.signature = await account.signMessage({ message: { raw: draft.evidenceHash as `0x${string}` } });
  const result = await runBrowserCheck({
    att: draft,
    source: { kind: "paste" },
    ensName: "",
    readEns: async (name) => ({
      name,
      resolvedAt: new Date(),
      blockNumber: 1n,
      address: null,
      hederaAddress: null,
      records: [
        { key: "continuum.attestation-signer", label: "signer", value: account.address, operatorManaged: false },
        { key: "continuum.attestation-topic", label: "topic", value: `hedera:testnet:${TOPIC}`, operatorManaged: false },
      ],
      dataRecords: [],
      agentRegistrations: [],
    }),
    readTopic: async () => ({
      sequence_number: 1,
      consensus_timestamp: "1.0",
      message: btoa(JSON.stringify({ attestationId: draft.attestationId, evidenceHash: draft.evidenceHash, txs: {} })),
      topic_id: TOPIC,
    }),
    verify: async () => ({
      passed: true,
      checks: [
        { name: "identity_continuity", passed: true, status: "skip", detail: "skipped: no ENS name configured" },
        { name: "rotation_by_guardian", passed: true, detail: "signed" },
      ],
      treasuryBalanceAfter: 0n,
      identityContinuityVerified: false,
    }),
  });
  const identity = result.steps.find((s) => s.id === "identity_continuity");
  assert.equal(identity?.status, "skipped");
  assert.equal(result.steps.some((s) => s.id === "identity_continuity" && s.status === "pass"), false);
  const line = `${result.passed} of ${result.ran} checks passed in your browser. ${result.skipped} skipped.`;
  assert.match(line, /skipped/);
  assert.equal(result.hosts.includes("continuum.benedictaltier.com"), false);
});

test("a planned skip stays skipped when the verifier returns a plain pass", () => {
  const rendered = chainStep(
    "identity_continuity",
    "ENS records updated",
    { name: "identity_continuity", passed: true, detail: "skipped: no ENS name configured" },
    "no ENS name was entered, so identity continuity was not checked",
    ["testnet.mirrornode.hedera.com"],
  );
  assert.equal(rendered.status, "skipped");
  assert.match(rendered.read, /no ENS name was entered/);
});

test("a cleared ENS box is not refilled from a suggestion", () => {
  assert.equal(ensNameAfterTouch("", true, "atlas.continuum-security.eth"), "");
  assert.equal(ensNameAfterTouch("other.eth", true, "atlas.continuum-security.eth"), "other.eth");
  assert.equal(ensNameAfterTouch("", false, "atlas.continuum-security.eth"), "atlas.continuum-security.eth");
});

test("a verifier skip is never shown as a pass", () => {
  const rendered = chainStep(
    "rotation_by_guardian",
    "Rotation signed by the guardian",
    { name: "rotation_by_guardian", passed: true, status: "skip", detail: "no guardian address supplied" },
    undefined,
    [],
  );
  assert.equal(rendered.status, "skipped");
});

test("a missing vault is taken from the rotation transaction", async () => {
  const vault = vaultFromContractResult({ to: VAULT });
  assert.equal(vault?.toLowerCase(), VAULT.toLowerCase());
  const resolved = resolveVault(baseAtt(), vault);
  assert.equal(resolved.fromRotation, true);
  assert.match(resolved.note, /vault taken from the rotation transaction/);

  const failed = resolveVault(baseAtt(), undefined);
  assert.equal(failed.address, undefined);

  const account = privateKeyToAccount(generatePrivateKey());
  const draft = baseAtt({
    issuer: { ensName: "continuum-security.eth", signer: account.address },
    signature: "0x" + "ab".repeat(65),
    rejectedOldAuthorityTransaction: tx("0x" + "33".repeat(32), "reverted"),
    attackTransaction: tx("0x" + "55".repeat(32), "reverted"),
    hcsReference: {
      topicId: TOPIC,
      sequenceNumber: 1,
      consensusTimestamp: "1.0",
      url: "https://hashscan.io/testnet/topic/0.0.11743343",
    },
  });
  draft.evidenceHash = await evidenceDigest(draft);
  const noVault = await runBrowserCheck({
    att: draft,
    source: { kind: "paste" },
    readContractResult: async () => {
      throw new Error("mirror unavailable");
    },
    readEns: async () => {
      throw new Error("not used");
    },
    readTopic: async () => {
      throw new Error("not used");
    },
  });
  assert.equal(noVault.verdictNote, "from the document only, not re-checked");
  assert.equal(noVault.steps.filter((s) => s.id === "rotation_by_guardian")[0]?.status, "skipped");

  const withRotation = await runBrowserCheck({
    att: draft,
    source: { kind: "paste" },
    ensName: "atlas.continuum-security.eth",
    readContractResult: async () => ({
      result: "SUCCESS",
      from: "0x1111111111111111111111111111111111111111",
      to: VAULT,
      hash: "0x" + "11".repeat(32),
      timestamp: "1.0",
    }),
    readEns: async (name) => ({
      name,
      resolvedAt: new Date(),
      blockNumber: 1n,
      address: null,
      hederaAddress: null,
      records: [
        { key: "continuum.attestation-signer", label: "signer", value: account.address, operatorManaged: false },
        { key: "continuum.attestation-topic", label: "topic", value: TOPIC, operatorManaged: false },
        { key: "continuum.guardian", label: "guardian", value: "0x17db64b032fc5371bb09ef5b1b76ee288f9b0ccb", operatorManaged: false },
      ],
      dataRecords: [],
      agentRegistrations: [],
    }),
    readTopic: async () => ({
      sequence_number: 1,
      consensus_timestamp: "1.0",
      message: btoa("{}"),
      topic_id: TOPIC,
    }),
    verify: async (input) => {
      assert.equal(input.vault.toLowerCase(), VAULT.toLowerCase());
      return {
        passed: false,
        checks: [{ name: "rotation_by_guardian", passed: false, detail: "ran against the rotation vault" }],
        treasuryBalanceAfter: 0n,
        identityContinuityVerified: false,
      };
    },
  });
  assert.equal(withRotation.verdictNote, undefined);
  assert.match(withRotation.vaultNote ?? "", /vault taken from the rotation transaction/);
  assert.match(withRotation.steps.find((s) => s.id === "rotation_by_guardian")?.read ?? "", /vault taken from the rotation transaction/);
});

test("the suggested ENS name is a label, not an input the check fetches itself", () => {
  const name = suggestEnsName(
    { agentId: "atlas", vault: VAULT },
    [{ agentId: "other", ensName: "other.eth", treasuryAddress: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }, { agentId: "atlas", ensName: "atlas.continuum-security.eth", treasuryAddress: VAULT }],
  );
  assert.equal(name, "atlas.continuum-security.eth");
});

test("HCS body decode rejects a non-object payload", () => {
  const bad = decodeHcsBody(btoa("[]"));
  assert.equal(bad.ok, false);
  const good = decodeHcsBody(btoa(JSON.stringify({ attestationId: "att_x" })));
  assert.equal(good.ok, true);
});
