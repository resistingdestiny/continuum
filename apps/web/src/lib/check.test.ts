/**
 * Browser check logic, with fakes. No network, no keys, no transactions.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { namehash, normalize } from "viem/ens";
import type { RecoveryAttestation } from "@continuum/shared/schemas";
import { evidenceDigest } from "@continuum/recovery/digest";
import { legacyOutcome, REFUSED_CALL_SKIP_DETAIL, withLegacyOutcome } from "@continuum/recovery/boundaries";
import {
  applySuggestion,
  chainStep,
  checkAnchor,
  createHostLog,
  decodeHcsBody,
  ensUpdateTouchedName,
  fetchEnsSuggestion,
  balanceAfterStep,
  countedSteps,
  guardianMatchesVault,
  legacyCountSteps,
  nameTreasuryTie,
  planChainChecks,
  resolveVault,
  runBrowserCheck,
  SERVER_CHECK_IDS,
  signerMatches,
  suggestEnsName,
  topicIdFromEns,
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
    // The ENS update the exercise sent; the page uses a typed name only if this wrote it.
    ensUpdateTransaction: tx("0x" + "66".repeat(32)),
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

test("topic record requires the hedera:testnet form", () => {
  assert.equal(topicIdFromEns("hedera:testnet:0.0.11743343").id, TOPIC);
  assert.equal(topicIdFromEns("0.0.11743343").id, undefined);
  assert.match(topicIdFromEns("0.0.11743343").reason ?? "", /hedera:testnet:0\.0\.N/);
  assert.equal(topicIdFromEns(null).id, undefined);
  assert.match(topicIdFromEns("eip155:1:0.0.1").reason ?? "", /hedera:testnet:0\.0\.N/);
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
      ens: draft.ensUpdateTransaction!.id,
    },
  };
  const log = createHostLog();
  const opts: RunCheckOptions = {
    att: draft,
    source: { kind: "paste" },
    ensName: "atlas.continuum-security.eth",
    readEnsUpdateLogs: async () => touchedLogs("atlas.continuum-security.eth"),
    readEnsResolver: async () => null,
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
    readBalanceCurrent: async () => 90n,
    readContractResult: async () => {
      throw new Error("not used");
    },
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
  assert.match(byId.get("rotation_by_guardian")?.read ?? "", /matches the vault's guardian\(\)/);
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
    readBalanceCurrent: async () => {
      throw new Error("not used");
    },
    readContractResult: async () => {
      throw new Error("not used");
    },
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
    readEnsUpdateLogs: async () => touchedLogs("atlas.continuum-security.eth"),
    readEnsResolver: async () => null,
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
        { key: "continuum.attestation-topic", label: "topic", value: `hedera:testnet:${TOPIC}`, operatorManaged: false },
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
    readBalanceCurrent: async () => 90n,
    readBalanceSnapshot: async () => {
      throw new Error("not used");
    },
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

/** Receipt logs of an ENS update transaction that wrote records for this name. */
function touchedLogs(name: string) {
  return [{ topics: ["0x" + "ab".repeat(32), namehash(normalize(name))] }];
}

