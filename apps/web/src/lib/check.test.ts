/**
 * Browser check logic, with fakes. No network, no keys, no transactions.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { RecoveryAttestation } from "@continuum/shared/schemas";
import { evidenceDigest } from "@continuum/recovery/digest";
import { REFUSED_CALL_SKIP_DETAIL } from "@continuum/recovery/boundaries";
import {
  applySuggestion,
  chainStep,
  checkAnchor,
  createHostLog,
  decodeHcsBody,
  fetchEnsSuggestion,
  guardianMatchesVault,
  planChainChecks,
  resolveVault,
  runBrowserCheck,
  signerMatches,
  suggestEnsName,
  topicIdFromEns,
  treasuryMatchesVault,
  vaultFromContractResult,
  verdictBanner,
  type CheckStep,
  type RunCheckOptions,
} from "./check.ts";

const SIGNER = "0x14eA2a533c34b17088Dd5B97e2C354d5327feE31";
const VAULT = "0xaa371836a5af0f049e32be72ddeb81a865610b4a";
const PREV = "0xFbbcF8F73782BFF4Edd4d724a7459f5f8179B4e3";
const NEXT = "0xEAa97606b81c6C503191Fea2737e1FBF5a880f75";
const TOPIC = "0.0.11743343";
const GUARDIAN = "0x17db64b032fc5371bb09ef5b1b76ee288f9b0ccb";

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
  const message = { topic_id: TOPIC, sequence_number: 23 };
  const pass = checkAnchor({
    topicId: TOPIC,
    sequenceNumber: 23,
    ensTopicId: TOPIC,
    message,
    decoded: { ...decoded, signature: att.signature },
    att,
  });
  assert.equal(pass.passed, true);
  const wrongHash = checkAnchor({
    topicId: TOPIC,
    sequenceNumber: 23,
    ensTopicId: TOPIC,
    message,
    decoded: { ...decoded, evidenceHash: "0xdead", signature: att.signature },
    att,
  });
  assert.equal(wrongHash.passed, false);
  assert.match(wrongHash.detail, /hash/);
  const wrongTopic = checkAnchor({
    topicId: "0.0.1",
    sequenceNumber: 23,
    ensTopicId: TOPIC,
    message,
    decoded,
    att,
  });
  assert.equal(wrongTopic.passed, false);
  const otherTopic = checkAnchor({
    topicId: TOPIC,
    sequenceNumber: 23,
    ensTopicId: TOPIC,
    message: { topic_id: "0.0.1", sequence_number: 23 },
    decoded,
    att,
  });
  assert.equal(otherTopic.passed, false);
  assert.match(otherTopic.detail, /mirror returned topic/);
  const otherSeq = checkAnchor({
    topicId: TOPIC,
    sequenceNumber: 23,
    ensTopicId: TOPIC,
    message: { topic_id: TOPIC, sequence_number: 1 },
    decoded,
    att,
  });
  assert.equal(otherSeq.passed, false);
  assert.match(otherSeq.detail, /sequence/);
  const otherSig = checkAnchor({
    topicId: TOPIC,
    sequenceNumber: 23,
    ensTopicId: TOPIC,
    message,
    decoded: { ...decoded, signature: "0x" + "11".repeat(65) },
    att: { ...att, signature: "0x" + "ab".repeat(65) },
  });
  assert.equal(otherSig.passed, false);
  assert.match(otherSig.detail, /signature/);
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
    signature: draft.signature,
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
        { key: "continuum.guardian", label: "guardian", value: GUARDIAN, operatorManaged: false },
        { key: "continuum.treasury", label: "treasury", value: VAULT, operatorManaged: false },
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
    readVaultGuardian: async () => GUARDIAN,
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
  assert.equal(result.banner.kind, "fail");
  assert.equal(result.banner.label, "FAIL");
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
  const name = applySuggestion("", suggestion).name;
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

test("a suggest click fills the box even after it was cleared, and keeps the note", () => {
  const filled = applySuggestion("", { ensName: "atlas.continuum-security.eth", note: "suggested atlas.continuum-security.eth from continuum.benedictaltier.com" });
  assert.equal(filled.filled, true);
  assert.equal(filled.name, "atlas.continuum-security.eth");
  assert.match(filled.note, /suggested/);
  const failed = applySuggestion("kept.eth", { note: "agent list could not be read from continuum.benedictaltier.com: down" });
  assert.equal(failed.filled, false);
  assert.equal(failed.name, "kept.eth");
  assert.match(failed.note, /could not be read/);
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
        { key: "continuum.guardian", label: "guardian", value: GUARDIAN, operatorManaged: false },
        { key: "continuum.treasury", label: "treasury", value: VAULT, operatorManaged: false },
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
    readVaultGuardian: async () => GUARDIAN,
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

function ensReader(signer: string, extra: { guardian?: string; treasury?: string } = {}) {
  return async (name: string) => ({
    name,
    resolvedAt: new Date(),
    blockNumber: 1n,
    address: null,
    hederaAddress: null,
    records: [
      { key: "continuum.attestation-signer", label: "signer", value: signer, operatorManaged: false },
      { key: "continuum.attestation-topic", label: "topic", value: `hedera:testnet:${TOPIC}`, operatorManaged: false },
      ...(extra.guardian
        ? [{ key: "continuum.guardian", label: "guardian", value: extra.guardian, operatorManaged: false }]
        : []),
      ...(extra.treasury
        ? [{ key: "continuum.treasury", label: "treasury", value: extra.treasury, operatorManaged: false }]
        : []),
    ],
    dataRecords: [],
    agentRegistrations: [],
  });
}

function passingVerify() {
  return async () => ({
    passed: true,
    checks: [
      { name: "rotation_by_guardian", passed: true, status: "pass" as const, detail: "rotation signed by the guardian" },
      { name: "attack_refused", passed: true, status: "pass" as const, detail: "refused" },
      { name: "old_authority_rejected", passed: true, status: "pass" as const, detail: "retired key refused" },
      { name: "permitted_payment", passed: true, status: "pass" as const, detail: "payment confirmed" },
      { name: "treasury_reconciliation", passed: true, status: "pass" as const, detail: "window matches" },
      { name: "identity_continuity", passed: true, status: "pass" as const, detail: "records match" },
    ],
    treasuryBalanceAfter: 0n,
    identityContinuityVerified: true,
  });
}

function bannerStep(id: string, status: CheckStep["status"], read = ""): CheckStep {
  return { id, title: id, status, read, hosts: [] };
}

test("the banner fails a current document with no anchor, and marks a consistent older document legacy", () => {
  const current = [
    bannerStep("document", "pass"),
    bannerStep("signer", "pass"),
    bannerStep("anchor", "fail", "no HCS reference"),
    bannerStep("rotation_by_guardian", "pass"),
    bannerStep("attack_refused", "pass"),
    bannerStep("old_authority_rejected", "pass"),
    bannerStep("permitted_payment", "pass"),
    bannerStep("treasury_reconciliation", "pass"),
    bannerStep("identity_continuity", "pass"),
  ];
  assert.equal(verdictBanner(current, false).kind, "fail");
  assert.equal(verdictBanner(current, false).label, "FAIL");

  const older = [
    bannerStep("document", "pass"),
    bannerStep("signer", "pass"),
    bannerStep("anchor", "pass"),
    bannerStep("rotation_by_guardian", "pass"),
    bannerStep("attack_refused", "skipped", REFUSED_CALL_SKIP_DETAIL),
    bannerStep("old_authority_rejected", "pass"),
    bannerStep("permitted_payment", "pass"),
    bannerStep("treasury_reconciliation", "pass"),
    bannerStep("identity_continuity", "pass"),
  ];
  const legacy = verdictBanner(older, true);
  assert.equal(legacy.kind, "legacy");
  assert.equal(legacy.label, "LEGACY");
  assert.match(legacy.text, /^legacy: issued before the refused-call field; \d+ of \d+ checks re-verified$/);

  const gap = verdictBanner(
    older.map((s) => (s.id === "identity_continuity" ? bannerStep(s.id, "skipped", "no ENS name") : s)),
    true,
  );
  assert.equal(gap.kind, "incomplete");

  const allPass = older.map((s) => (s.id === "attack_refused" ? bannerStep(s.id, "pass") : s));
  const pass = verdictBanner(allPass, false);
  assert.equal(pass.kind, "pass");
  assert.match(pass.text, /8 of 8/);
});

test("a current document with the anchor removed fails, an older one is legacy, a changed balance fails", async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const full = baseAtt({
    attestationId: "att_283164d8e49d488b",
    vault: VAULT,
    issuedAt: "2026-12-05T14:28:20.352Z",
    issuer: { ensName: "continuum-security.eth", signer: account.address },
    hcsReference: {
      topicId: TOPIC,
      sequenceNumber: 23,
      consensusTimestamp: "1.0",
      url: "https://hashscan.io/testnet/topic/0.0.11743343",
    },
    rejectedOldAuthorityTransaction: tx("0x" + "33".repeat(32), "reverted"),
    attackTransaction: tx("0x" + "55".repeat(32), "reverted"),
  });
  full.evidenceHash = await evidenceDigest(full);
  full.signature = await account.signMessage({ message: { raw: full.evidenceHash as `0x${string}` } });
  const { hcsReference: _removed, ...withoutAnchor } = full;
  const noAnchor = await runBrowserCheck({
    att: withoutAnchor as RecoveryAttestation,
    source: { kind: "paste" },
    ensName: "atlas.continuum-security.eth",
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT }),
    readVaultGuardian: async () => GUARDIAN,
    verify: passingVerify(),
  });
  assert.equal(noAnchor.steps.find((s) => s.id === "anchor")?.status, "fail");
  assert.equal(noAnchor.banner.kind, "fail");
  assert.equal(noAnchor.banner.label, "FAIL");
  assert.equal(noAnchor.steps.find((s) => s.id === "document")?.status, "pass");
  assert.equal(noAnchor.passed + noAnchor.failed + noAnchor.skipped, noAnchor.steps.filter((s) => s.id !== "document").length);

  const older = baseAtt({
    attestationId: "att_a5af7906c2424f61",
    vault: VAULT,
    issuedAt: "2026-12-05T11:35:32.200Z",
    issuer: { ensName: "continuum-security.eth", signer: account.address },
    hcsReference: {
      topicId: TOPIC,
      sequenceNumber: 9,
      consensusTimestamp: "1.0",
      url: "https://hashscan.io/testnet/topic/0.0.11743343",
    },
    rejectedOldAuthorityTransaction: tx("0x" + "33".repeat(32), "reverted"),
  });
  older.evidenceHash = await evidenceDigest(older);
  older.signature = await account.signMessage({ message: { raw: older.evidenceHash as `0x${string}` } });
  const body = {
    attestationId: older.attestationId,
    evidenceHash: older.evidenceHash,
    signature: older.signature,
    txs: {
      rev: older.revocationTransaction.id,
      rot: older.replacementTransaction.id,
      pay: older.verificationTransaction.id,
      rej: older.rejectedOldAuthorityTransaction!.id,
    },
  };
  const legacyRun = await runBrowserCheck({
    att: older,
    source: { kind: "paste" },
    ensName: "atlas.continuum-security.eth",
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT }),
    readVaultGuardian: async () => GUARDIAN,
    readTopic: async () => ({
      sequence_number: 9,
      consensus_timestamp: "1.0",
      message: btoa(JSON.stringify(body)),
      topic_id: TOPIC,
    }),
    verify: async () => ({
      passed: false,
      checks: [
        { name: "rotation_by_guardian", passed: true, status: "pass" as const, detail: "signed" },
        { name: "attack_refused", passed: false, status: "skip" as const, detail: REFUSED_CALL_SKIP_DETAIL },
        { name: "old_authority_rejected", passed: true, status: "pass" as const, detail: "refused" },
        { name: "permitted_payment", passed: true, status: "pass" as const, detail: "paid" },
        { name: "treasury_reconciliation", passed: true, status: "pass" as const, detail: "held" },
        { name: "identity_continuity", passed: true, status: "pass" as const, detail: "records match" },
      ],
      treasuryBalanceAfter: 0n,
      identityContinuityVerified: true,
    }),
  });
  assert.equal(legacyRun.steps.find((s) => s.id === "attack_refused")?.status, "skipped");
  assert.equal(legacyRun.steps.find((s) => s.id === "ens_update_tx")?.status, "skipped");
  assert.equal(legacyRun.banner.kind, "legacy");
  assert.equal(legacyRun.banner.label, "LEGACY");
  assert.match(legacyRun.banner.text, /legacy: issued before the refused-call field/);

  const tampered = { ...full, treasuryBalanceAfter: "1" };
  const badBalance = await runBrowserCheck({
    att: tampered,
    source: { kind: "paste" },
    ensName: "atlas.continuum-security.eth",
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT }),
    readVaultGuardian: async () => GUARDIAN,
    readTopic: async () => ({
      sequence_number: 23,
      consensus_timestamp: "1.0",
      message: btoa(JSON.stringify({ attestationId: full.attestationId, evidenceHash: full.evidenceHash })),
      topic_id: TOPIC,
    }),
    verify: passingVerify(),
  });
  assert.equal(badBalance.steps.find((s) => s.id === "signer")?.status, "fail");
  assert.equal(badBalance.banner.kind, "fail");
  assert.equal(badBalance.banner.label, "FAIL");
});

test("a name whose treasury is not this vault fails the identity and guardian steps", async () => {
  const tie = treasuryMatchesVault("0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", VAULT);
  assert.equal(tie.ok, false);
  assert.match(tie.detail, /not this attestation's vault/);
  const same = treasuryMatchesVault(VAULT, VAULT);
  assert.equal(same.ok, true);
  const guardianOk = guardianMatchesVault(GUARDIAN, GUARDIAN);
  assert.equal(guardianOk.ok, true);
  const guardianBad = guardianMatchesVault(GUARDIAN, "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
  assert.equal(guardianBad.ok, false);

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
  const other = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const mismatched = await runBrowserCheck({
    att: draft,
    source: { kind: "paste" },
    ensName: "other.continuum-security.eth",
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: other }),
    readVaultGuardian: async () => {
      throw new Error("should not read guardian() when the name is not this vault");
    },
    readTopic: async () => ({
      sequence_number: 1,
      consensus_timestamp: "1.0",
      message: btoa(JSON.stringify({ attestationId: draft.attestationId, evidenceHash: draft.evidenceHash, signature: draft.signature, txs: {} })),
      topic_id: TOPIC,
    }),
    verify: passingVerify(),
  });
  const identity = mismatched.steps.find((s) => s.id === "identity_continuity");
  const guardian = mismatched.steps.find((s) => s.id === "rotation_by_guardian");
  assert.equal(identity?.status, "fail");
  assert.match(identity?.read ?? "", /continuum.treasury/);
  assert.equal(guardian?.status, "fail");
  assert.match(guardian?.read ?? "", /continuum.treasury/);
  assert.equal(mismatched.banner.kind, "fail");

  const wrongGuardian = await runBrowserCheck({
    att: draft,
    source: { kind: "paste" },
    ensName: "atlas.continuum-security.eth",
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT }),
    readVaultGuardian: async () => other,
    readTopic: async () => ({
      sequence_number: 1,
      consensus_timestamp: "1.0",
      message: btoa(JSON.stringify({ attestationId: draft.attestationId, evidenceHash: draft.evidenceHash, signature: draft.signature, txs: {} })),
      topic_id: TOPIC,
    }),
    verify: passingVerify(),
  });
  assert.equal(wrongGuardian.steps.find((s) => s.id === "rotation_by_guardian")?.status, "fail");
  assert.match(wrongGuardian.steps.find((s) => s.id === "rotation_by_guardian")?.read ?? "", /guardian\(\)/);
  assert.equal(wrongGuardian.steps.find((s) => s.id === "identity_continuity")?.status, "pass");
});

test("HCS body decode rejects a non-object payload", () => {
  const bad = decodeHcsBody(btoa("[]"));
  assert.equal(bad.ok, false);
  const good = decodeHcsBody(btoa(JSON.stringify({ attestationId: "att_x" })));
  assert.equal(good.ok, true);
});
