import assert from "node:assert/strict";
import test from "node:test";
import type { Job, RecoveryAttestation, TxRef } from "@continuum/shared";
import { buildRecoveryDiagram, jobForAttestation } from "./recovery-diagram.ts";

function tx(id: string, network: TxRef["network"] = "hedera-testnet"): TxRef {
  const host = network === "sepolia" ? "https://sepolia.etherscan.io/tx/" : "https://hashscan.io/testnet/transaction/";
  return { network, id, url: host + id, status: "success" };
}

test("illustration has the script and no invented hashes", () => {
  const d = buildRecoveryDiagram(undefined, undefined);
  assert.equal(d.mode, "illustration");
  assert.match(d.header, /illustration/);
  assert.equal(d.arrows.length, 8);
  assert.equal(d.arrows.every((a) => !a.hash && !a.elapsed && !a.href), true);
  assert.equal(d.arrows[0].mark, "revert");
  assert.equal(d.arrows[4].mark, "revert");
});

test("binds real txs and elapsed times, and leaves a gap blank", () => {
  const att = {
    attestationId: "att_1",
    issuedAt: "2026-12-05T10:42:20.000Z",
    recoveryDurationMs: 58900,
    attackTransaction: tx("0x964a4a15c1e1dcbf694b74368190c24dc8fdcf9931c8f72f6fdff7432d83d8b2"),
    replacementTransaction: tx("0xa320f681b30615eac288dba252558284479b1ca44acbdf9dd1d689bdc44dc2b1"),
    rejectedOldAuthorityTransaction: { ...tx("0x250da49a9d510d29b45b71e419bdc528b722eb17c6b1c45692daaae6b6cc5f17"), status: "reverted" },
    verificationTransaction: tx("0x63f2404097c6ad9a2eaaad72139b3a6f0a4b6d8c9ad892df527d33cfa239dac8"),
    ensUpdateTransaction: tx("0xf135753bcbb7c955dd957d203e1af955338639f159e58c0ce990999051ccebb0", "sepolia"),
    hcsReference: { topicId: "0.0.11743343", sequenceNumber: 12, consensusTimestamp: "2026-12-05T10:42:14.000Z", url: "https://hashscan.io/testnet/topic/0.0.11743343" },
  } as RecoveryAttestation;
  const job = {
    jobId: "job_1",
    kind: "recovery_exercise",
    status: "succeeded",
    result: { attestationId: "att_1" },
    timeline: [
      { at: "2026-12-05T10:41:15.000Z", step: "customer.discover", title: "found", status: "success" },
      { at: "2026-12-05T10:41:19.200Z", step: "exercise.attack", title: "reverted", status: "warning" },
      { at: "2026-12-05T10:41:21.000Z", step: "monitor.incident", title: "opened", status: "warning" },
      { at: "2026-12-05T10:41:28.000Z", step: "decide.done", title: "rotate", status: "success" },
      { at: "2026-12-05T10:41:40.000Z", step: "guardian.rotate", title: "rotated", status: "success" },
      { at: "2026-12-05T10:41:48.000Z", step: "exercise.retired_key", title: "rejected", status: "success" },
      { at: "2026-12-05T10:41:55.000Z", step: "exercise.permitted_payment", title: "paid", status: "success" },
      { at: "2026-12-05T10:42:08.000Z", step: "ens.update", title: "updated", status: "success" },
      { at: "2026-12-05T10:42:14.000Z", step: "attest", title: "issued", status: "success" },
    ],
  } as Job;
  const d = buildRecoveryDiagram(att, job);
  assert.equal(d.mode, "live");
  assert.match(d.header, /5 Dec 2026/);
  // Attack is +0.0s. Last arrow is attest, 54.8 s later. The attestation's
  // 58.9 s is a different span, so it stays on the secondary line.
  assert.match(d.header, /54\.8 s/);
  assert.equal(d.durationNote, "leak report to attestation, as the attestation records it: 58.9 s");
  assert.equal(d.arrows[0].hash, "0x964a…d8b2");
  assert.equal(d.arrows[0].elapsed, "+0.0s");
  assert.equal(d.arrows[0].href?.includes("hashscan.io"), true);
  assert.equal(d.arrows[6].href?.includes("etherscan.io"), true);
  assert.equal(d.arrows[1].hash, undefined);
  assert.equal(d.arrows[1].elapsed, "+1.8s");
  assert.equal(d.arrows[7].hash, "0.0.11743343");
  assert.equal(d.arrows[7].elapsed, "+54.8s");
  assert.match(d.arrows[7].href ?? "", /topic\/0\.0\.11743343/);
  assert.equal(jobForAttestation([job], "att_1")?.jobId, "job_1");
  assert.equal(jobForAttestation([job], "att_missing"), undefined);
});