function ensReader(signer: string, extra: { guardian?: string; treasury?: string; topic?: string | null } = {}) {
  const topic = extra.topic === undefined ? `hedera:testnet:${TOPIC}` : extra.topic;
  return async (name: string) => ({
    name,
    resolvedAt: new Date(),
    blockNumber: 1n,
    address: null,
    hederaAddress: null,
    records: [
      { key: "continuum.attestation-signer", label: "signer", value: signer, operatorManaged: false },
      ...(topic !== null
        ? [{ key: "continuum.attestation-topic", label: "topic", value: topic, operatorManaged: false }]
        : []),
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

/** Like the real verifier, the guardian step is skipped when no guardian address is given. */
function passingVerify() {
  return async (_input: unknown, endpoints?: { guardianAddress?: string }) => ({
    passed: true,
    checks: [
      endpoints?.guardianAddress
        ? { name: "rotation_by_guardian", passed: true, status: "pass" as const, detail: "rotation signed by the guardian" }
        : { name: "rotation_by_guardian", passed: false, status: "skip" as const, detail: "no guardian address supplied" },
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
  assert.match(legacy.text, /^legacy: issued before the refused-call field; \d+ of \d+ chain checks re-verified$/);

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
    readEnsUpdateLogs: async () => touchedLogs("atlas.continuum-security.eth"),
    readEnsResolver: async () => null,
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT }),
    readVaultGuardian: async () => GUARDIAN,
    readBalanceCurrent: async () => 90n,
    readContractResult: async () => {
      throw new Error("not used");
    },
    verify: passingVerify(),
  });
  assert.equal(noAnchor.steps.find((s) => s.id === "anchor")?.status, "fail");
  assert.equal(noAnchor.banner.kind, "fail");
  assert.equal(noAnchor.banner.label, "FAIL");
  assert.equal(noAnchor.steps.find((s) => s.id === "document")?.status, "pass");
  assert.equal(noAnchor.passed + noAnchor.failed + noAnchor.skipped, countedSteps(noAnchor.steps).length);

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
      ens: older.ensUpdateTransaction!.id,
    },
  };
  const legacyRun = await runBrowserCheck({
    att: older,
    source: { kind: "paste" },
    ensName: "atlas.continuum-security.eth",
    readEnsUpdateLogs: async () => touchedLogs("atlas.continuum-security.eth"),
    readEnsResolver: async () => null,
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT }),
    readVaultGuardian: async () => GUARDIAN,
    readTopic: async () => ({
      sequence_number: 9,
      consensus_timestamp: "1.0",
      message: btoa(JSON.stringify(body)),
      topic_id: TOPIC,
    }),
    readBalanceCurrent: async () => 90n,
    readContractResult: async () => {
      throw new Error("not used");
    },
    verify: async () => ({
      passed: false,
      checks: [
        { name: "previous_executor_revoked", passed: true, status: "pass" as const, detail: "revoked" },
        { name: "rotation_by_guardian", passed: true, status: "pass" as const, detail: "signed" },
        { name: "rotation_event", passed: true, status: "pass" as const, detail: "event" },
        { name: "executor_is_replacement", passed: true, status: "pass" as const, detail: "replaced" },
        { name: "credential_version_advanced", passed: true, status: "pass" as const, detail: "advanced" },
        { name: "attack_refused", passed: false, status: "skip" as const, detail: REFUSED_CALL_SKIP_DETAIL },
        { name: "old_authority_rejected", passed: true, status: "pass" as const, detail: "refused" },
        { name: "permitted_payment", passed: true, status: "pass" as const, detail: "paid" },
        { name: "treasury_reconciliation", passed: true, status: "pass" as const, detail: "held" },
        { name: "treasury_assets_retained", passed: true, status: "pass" as const, detail: "held" },
        { name: "identity_continuity", passed: true, status: "pass" as const, detail: "records match" },
      ],
      treasuryBalanceAfter: 0n,
      identityContinuityVerified: true,
    }),
  });
  assert.equal(legacyRun.steps.find((s) => s.id === "attack_refused")?.status, "skipped");
  assert.equal(legacyRun.banner.kind, "legacy");
  assert.equal(legacyRun.banner.label, "LEGACY");
  assert.match(legacyRun.banner.text, /legacy: issued before the refused-call field/);
  const serverChecks = legacyCountSteps(legacyRun.steps).map((s) => ({
    name: s.id,
    passed: s.status === "pass",
    status: (s.status === "skipped" ? "skip" : s.status) as "pass" | "fail" | "skip",
    detail: s.read,
  }));
  assert.equal(serverChecks.length, 11);
  // The browser outcome names the list it counts: the verifier's chain checks. The
  // server's paid verifier counts a longer list of document checks.
  assert.equal(legacyRun.banner.text, legacyOutcome(serverChecks).replace("checks re-verified", "chain checks re-verified"));
  assert.match(legacyRun.banner.text, /10 of 11 chain checks re-verified/);
  assert.equal(legacyRun.steps.some((s) => s.id === "document" && serverChecks.some((c) => c.name === "document")), false);
  assert.equal(serverChecks.some((c) => c.name === "signer" || c.name === "anchor"), false);

  const tampered = { ...full, treasuryBalanceAfter: "1" };
  const badBalance = await runBrowserCheck({
    att: tampered,
    source: { kind: "paste" },
    ensName: "atlas.continuum-security.eth",
    readEnsUpdateLogs: async () => touchedLogs("atlas.continuum-security.eth"),
    readEnsResolver: async () => null,
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT }),
    readVaultGuardian: async () => GUARDIAN,
    readBalanceCurrent: async () => 1n,
    readContractResult: async () => {
      throw new Error("not used");
    },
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

  // Continuum's ENS name unreadable: the document is still checked against its own
  // signature, so every changed document fails, and nothing reaches LEGACY or PASS.
  const ensDown = async () => {
    throw new Error("sepolia rpc 429");
  };
  const runEnsDown = (att: RecoveryAttestation, seq: number, message: unknown) =>
    runBrowserCheck({
      att,
      source: { kind: "paste" },
      ensName: "",
      readEns: ensDown,
      readVaultGuardian: async () => GUARDIAN,
      readBalanceCurrent: async () => 90n,
      readContractResult: async () => {
        throw new Error("not used");
      },
      readTopic: async () => ({
        sequence_number: seq,
        consensus_timestamp: "1.0",
        message: btoa(JSON.stringify(message)),
        topic_id: TOPIC,
      }),
      verify: passingVerify(),
    });
  const alteredOlder = await runEnsDown({ ...older, agentId: "someone-else", treasuryBalanceAfter: "1" }, 9, body);
  assert.equal(alteredOlder.steps.find((s) => s.id === "signer")?.status, "fail");
  assert.equal(alteredOlder.banner.kind, "fail");
  const backdated = { ...full, issuedAt: "2026-12-05T11:00:00.000Z" } as RecoveryAttestation;
  delete (backdated as { attackTransaction?: unknown }).attackTransaction;
  const backdatedRun = await runEnsDown(backdated, 23, { attestationId: full.attestationId, evidenceHash: full.evidenceHash });
  assert.equal(backdatedRun.steps.find((s) => s.id === "signer")?.status, "fail");
  assert.equal(backdatedRun.banner.kind, "fail");
  const badSignature = await runEnsDown({ ...full, signature: "0xdeadbeef" }, 23, { attestationId: full.attestationId, evidenceHash: full.evidenceHash });
  assert.equal(badSignature.steps.find((s) => s.id === "signer")?.status, "fail");
  assert.equal(badSignature.banner.kind, "fail");
  const otherSigner = privateKeyToAccount(generatePrivateKey());
  const wrongSigner = await runEnsDown(
    { ...full, signature: await otherSigner.signMessage({ message: { raw: full.evidenceHash as `0x${string}` } }) },
    23,
    { attestationId: full.attestationId, evidenceHash: full.evidenceHash },
  );
  assert.equal(wrongSigner.steps.find((s) => s.id === "signer")?.status, "fail");
  assert.equal(wrongSigner.banner.kind, "fail");
  // The unchanged older document, ENS unreadable: its signer is not confirmed, so not LEGACY.
  const olderEnsDown = await runEnsDown(older, 9, body);
  assert.equal(olderEnsDown.steps.find((s) => s.id === "signer")?.status, "skipped");
  assert.equal(olderEnsDown.banner.kind, "incomplete");
});

