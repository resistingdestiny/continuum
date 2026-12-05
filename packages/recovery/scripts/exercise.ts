/**
 * Standalone recovery exercise, end to end on real testnet transactions:
 *   leak report -> attacker withdrawal attempt (reverts) -> guardian rotateExecutor ->
 *   retired-key attempt (reverts NotExecutor) -> permitted payment by the replacement ->
 *   independent verification -> attestation on HCS -> ERC-8004 feedback (optional).
 *
 * Budget: 1.5 HBAR replacement funding + gas for ~4 contract calls (well under 10 HBAR).
 * Run: pnpm exec tsx packages/recovery/scripts/exercise.ts
 */
import {
  canonicalJson,
  env,
  formatHbar,
  hashscanTxUrl,
  loadEnv,
  newId,
  nowIso,
  sha256Hex,
} from "@continuum/shared";
import { atlas, ensureFunderBalance, guardianRotate } from "@continuum/customer-agent";
import "../src/server-env.ts";
import { recoveryVerifier } from "../src/verify.ts";
import { attestationService } from "../src/attest.ts";
import { getBalanceTinybars } from "../src/mirror.ts";
import { attachFeedbackTx, postAttestationFeedback } from "../src/erc8004.ts";

loadEnv();

const started = Date.now();
const line = (s: string) => console.log(`\n== ${s}`);

line("0. funder balance guard");
const funderBalance = await ensureFunderBalance();
console.log(`ATLAS_FUNDER balance: ${formatHbar(funderBalance)} (>= 10 HBAR required)`);

const previous = atlas.currentExecutor();
console.log(`current executor: ${previous}`);
console.log(`vault: ${atlas.vault}`);

line("1. leak report (controlled exercise)");
const leak = atlas.leakReport(previous);
console.log(leak.summary);

line("2. attacker withdrawal attempt with the leaked key (must revert)");
const attackerTx = await atlas.simulateAttackerWithdrawal(previous);
console.log(`status: ${attackerTx.status}  ${attackerTx.url}`);
if (attackerTx.status !== "reverted") throw new Error("attacker withdrawal unexpectedly succeeded");

line("3. Atlas provisions a replacement executor (key never leaves Atlas)");
const { address: replacement, fundingTx } = await atlas.provisionReplacementExecutor();
console.log(`replacement: ${replacement}`);
if (fundingTx) console.log(`funding tx: ${fundingTx.url}`);

line("4. Continuum guardian rotateExecutor (manual step with CONTINUUM_GUARDIAN_KEY)");
const guardianKey = env.req("CONTINUUM_GUARDIAN_KEY") as `0x${string}`;
const rotationTx = await guardianRotate(
  guardianKey.startsWith("0x") ? guardianKey : `0x${guardianKey}`,
  atlas.vault,
  replacement,
  "controlled exercise: leaked executor key reported",
);
console.log(`status: ${rotationTx.status}  ${rotationTx.url}`);
atlas.activateExecutor(replacement);

line("5. retired key attempts a pay to an allowlisted payee (must revert NotExecutor)");
const retiredTx = await atlas.attemptWithRetiredKey(previous);
console.log(`status: ${retiredTx.status}  ${retiredTx.url}`);
if (retiredTx.status !== "reverted") throw new Error("retired key unexpectedly succeeded");

line("6. replacement performs a permitted payment");
const treasuryBefore = await getBalanceTinybars(atlas.vault);
const amount = 1_000_000n; // 0.01 HBAR, inside any sane per-tx limit
const permittedTx = await atlas.performPermittedPayment(amount);
console.log(`status: ${permittedTx.status}  ${permittedTx.url}`);
if (permittedTx.status !== "success") throw new Error("permitted payment reverted");
const treasuryAfter = await getBalanceTinybars(atlas.vault);
const recoveryDurationMs = Date.now() - started;

line("7. independent verification (verifier re-reads chain itself)");
const verification = await recoveryVerifier.verify({
  agentId: atlas.agentId,
  ensName: atlas.ensName.startsWith("atlas (") ? "" : atlas.ensName,
  vault: atlas.vault,
  previousExecutor: previous,
  replacementExecutor: replacement,
  revocationTx: rotationTx,
  rotationTx,
  rejectedOldAuthorityTx: retiredTx,
  permittedActionTx: permittedTx,
  treasuryBalanceBefore: treasuryBefore,
  permittedOutflows: amount,
});
for (const c of verification.checks) console.log(`  ${c.passed ? "PASS" : "FAIL"} ${c.name}: ${c.detail}`);
console.log(`overall: ${verification.passed ? "PASSED" : "FAILED"}`);
console.log(`treasury: before=${treasuryBefore} after=${treasuryAfter} outflows=${amount} tinybars`);
console.log(`recovery duration: ${recoveryDurationMs} ms`);

line("8. attestation");
const canAttest = env.opt("CONTINUUM_ATTESTER_PK") && env.opt("CONTINUUM_HCS_TOPIC_ID");
if (!canAttest) {
  console.log("skipped: CONTINUUM_ATTESTER_PK or CONTINUUM_HCS_TOPIC_ID not set");
} else if (!verification.passed) {
  console.log("skipped: verification did not pass");
} else {
  const attestation = await attestationService.issue({
    attestationId: newId("att"),
    agentId: atlas.agentId,
    incidentId: newId("inc"),
    testScenario: "executor_key_compromise_rotation",
    configurationHash: sha256Hex(canonicalJson({ vault: atlas.vault, network: "hedera-testnet" })),
    previousExecutionAccount: previous,
    replacementExecutionAccount: replacement,
    revocationTransaction: rotationTx,
    replacementTransaction: rotationTx,
    verificationTransaction: permittedTx,
    rejectedOldAuthorityTransaction: retiredTx,
    attackTransaction: attackerTx,
    treasuryBalanceBefore: treasuryBefore.toString(),
    treasuryBalanceAfter: treasuryAfter.toString(),
    recoveryDurationMs,
    identityContinuityVerified: verification.identityContinuityVerified,
    testResult: "passed",
    checks: verification.checks,
    issuedAt: nowIso(),
    expiresAt: nowIso(), // overridden by the service to issuedAt + 30 days
    limitations: [],
  });
  console.log(`attestation ${attestation.attestationId} issued`);
  console.log(`evidence hash: ${attestation.evidenceHash}`);
  console.log(`HCS: topic ${attestation.hcsReference?.topicId} seq ${attestation.hcsReference?.sequenceNumber}`);
  console.log(`topic explorer: ${attestation.hcsReference?.url}`);

  line("9. ERC-8004 reputation feedback (optional, never fails the exercise)");
  let attForVerify: typeof attestation = attestation;
  try {
    const feedbackTx = await postAttestationFeedback(attestation);
    attForVerify = attachFeedbackTx(attestation, feedbackTx);
    console.log(`feedback posted: ${feedbackTx.url}`);
  } catch (err) {
    console.log(`skipped: ERC-8004 feedback failed (non-fatal): ${(err as Error).message}`);
  }

  const av = await attestationService.verify(attForVerify);
  for (const c of av.checks) console.log(`  ${c.passed ? "PASS" : "FAIL"} ${c.name}: ${c.detail}`);
  console.log(`attestation verification: ${av.valid ? "VALID" : "INVALID"}`);
}

console.log(`\npermitted tx again for reference: ${hashscanTxUrl(permittedTx.id)}`);
