import test from "node:test";
import assert from "node:assert/strict";
import type { EvmAddress, TxRef } from "@continuum/shared";
import { signalToIncident, withEvidence } from "../src/monitor.ts";

const EXECUTOR = "0x2222222222222222222222222222222222222222" as EvmAddress;
const txRef: TxRef = {
  network: "hedera-testnet",
  id: "0xabc",
  url: "https://hashscan.io/testnet/transaction/0xabc",
  status: "reverted",
};

test("leak report becomes a critical credential_compromise incident", () => {
  const inc = signalToIncident({ kind: "leak_report", agentId: "atlas", leakedCredential: EXECUTOR, reporter: "exercise-harness" }, { exercise: true });
  assert.equal(inc.incidentType, "credential_compromise");
  assert.equal(inc.severity, "critical");
  assert.equal(inc.exercise, true);
  assert.deepEqual(inc.affectedCredentials, [EXECUTOR]);
  assert.equal(inc.status, "detected");
});

test("failed tx to a non-allowlisted recipient is a high unauthorized attempt", () => {
  const inc = signalToIncident({
    kind: "failed_executor_tx",
    agentId: "atlas",
    executor: EXECUTOR,
    recipient: "0x9999999999999999999999999999999999999999" as EvmAddress,
    recipientAllowlisted: false,
    txRef,
  });
  assert.equal(inc.incidentType, "unauthorized_transaction_attempt");
  assert.equal(inc.severity, "high");
  assert.equal(inc.exercise, false);
});

test("failed tx to an allowlisted recipient is medium and still tracked", () => {
  const inc = signalToIncident({
    kind: "failed_executor_tx",
    agentId: "atlas",
    executor: EXECUTOR,
    recipientAllowlisted: true,
    txRef,
  });
  assert.equal(inc.incidentType, "unauthorized_transaction_attempt");
  assert.equal(inc.severity, "medium");
});

test("withEvidence appends without mutating the original", () => {
  const inc = signalToIncident({ kind: "leak_report", agentId: "atlas", leakedCredential: EXECUTOR, reporter: "ops" });
  const more = withEvidence(inc, [{ kind: "operator_report", source: "ops", observedAt: new Date().toISOString(), summary: "seen in the wild" }]);
  assert.equal(inc.evidence.length, 1);
  assert.equal(more.evidence.length, 2);
});