test("a name that now points at another vault is incomplete, and a wrong guardian on this vault fails", async () => {
  const other = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const moved = nameTreasuryTie(other, VAULT);
  assert.equal(moved.moved, true);
  assert.equal(moved.tied, false);
  assert.equal(moved.detail, `the name has since moved to vault ${other}; this attestation is for vault ${VAULT}`);
  const same = nameTreasuryTie(VAULT, VAULT);
  assert.equal(same.tied, true);
  assert.equal(same.moved, false);
  const guardianOk = guardianMatchesVault(GUARDIAN, GUARDIAN);
  assert.equal(guardianOk.ok, true);
  const guardianBad = guardianMatchesVault(GUARDIAN, other);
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
    ensUpdateTransaction: {
      network: "sepolia",
      id: "0x" + "66".repeat(32),
      url: "https://sepolia.etherscan.io/tx/0x" + "66".repeat(32),
      status: "success",
    },
    checks: [{ name: "rotation_by_guardian", passed: true, detail: `rotation signed by guardian ${GUARDIAN}` }],
  });
  draft.evidenceHash = await evidenceDigest(draft);
  draft.signature = await account.signMessage({ message: { raw: draft.evidenceHash as `0x${string}` } });
  const anchored = {
    attestationId: draft.attestationId,
    evidenceHash: draft.evidenceHash,
    signature: draft.signature,
    txs: {
      rev: draft.revocationTransaction.id,
      rot: draft.replacementTransaction.id,
      pay: draft.verificationTransaction.id,
      rej: draft.rejectedOldAuthorityTransaction!.id,
      atk: draft.attackTransaction!.id,
      ens: draft.ensUpdateTransaction!.id,
    },
  };
  const movedName = "other.continuum-security.eth";
  const movedLog = [{ topics: ["0x" + "ab".repeat(32), namehash(normalize(movedName))] }];
  const otherLog = [{ topics: ["0x" + "ab".repeat(32), namehash(normalize("someone-else.eth"))] }];
  const shared = {
    att: draft,
    readEnsResolver: async (): Promise<string | null> => null,
    source: { kind: "paste" } as const,
    readVaultGuardian: async (vault: string) => {
      assert.equal(vault, VAULT, "guardian() is read from the document's vault, not the name's");
      return GUARDIAN;
    },
    readBalanceCurrent: async () => 90n,
    readContractResult: async (): Promise<never> => {
      throw new Error("not used");
    },
    readTopic: async () => ({
      sequence_number: 1,
      consensus_timestamp: "1.0",
      message: btoa(JSON.stringify(anchored)),
      topic_id: TOPIC,
    }),
    verify: passingVerify(),
  };
  // The receipt has a resolver log for this name's node: a confirmed move, so the name
  // checks are skipped and the verdict is incomplete.
  const mismatched = await runBrowserCheck({
    ...shared,
    ensName: movedName,
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: other }),
    readEnsUpdateLogs: async () => movedLog,
    readEnsResolver: async () => null,
  });
  const identity = mismatched.steps.find((s) => s.id === "identity_continuity");
  const guardian = mismatched.steps.find((s) => s.id === "rotation_by_guardian");
  assert.equal(identity?.status, "skipped");
  assert.match(identity?.read ?? "", /has since moved to vault/);
  assert.equal(guardian?.status, "pass", "the guardian check does not depend on where the name points now");
  assert.match(guardian?.read ?? "", /this attestation is for vault/);
  assert.equal(mismatched.banner.kind, "incomplete");
  assert.equal(mismatched.banner.label, "INCOMPLETE");
  assert.match(mismatched.banner.text, /has since moved to vault/);
  assert.notEqual(mismatched.banner.kind, "fail");
  assert.notEqual(mismatched.banner.kind, "pass");

  // The log helper matches only this name's node.
  assert.equal(ensUpdateTouchedName(movedName, movedLog), true);
  assert.equal(ensUpdateTouchedName(movedName, otherLog), false);
  assert.equal(ensUpdateTouchedName(movedName, []), false);

  // A receipt without a log for this name: the name is unrelated. The name is a visitor's
  // input, so only the identity step is skipped; the guardian is still checked from the vault.
  const unrelated = await runBrowserCheck({
    ...shared,
    ensName: movedName,
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: other }),
    readEnsUpdateLogs: async () => otherLog,
    readEnsResolver: async () => null,
  });
  const unIdentity = unrelated.steps.find((s) => s.id === "identity_continuity");
  const unGuardian = unrelated.steps.find((s) => s.id === "rotation_by_guardian");
  assert.equal(unIdentity?.status, "skipped");
  assert.equal(unGuardian?.status, "pass");
  assert.match(unIdentity?.read ?? "", /not the name this attestation updated/);
  assert.equal(unrelated.banner.kind, "incomplete");

  // An unreadable receipt: neither moved nor tied, so the name checks are skipped and
  // the verdict is incomplete without the moved sentence.
  const unreadable = await runBrowserCheck({
    ...shared,
    ensName: movedName,
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: other }),
    readEnsUpdateLogs: async () => {
      throw new Error("rpc down");
    },
    readEnsResolver: async () => null,
  });
  const urIdentity = unreadable.steps.find((s) => s.id === "identity_continuity");
  assert.equal(urIdentity?.status, "skipped");
  assert.match(urIdentity?.read ?? "", /could not be read/);
  assert.equal(unreadable.steps.some((s) => /has since moved to vault/.test(s.read)), false);
  assert.equal(unreadable.banner.kind, "incomplete");
  assert.match(unreadable.banner.text, /could not be read/);
  assert.equal(/has since moved to vault/.test(unreadable.banner.text), false);

  // A document with no ENS update transaction cannot show a move: the name is not this one.
  const noTx = await runBrowserCheck({
    ...shared,
    att: { ...draft, ensUpdateTransaction: undefined } as RecoveryAttestation,
    ensName: movedName,
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: other }),
    readEnsUpdateLogs: async () => movedLog,
    readEnsResolver: async () => null,
  });
  assert.equal(noTx.steps.find((s) => s.id === "identity_continuity")?.status, "skipped");
  assert.match(noTx.steps.find((s) => s.id === "identity_continuity")?.read ?? "", /no ENS update transaction/);
  // Removing the field changes the signed document, so it fails, but not because of the name.
  const noTxFailed = noTx.steps.filter((x) => x.status === "fail").map((x) => x.id);
  assert.ok(!noTxFailed.includes("identity_continuity") && !noTxFailed.includes("rotation_by_guardian"), noTxFailed.join(","));

  // A name with no treasury record (for example the parent name), a name that cannot be
  // read, and a guardian() read error: never FAIL on a valid proof, always INCOMPLETE.
  const unsetTreasury = await runBrowserCheck({
    ...shared,
    ensName: "continuum-security.eth",
    readEns: ensReader(account.address, { guardian: GUARDIAN }),
    readEnsUpdateLogs: async () => movedLog,
    readEnsResolver: async () => null,
  });
  assert.equal(unsetTreasury.steps.find((s) => s.id === "identity_continuity")?.status, "skipped");
  assert.equal(unsetTreasury.steps.find((s) => s.id === "rotation_by_guardian")?.status, "pass");
  assert.equal(unsetTreasury.banner.kind, "incomplete");

  const unreadableName = await runBrowserCheck({
    ...shared,
    ensName: "does-not-exist.continuum-security.eth",
    // Only the typed name fails to resolve; Continuum's own name still reads.
    readEns: async (name: string) => {
      if (name === "does-not-exist.continuum-security.eth") throw new Error("resolver call failed");
      return ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT })(name);
    },
    // The attestation did update this name, but the name cannot be read now.
    readEnsUpdateLogs: async () => touchedLogs("does-not-exist.continuum-security.eth"),
    readEnsResolver: async () => null,
  });
  assert.equal(unreadableName.steps.find((s) => s.id === "identity_continuity")?.status, "skipped");
  assert.match(unreadableName.steps.find((s) => s.id === "identity_continuity")?.read ?? "", /could not read/);
  assert.equal(unreadableName.banner.kind, "incomplete");

  // ENSv2: the name's own resolver emitted the update's logs, with a record index in place
  // of the namehash. The name belongs to the document; another name's resolver does not.
  const RESOLVER = "0xBBEb038416A96EC628BeA3196b07EC81Ca576f19";
  const v2Logs = [{ address: RESOLVER.toLowerCase(), topics: ["0x" + "14".repeat(32), "0x" + "00".repeat(31) + "01"] }];
  assert.equal(ensUpdateTouchedName("atlas.continuum-security.eth", v2Logs, RESOLVER), true);
  assert.equal(ensUpdateTouchedName("atlas.continuum-security.eth", v2Logs, "0x742391c65D06E5d98E78164e34A573f8bc15572F"), false);
  assert.equal(ensUpdateTouchedName("atlas.continuum-security.eth", v2Logs), false);
  const v2Tied = await runBrowserCheck({
    ...shared,
    ensName: "atlas.continuum-security.eth",
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT }),
    readEnsUpdateLogs: async () => v2Logs,
    readEnsResolver: async (name: string) => (name === "atlas.continuum-security.eth" ? RESOLVER : "0x742391c65D06E5d98E78164e34A573f8bc15572F"),
  });
  assert.equal(v2Tied.steps.find((s) => s.id === "identity_continuity")?.status, "pass");
  assert.equal(v2Tied.banner.kind, "pass");
  const v2Spoof = await runBrowserCheck({
    ...shared,
    ensName: "spoof.example.eth",
    readEns: ensReader(account.address, { guardian: "0x000000000000000000000000000000000000bEEF", treasury: VAULT }),
    readEnsUpdateLogs: async () => v2Logs,
    readEnsResolver: async () => "0x00000000000000000000000000000000000Dead1",
  });
  assert.equal(v2Spoof.steps.find((s) => s.id === "identity_continuity")?.status, "skipped");
  assert.notEqual(v2Spoof.banner.kind, "fail");

  // Someone points their own name at this vault with a wrong guardian record. The document's
  // ENS update never wrote that name, so neither its identity nor its guardian record is used:
  // the proof is incomplete for that name, never FAIL.
  const spoofName = "spoof.example.eth";
  const spoofed = await runBrowserCheck({
    ...shared,
    ensName: spoofName,
    readEns: ensReader(account.address, { guardian: "0x000000000000000000000000000000000000bEEF", treasury: VAULT }),
    readEnsUpdateLogs: async () => movedLog,
    readEnsResolver: async () => null,
  });
  assert.equal(spoofed.steps.find((s) => s.id === "identity_continuity")?.status, "skipped");
  assert.notEqual(spoofed.steps.find((s) => s.id === "rotation_by_guardian")?.status, "fail");
  assert.equal(spoofed.banner.kind, "incomplete");

  // The same spoofed name against an older document that records no guardian: the name's
  // guardian record is not used, so the guardian step is skipped, not failed.
  const bare = { ...draft, checks: [] } as RecoveryAttestation;
  bare.evidenceHash = await evidenceDigest(bare);
  bare.signature = await account.signMessage({ message: { raw: bare.evidenceHash as `0x${string}` } });
  const spoofedBare = await runBrowserCheck({
    ...shared,
    att: bare,
    readTopic: async () => ({
      sequence_number: 1,
      consensus_timestamp: "1.0",
      message: btoa(JSON.stringify({ ...anchored, evidenceHash: bare.evidenceHash, signature: bare.signature })),
      topic_id: TOPIC,
    }),
    ensName: spoofName,
    readEns: ensReader(account.address, { guardian: "0x000000000000000000000000000000000000bEEF", treasury: VAULT }),
    readEnsUpdateLogs: async () => movedLog,
    readEnsResolver: async () => null,
  });
  assert.equal(spoofedBare.steps.find((s) => s.id === "signer")?.status, "pass");
  assert.equal(spoofedBare.steps.find((s) => s.id === "rotation_by_guardian")?.status, "skipped");
  assert.notEqual(spoofedBare.banner.kind, "fail");

  // Read errors elsewhere: the mirror node not answering for the anchor, the verifier
  // stopping, and the verifier's own ENS read failing. None is evidence against the document.
  const tiedName = { ensName: "atlas.continuum-security.eth", readEnsUpdateLogs: async () => touchedLogs("atlas.continuum-security.eth") };
  const mirrorDown = await runBrowserCheck({
    ...shared,
    ...tiedName,
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT }),
    readTopic: async () => {
      throw new Error("mirror node 503 for /api/v1/topics/x: busy");
    },
  });
  assert.equal(mirrorDown.steps.find((s) => s.id === "anchor")?.status, "skipped");
  assert.equal(mirrorDown.banner.kind, "incomplete");

  // The HCS reference is not signed, so a malformed one must fail, not read as a mirror problem.
  for (const bad of [0, -1, 1.5, "29", null]) {
    const malformed = await runBrowserCheck({
      ...shared,
      ...tiedName,
      att: { ...draft, hcsReference: { ...draft.hcsReference!, sequenceNumber: bad as unknown as number } } as RecoveryAttestation,
      readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT }),
      readTopic: async () => {
        throw new Error("topic path rejected the reference");
      },
    });
    assert.equal(malformed.steps.find((s) => s.id === "anchor")?.status, "fail", `sequenceNumber ${JSON.stringify(bad)}`);
    assert.match(malformed.steps.find((s) => s.id === "anchor")?.read ?? "", /malformed/);
    assert.equal(malformed.banner.kind, "fail");
  }
  const badTopic = await runBrowserCheck({
    ...shared,
    ...tiedName,
    att: { ...draft, hcsReference: { ...draft.hcsReference!, topicId: "0.0.x" } } as RecoveryAttestation,
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT }),
  });
  assert.equal(badTopic.steps.find((s) => s.id === "anchor")?.status, "fail");
  // Mirror answers: 400 is a failure of the reference; 429 and a network error are not.
  for (const [message, expected] of [
    ["mirror node 400 for /api/v1/topics/0.0.1/messages/2: bad request", "fail"],
    ["mirror node 429 for /api/v1/topics/0.0.1/messages/2: slow down", "skipped"],
    ["fetch failed", "skipped"],
  ] as const) {
    const answered = await runBrowserCheck({
      ...shared,
      ...tiedName,
      readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT }),
      readTopic: async () => {
        throw new Error(message);
      },
    });
    assert.equal(answered.steps.find((s) => s.id === "anchor")?.status, expected, message);
  }
  const noSuchMessage = await runBrowserCheck({
    ...shared,
    ...tiedName,
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT }),
    readTopic: async () => {
      throw new Error("mirror node 404 for /api/v1/topics/x: not found");
    },
  });
  assert.equal(noSuchMessage.steps.find((s) => s.id === "anchor")?.status, "fail");
  assert.equal(noSuchMessage.banner.kind, "fail");
  const verifierStopped = await runBrowserCheck({
    ...shared,
    ...tiedName,
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT }),
    verify: async () => {
      throw new Error("hashio 429");
    },
  });
  assert.equal(verifierStopped.steps.filter((s) => s.status === "fail").length, 0);
  assert.equal(verifierStopped.banner.kind, "incomplete");
  const ensReadFailed = await runBrowserCheck({
    ...shared,
    ...tiedName,
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT }),
    verify: async (input, endpoints) => {
      const base = await passingVerify()(input, endpoints);
      return {
        ...base,
        checks: base.checks.map((c) =>
          c.name === "identity_continuity" ? { ...c, passed: false, status: "fail" as const, detail: "ENS continuity check failed: HTTP request failed. Status: 429" } : c,
        ),
      };
    },
  });
  assert.equal(ensReadFailed.steps.find((s) => s.id === "identity_continuity")?.status, "skipped");
  assert.equal(ensReadFailed.banner.kind, "incomplete");

  // Continuum's own name unreadable: the signer is not checked, and that is incomplete, not a failure.
  const continuumDown = await runBrowserCheck({
    ...shared,
    ensName: "",
    readEns: async () => {
      throw new Error("sepolia rpc down");
    },
    readEnsUpdateLogs: async () => movedLog,
    readEnsResolver: async () => null,
  });
  assert.equal(continuumDown.steps.find((s) => s.id === "signer")?.status, "skipped");
  assert.notEqual(continuumDown.banner.kind, "fail");
  assert.notEqual(continuumDown.banner.kind, "pass");

  const guardianReadError = await runBrowserCheck({
    ...shared,
    ensName: movedName,
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: other }),
    readEnsUpdateLogs: async () => movedLog,
    readEnsResolver: async () => null,
    readVaultGuardian: async () => {
      throw new Error("hashio 503");
    },
  });
  const grGuardian = guardianReadError.steps.find((s) => s.id === "rotation_by_guardian");
  assert.equal(grGuardian?.status, "skipped");
  assert.match(grGuardian?.read ?? "", /could not be read/);
  assert.equal(guardianReadError.banner.kind, "incomplete");

  const noName = await runBrowserCheck({
    att: draft,
    source: { kind: "paste" },
    ensName: "",
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT }),
    readVaultGuardian: async () => GUARDIAN,
    readBalanceCurrent: async () => 90n,
    readContractResult: async () => {
      throw new Error("not used");
    },
    readTopic: async () => ({
      sequence_number: 1,
      consensus_timestamp: "1.0",
      message: btoa(JSON.stringify(anchored)),
      topic_id: TOPIC,
    }),
    verify: passingVerify(),
  });
  assert.equal(noName.steps.find((s) => s.id === "rotation_by_guardian")?.status, "pass", "no name: guardian still checked from the vault");

  const wrongGuardian = await runBrowserCheck({
    att: draft,
    source: { kind: "paste" },
    ensName: "atlas.continuum-security.eth",
    readEnsUpdateLogs: async () => touchedLogs("atlas.continuum-security.eth"),
    readEnsResolver: async () => null,
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT }),
    readVaultGuardian: async () => other,
    readBalanceCurrent: async () => 90n,
    readContractResult: async () => {
      throw new Error("not used");
    },
    readTopic: async () => ({
      sequence_number: 1,
      consensus_timestamp: "1.0",
      message: btoa(JSON.stringify(anchored)),
      topic_id: TOPIC,
    }),
    verify: passingVerify(),
  });
  assert.equal(wrongGuardian.steps.find((s) => s.id === "rotation_by_guardian")?.status, "fail");
  assert.match(wrongGuardian.steps.find((s) => s.id === "rotation_by_guardian")?.read ?? "", /guardian\(\)/);
  assert.equal(wrongGuardian.steps.find((s) => s.id === "identity_continuity")?.status, "pass");
  assert.equal(wrongGuardian.banner.kind, "fail");
});

