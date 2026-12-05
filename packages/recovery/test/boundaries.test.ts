/**
 * Security-boundary tests for the independent verifier and the HCS read-back.
 * These exercise the checks themselves (address filter, revert decoding, mirror-derived
 * balances, anchored tx ids) without a network.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { encodeAbiParameters, encodeErrorResult, encodeEventTopics, parseAbi, stringToHex, type Hex } from "viem";
import type { RecoveryAttestation, TxRef } from "@continuum/shared";
import { topicMessagePath } from "../src/mirror.ts";
import {
  balanceBeforeTimestamp,
  checkLabel,
  compareAnchoredTxs,
  decodeVaultRevert,
  finishedCheck,
  legacyConsistent,
  legacyOutcome,
  predatesRefusedCallField,
  LEGACY_OUTCOME_PREFIX,
  REFUSED_CALL_SKIP_DETAIL,
  refusedCallInWindow,
  rotationByGuardian,
  skippedCheck,
  withLegacyOutcome,
  sumVaultFlows,
  vaultLogs,
} from "../src/boundaries.ts";
import { VAULT_ABI } from "../src/vault-abi.ts";

const VAULT = "0xaa371836a5af0f049e32be72ddeb81a865610b4a";
const OTHER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const PREV = "0x1111111111111111111111111111111111111111";
const NEXT = "0x2222222222222222222222222222222222222222";
const BY = "0x3333333333333333333333333333333333333333";
const PAYEE = "0xa1e4178340ef854bb3d127bcdba57a41dfcdf8df";

const SWAP_HBAR = stringToHex("SWAP_HBAR_FOR_TOKENS", { size: 32 });
const SWAP_TOKEN = stringToHex("SWAP_TOKENS_FOR_HBAR", { size: 32 });

function rotatedData(): Hex {
  return encodeAbiParameters([{ type: "uint64" }, { type: "string" }], [2n, "exercise"]);
}

function paymentData(amount: bigint): Hex {
  return encodeAbiParameters([{ type: "uint256" }, { type: "string" }], [amount, "pay"]);
}

function rotationTopics() {
  return encodeEventTopics({
    abi: parseAbi([
      "event ExecutorRotated(address indexed previous, address indexed replacement, uint64 credentialVersion, address indexed by, string reason)",
    ]),
    eventName: "ExecutorRotated",
    args: { previous: PREV, replacement: NEXT, by: BY },
  });
}

test("vault log filter drops an identical event emitted by another contract", () => {
  const topics = rotationTopics();
  const logs = [
    { address: OTHER, data: rotatedData(), topics },
    { address: VAULT.toUpperCase(), data: rotatedData(), topics },
  ];
  const kept = vaultLogs(logs, VAULT);
  assert.equal(kept.length, 1);
  assert.equal(kept[0]!.address.toLowerCase(), VAULT);
});

test("vault log filter rejects a tx whose only matching event is not from the vault", () => {
  const logs = [{ address: OTHER, data: rotatedData(), topics: rotationTopics() }];
  assert.equal(vaultLogs(logs, VAULT).length, 0);
});

test("revert 0xc32d1d76 decodes to NotExecutor and is accepted", () => {
  const decoded = decodeVaultRevert("0xc32d1d76");
  assert.equal(decoded?.errorName, "NotExecutor");
  assert.equal(decoded?.accepted, true);
});

test("only NotExecutor proves the retired key was refused", () => {
  const notExecutor = encodeErrorResult({ abi: parseAbi(["error NotExecutor()"]), errorName: "NotExecutor" });
  assert.equal(decodeVaultRevert(notExecutor)?.accepted, true);
  // A recipient refusal says nothing about whether the key still has authority.
  const allowed = encodeErrorResult({
    abi: VAULT_ABI,
    errorName: "RecipientNotAllowed",
    args: [PAYEE],
  });
  assert.equal(decodeVaultRevert(allowed)?.accepted, false);

  const frozen = encodeErrorResult({ abi: parseAbi(["error VaultFrozen()"]), errorName: "VaultFrozen" });
  // VaultFrozen is a real revert, but not proof the old authority was rejected.
  const asForeign = decodeVaultRevert(frozen);
  assert.equal(asForeign, undefined);

  const outOfGas = decodeVaultRevert("0x");
  assert.equal(outOfGas, undefined);
  assert.equal(decodeVaultRevert("out of gas"), undefined);
  assert.equal(decodeVaultRevert(null), undefined);
});

test("treasury uses mirror transfers and vault events, not caller figures", () => {
  const rotationTs = "1796466512.442072104";
  const transfers = [
    { consensusTimestamp: "1796466054.779015365", amount: 3_000_000_000n, result: "SUCCESS" },
    { consensusTimestamp: "1796466293.368898104", amount: -10_000_000n, result: "SUCCESS" },
    // a failed transfer before the rotation must not move the balance
    { consensusTimestamp: "1796466400.000000000", amount: -500_000_000n, result: "CONTRACT_REVERT_EXECUTED" },
    // a transfer at or after the rotation is not "before"
    { consensusTimestamp: rotationTs, amount: -1n, result: "SUCCESS" },
  ];
  assert.equal(balanceBeforeTimestamp(transfers, rotationTs), 2_990_000_000n);

  const flows = sumVaultFlows({
    payments: [{ amount: 10_000_000n }, { amount: 10_000_000n }],
    deposits: [{ amount: 4_000_000_000n }],
    sweeps: [{ amount: 1_000_000n }],
    defi: [
      { action: SWAP_HBAR, amountIn: 200_000_000n, amountOut: 6291n, target: "0x0000000000000000000000000000000000068d1a" },
      { action: SWAP_TOKEN, amountIn: 1000n, amountOut: 50_000_000n, target: "0x0000000000000000000000000000000000068d1a" },
      // an unrelated action must not count as an HBAR flow
      { action: stringToHex("OTHER", { size: 32 }), amountIn: 9n, amountOut: 9n, target: OTHER },
    ],
    swapHbarForTokens: SWAP_HBAR,
    swapTokensForHbar: SWAP_TOKEN,
  });
  assert.equal(flows.paymentOut, 20_000_000n);
  assert.equal(flows.depositIn, 4_000_000_000n);
  assert.equal(flows.sweepOut, 1_000_000n);
  assert.equal(flows.defiHbarOut, 200_000_000n);
  assert.equal(flows.defiHbarIn, 50_000_000n);
  // Inflating a caller-supplied outflow cannot change this sum: there is no caller input.
  const expected =
    balanceBeforeTimestamp(transfers, rotationTs) -
    flows.paymentOut -
    flows.sweepOut -
    flows.defiHbarOut +
    flows.depositIn +
    flows.defiHbarIn;
  assert.equal(expected, 6_819_000_000n);
});

test("payment event data from a non-vault log is excluded before the sum", () => {
  const payTopic = encodeEventTopics({
    abi: parseAbi(["event Payment(address indexed executor, address indexed recipient, uint256 amount, string memo)"]),
    eventName: "Payment",
    args: { executor: NEXT, recipient: PAYEE },
  });
  const logs = [
    { address: OTHER, data: paymentData(9_000_000_000n), topics: payTopic },
    { address: VAULT, data: paymentData(10_000_000n), topics: payTopic },
  ];
  const kept = vaultLogs(logs, VAULT);
  assert.equal(kept.length, 1);
  assert.equal(kept[0]!.data, paymentData(10_000_000n));
});

function tx(id: string): TxRef {
  return { network: "hedera-testnet", id, url: `https://hashscan.io/testnet/transaction/${id}`, status: "success" };
}

function att(over: Partial<RecoveryAttestation> = {}): RecoveryAttestation {
  return {
    attestationId: "att_test",
    agentId: "atlas",
    incidentId: "inc_test",
    testScenario: "controlled_executor_key_compromise",
    configurationHash: "00",
    previousExecutionAccount: PREV,
    replacementExecutionAccount: NEXT,
    revocationTransaction: tx("0xrev"),
    replacementTransaction: tx("0xrot"),
    verificationTransaction: tx("0xpay"),
    rejectedOldAuthorityTransaction: tx("0xrej"),
    ensUpdateTransaction: tx("0xens"),
    attackTransaction: { ...tx("0xatk"), status: "reverted" },
    treasuryBalanceBefore: "1",
    treasuryBalanceAfter: "1",
    recoveryDurationMs: 1,
    identityContinuityVerified: false,
    testResult: "passed",
    checks: [],
    evidenceHash: "aa",
    issuer: { ensName: "continuum", signer: BY },
    issuedAt: "2026-12-05T00:00:00.000Z",
    expiresAt: "2027-01-04T00:00:00.000Z",
    limitations: ["test"],
    ...over,
  };
}

test("HCS read-back requires the anchored txs map to match the attestation refs", () => {
  const a = att();
  const match = compareAnchoredTxs(
    { rev: "0xrev", rot: "0xrot", pay: "0xpay", rej: "0xrej", ens: "0xens", atk: "0xatk" },
    a,
  );
  assert.equal(match.passed, true);

  const swapped = compareAnchoredTxs(
    { rev: "0xrev", rot: "0xrot", pay: "0xsomeone-else", rej: "0xrej", ens: "0xens", atk: "0xatk" },
    a,
  );
  assert.equal(swapped.passed, false);
  assert.match(swapped.detail, /pay:/);

  const missing = compareAnchoredTxs({ rev: "0xrev", rot: "0xrot", pay: "0xpay" }, a);
  assert.equal(missing.passed, false);

  // A message published before the refused-call field has no atk key. That is not a mismatch.
  const older = compareAnchoredTxs(
    { rev: "0xrev", rot: "0xrot", pay: "0xpay", rej: "0xrej", ens: "0xens" },
    a,
  );
  assert.equal(older.passed, true);
  assert.match(older.detail, /atk not anchored \(message predates the field\)/);
  assert.doesNotMatch(older.detail, /\([^)]*\batk\b[^)]*\)/);

  const wrongAtk = compareAnchoredTxs(
    { rev: "0xrev", rot: "0xrot", pay: "0xpay", rej: "0xrej", ens: "0xens", atk: "0xother" },
    a,
  );
  assert.equal(wrongAtk.passed, false);

  const extra = compareAnchoredTxs(
    { rev: "0xrev", rot: "0xrot", pay: "0xpay", rej: "0xrej", ens: "0xens", atk: "0xatk", extra: "0xno" },
    a,
  );
  assert.equal(extra.passed, false);

  const absent = compareAnchoredTxs(undefined, a);
  assert.equal(absent.passed, false);
});

test("a document without the refused-call field gets one legacy outcome, not a pass or a failure", () => {
  const full = [
    finishedCheck("rotation_event", true, "confirmed"),
    finishedCheck("attack_refused", true, "refused"),
  ];
  const fullResult = withLegacyOutcome(full, false);
  assert.equal(fullResult.passed, true);
  assert.equal(fullResult.outcome, undefined);

  const legacy = [
    finishedCheck("rotation_event", true, "confirmed"),
    skippedCheck("attack_refused", REFUSED_CALL_SKIP_DETAIL),
    finishedCheck("expiry", true, "valid"),
  ];
  const legacyResult = withLegacyOutcome(legacy, true);
  // A legacy document is never reported as passed, even when its only gap is the refused call.
  assert.equal(legacyResult.passed, false);
  assert.equal(legacyResult.outcome, legacyOutcome(legacy));
  assert.equal(legacyResult.outcome, `${LEGACY_OUTCOME_PREFIX}; 2 of 3 checks re-verified`);
  assert.equal(legacyResult.checks.find((c) => c.name === "attack_refused")?.status, "skip");
  assert.equal(legacyResult.checks.find((c) => c.name === "attack_refused")?.passed, false);

  const broken = [...legacy, finishedCheck("evidence_sent_to_vault", false, "target mismatch")];
  const brokenResult = withLegacyOutcome(broken, true);
  assert.equal(brokenResult.passed, false);
  assert.match(brokenResult.outcome ?? "", new RegExp(`^${LEGACY_OUTCOME_PREFIX}`));
  assert.match(brokenResult.outcome ?? "", /2 of 4 checks re-verified; 1 failed/);
});

test("a run with a skipped check, or no checks at all, does not pass", () => {
  const withSkip = [finishedCheck("rotation_event", true, "confirmed"), skippedCheck("rotation_by_guardian", "no guardian")];
  assert.equal(withLegacyOutcome(withSkip, false).passed, false);
  assert.equal(withLegacyOutcome([], false).passed, false);
  const onlySkips = [skippedCheck("rotation_by_guardian", "rotation transaction could not be read"), skippedCheck("attack_refused", "vault unknown")];
  assert.equal(withLegacyOutcome(onlySkips, false).passed, false);
  assert.equal(withLegacyOutcome(onlySkips, true).passed, false);
});

test("legacy is decided by issue time: a later document without the refused call is not legacy", () => {
  assert.equal(predatesRefusedCallField({ issuedAt: "2026-12-05T11:35:32.200Z" }), true);
  assert.equal(predatesRefusedCallField({ issuedAt: "2026-12-05T14:28:20.352Z" }), false);
  assert.equal(predatesRefusedCallField({ issuedAt: "2026-12-05T11:00:00.000Z", attackTransaction: {} }), false);
  // The verifier's own input has no issue time: treated as legacy, which never passes.
  assert.equal(predatesRefusedCallField({}), true);
});

test("a legacy document is consistent only when the refused call is its sole gap", () => {
  const ok = [finishedCheck("rotation_event", true, "confirmed"), skippedCheck("attack_refused", REFUSED_CALL_SKIP_DETAIL)];
  assert.equal(legacyConsistent(ok), true);
  const otherSkip = [...ok, skippedCheck("identity_continuity", "no ENS name")];
  assert.equal(legacyConsistent(otherSkip), false);
  assert.match(legacyOutcome(otherSkip), /1 not checked/);
});

test("topic message path encodes both segments and refuses a walk", () => {
  assert.equal(topicMessagePath("0.0.11743343", 23), "/api/v1/topics/0.0.11743343/messages/23");
  assert.throws(() => topicMessagePath("1/../../../0.0.X", 1), /not a Hedera topic id/);
  assert.throws(() => topicMessagePath("0.0.1", 0), /not a positive integer/);
  assert.throws(() => topicMessagePath("0.0.1", 1.5), /not a positive integer/);
  assert.throws(() => topicMessagePath("0.0.1", Number.NaN), /not a positive integer/);
});

test("rotation_by_guardian requires the event signer and the tx sender", () => {
  const ok = rotationByGuardian({ eventBy: BY, txFrom: BY, guardian: BY });
  assert.equal(ok.passed, true);

  const other = "0x4444444444444444444444444444444444444444";
  assert.equal(rotationByGuardian({ eventBy: other, txFrom: BY, guardian: BY }).passed, false);
  assert.equal(rotationByGuardian({ eventBy: BY, txFrom: other, guardian: BY }).passed, false);
  assert.equal(rotationByGuardian({ eventBy: BY, txFrom: BY, guardian: undefined }).passed, false);
});

test("a refused call counts only while the previous key was executor", () => {
  const installed = "1796470479.474765104";
  const replaced = "1796472655.343133104";
  const inside = refusedCallInWindow({
    callTimestamp: "1796472641.663268104",
    installedAt: installed,
    replacedAt: replaced,
  });
  assert.equal(inside.inWindow, true);

  const beforeInstall = refusedCallInWindow({
    callTimestamp: "1796470479.474765104",
    installedAt: installed,
    replacedAt: replaced,
  });
  assert.equal(beforeInstall.inWindow, false);
  assert.match(beforeInstall.detail, /not after/);

  const afterReplace = refusedCallInWindow({
    callTimestamp: replaced,
    installedAt: installed,
    replacedAt: replaced,
  });
  assert.equal(afterReplace.inWindow, false);
  assert.match(afterReplace.detail, /not before/);

  // First executor: no installing rotation, so only the upper bound applies.
  const first = refusedCallInWindow({ callTimestamp: "1796466054.000000000", replacedAt: replaced });
  assert.equal(first.inWindow, true);
});

test("a skipped check is recorded as SKIP and is not a pass", () => {
  const skipped = skippedCheck("identity_continuity", "no ENS name supplied, so identity continuity was not checked");
  assert.equal(skipped.passed, false);
  assert.equal(skipped.status, "skip");
  assert.equal(checkLabel(skipped), "SKIP");

  const failed = finishedCheck("attack_refused", false, "outside the window");
  assert.equal(failed.status, "fail");
  assert.equal(checkLabel(failed), "FAIL");

  const passed = finishedCheck("rotation_by_guardian", true, "signed by the guardian");
  assert.equal(passed.status, "pass");
  assert.equal(checkLabel(passed), "PASS");

  // A caller that forgets the status still must not print SKIP as PASS.
  assert.equal(checkLabel({ passed: false }), "FAIL");
});

test("consensus timestamps order exactly and the next one closes a window inclusively", async () => {
  const { timestampNanos, nextTimestamp } = await import("../src/boundaries.ts");
  assert.ok(timestampNanos("1796468365.115242347") > timestampNanos("1796468361.170759104"));
  assert.ok(timestampNanos("10.000000002") > timestampNanos("9.999999999"));
  assert.equal(nextTimestamp("1796468365.115242347"), "1796468365.115242348");
  assert.equal(nextTimestamp("9.999999999"), "10.000000000");
});