test("treasury balance after passes only on a snapshot at or after the movement", async () => {
  const log = createHostLog();
  const deps = {
    movement: async () => "10.0" as string | undefined,
    snapshot: async () => ({ balance: 90n, timestamp: "10.0" }),
    current: async () => 95n,
  };
  const same = await balanceAfterStep({ treasuryBalanceAfter: "90" }, VAULT, deps, log);
  assert.equal(same.status, "pass");
  assert.match(same.read, /snapshot of vault .* at 10\.0/);
  assert.match(same.read, /same as treasuryBalanceAfter/);

  // A different balance at a valid snapshot: the vault may have moved later.
  const later = await balanceAfterStep(
    { treasuryBalanceAfter: "90" },
    VAULT,
    { ...deps, snapshot: async () => ({ balance: 10n, timestamp: "10.0" }) },
    log,
  );
  assert.equal(later.status, "skipped");
  assert.match(later.read, /Checked by signature only/);
  assert.match(later.read, /95 tinybars/);

  // A snapshot older than the permitted payment is not a check.
  const early = await balanceAfterStep(
    { treasuryBalanceAfter: "90" },
    VAULT,
    { ...deps, snapshot: async () => ({ balance: 90n, timestamp: "9.0" }) },
    log,
  );
  assert.equal(early.status, "skipped");
  assert.match(early.read, /Checked by signature only/);
  assert.match(early.read, /before the permitted payment/);

  // No movement timestamp at all: current balance is information only.
  const noMovement = await balanceAfterStep(
    { treasuryBalanceAfter: "90" },
    VAULT,
    { ...deps, movement: async () => undefined },
    log,
  );
  assert.equal(noMovement.status, "skipped");
  assert.match(noMovement.read, /Checked by signature only/);
  assert.match(noMovement.read, /95 tinybars/);

  const unread = await balanceAfterStep(
    { treasuryBalanceAfter: "90" },
    VAULT,
    {
      movement: async () => "10.0" as string | undefined,
      snapshot: async () => {
        throw new Error("mirror down");
      },
      current: async () => {
        throw new Error("mirror down");
      },
    },
    log,
  );
  assert.equal(unread.status, "skipped");
  assert.match(unread.read, /Checked by signature only/);
  assert.match(unread.read, /could not be read/);
});

test("a topic record that is not hedera:testnet fails the anchor; a missing one is a note", async () => {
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
  const body = {
    attestationId: draft.attestationId,
    evidenceHash: draft.evidenceHash,
    signature: draft.signature,
    txs: {
      rev: draft.revocationTransaction.id,
      rot: draft.replacementTransaction.id,
      pay: draft.verificationTransaction.id,
      rej: draft.rejectedOldAuthorityTransaction!.id,
      ens: draft.ensUpdateTransaction!.id,
      atk: draft.attackTransaction!.id,
    },
  };
  const shared = {
    att: draft,
    source: { kind: "paste" } as const,
    ensName: "atlas.continuum-security.eth",
    readEnsUpdateLogs: async () => touchedLogs("atlas.continuum-security.eth"),
    readEnsResolver: async () => null,
    readVaultGuardian: async () => GUARDIAN,
    readBalanceCurrent: async () => 90n,
    readContractResult: async (): Promise<never> => {
      throw new Error("not used");
    },
    readTopic: async () => ({
      sequence_number: 1,
      consensus_timestamp: "1.0",
      message: btoa(JSON.stringify(body)),
      topic_id: TOPIC,
    }),
    verify: passingVerify(),
  };
  const wrong = await runBrowserCheck({
    ...shared,
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT, topic: "0.0.11743343" }),
  });
  const wrongAnchor = wrong.steps.find((s) => s.id === "anchor");
  assert.equal(wrongAnchor?.status, "fail");
  assert.match(wrongAnchor?.read ?? "", /not hedera:testnet/);
  assert.equal(wrong.banner.kind, "fail");
  assert.equal(wrong.banner.label, "FAIL");

  const missing = await runBrowserCheck({
    ...shared,
    readEns: ensReader(account.address, { guardian: GUARDIAN, treasury: VAULT, topic: null }),
  });
  const note = missing.steps.find((s) => s.id === "ens_topic");
  assert.equal(note?.status, "skipped");
  assert.match(note?.read ?? "", /unset/);
  assert.equal(missing.steps.find((s) => s.id === "anchor")?.status, "skipped");
  assert.equal(missing.banner.kind, "incomplete");
});

test("HCS body decode rejects a non-object payload", () => {
  const bad = decodeHcsBody(btoa("[]"));
  assert.equal(bad.ok, false);
  const good = decodeHcsBody(btoa(JSON.stringify({ attestationId: "att_x" })));
  assert.equal(good.ok, true);
});

test("records that failed to read are reported as read errors, not as unset", async () => {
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
  const readErrorEns = async (name: string) => ({
    name,
    resolvedAt: new Date(),
    blockNumber: 1n,
    address: null,
    hederaAddress: null,
    records: [
      { key: "continuum.attestation-signer", label: "signer", value: null, readError: "rpc timeout", operatorManaged: false },
      { key: "continuum.attestation-topic", label: "topic", value: null, readError: "rpc timeout", operatorManaged: false },
      { key: "continuum.guardian", label: "guardian", value: null, readError: "rpc timeout", operatorManaged: false },
      { key: "continuum.treasury", label: "treasury", value: null, readError: "rpc timeout", operatorManaged: false },
    ],
    dataRecords: [],
    agentRegistrations: [],
  });
  const body = {
    attestationId: draft.attestationId,
    evidenceHash: draft.evidenceHash,
    signature: draft.signature,
    txs: {
      rev: draft.revocationTransaction.id,
      rot: draft.replacementTransaction.id,
      pay: draft.verificationTransaction.id,
      rej: draft.rejectedOldAuthorityTransaction!.id,
      ens: draft.ensUpdateTransaction!.id,
      atk: draft.attackTransaction!.id,
    },
  };
  const out = await runBrowserCheck({
    att: draft,
    source: { kind: "paste" },
    ensName: "atlas.continuum-security.eth",
    readEns: readErrorEns,
    readEnsUpdateLogs: async () => touchedLogs("atlas.continuum-security.eth"),
    readEnsResolver: async () => null,
    readVaultGuardian: async () => GUARDIAN,
    readBalanceCurrent: async () => 90n,
    readContractResult: async (): Promise<never> => {
      throw new Error("not used");
    },
    readTopic: async () => ({
      sequence_number: 1,
      consensus_timestamp: "1.0",
      message: btoa(JSON.stringify(body)),
      topic_id: TOPIC,
    }),
    verify: passingVerify(),
  });
  const signer = out.steps.find((s) => s.id === "signer");
  assert.equal(signer?.status, "skipped");
  assert.match(signer?.read ?? "", /could not be read/);
  const topic = out.steps.find((s) => s.id === "ens_topic");
  assert.equal(topic?.status, "skipped");
  assert.match(topic?.read ?? "", /could not be read/);
  const identity = out.steps.find((s) => s.id === "identity_continuity");
  assert.equal(identity?.status, "skipped");
  assert.match(identity?.read ?? "", /could not be read/);
  assert.equal(out.banner.kind, "incomplete");
});

/**
 * The page's PASS banner and the server's outcome rule must give the same answer.
 * A skipped check is not a pass on either side.
 */
test("page banner and server outcome agree when a shown check is skipped", () => {
  // The verifier's own list for a current document: every check the page shows.
  const serverChecks = SERVER_CHECK_IDS.map((name) => ({
    name,
    passed: true,
    status: "pass" as const,
    detail: "ok",
  }));

  // All-pass case: both rules say pass.
  assert.equal(withLegacyOutcome(serverChecks, false).passed, true);
  const allPassSteps = [
    bannerStep("document", "pass"),
    bannerStep("signer", "pass"),
    bannerStep("anchor", "pass"),
    ...SERVER_CHECK_IDS.map((id) => bannerStep(id, "pass")),
  ];
  assert.equal(verdictBanner(allPassSteps, false).kind, "pass");

  // Current document, but one verifier check the page also shows was skipped.
  // The server's outcome is "not passed", so the page must not say PASS either.
  const serverSkipped = withLegacyOutcome(
    serverChecks.map((c) =>
      c.name === "credential_version_advanced"
        ? { name: c.name, passed: false, status: "skip" as const, detail: "check did not run" }
        : c,
    ),
    false,
  );
  assert.equal(serverSkipped.passed, false);
  const skippedSteps = allPassSteps.map((s) =>
    s.id === "credential_version_advanced" ? bannerStep(s.id, "skipped", "check did not run") : s,
  );
  assert.notEqual(verdictBanner(skippedSteps, false).kind, "pass");
});
