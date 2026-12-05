import test from "node:test";
import assert from "node:assert/strict";

process.env.CONTINUUM_DB = `/tmp/continuum-decide-test-${process.pid}.db`;

import { store, type EvmAddress, type SecurityIncident, type SecurityPosture } from "@continuum/shared";
import { buildEvidenceBundle, decide, deterministicFallback, parseLlmProposal } from "../src/decide.ts";
import { sha256Hex, canonicalJson } from "@continuum/shared";

const EXECUTOR = "0x2222222222222222222222222222222222222222" as EvmAddress;

const incident: SecurityIncident = {
  incidentId: "inc_test1",
  agentId: "atlas",
  incidentType: "credential_compromise",
  observedAt: new Date().toISOString(),
  evidence: [{ kind: "leak_report", source: "harness", observedAt: new Date().toISOString(), summary: "key leaked" }],
  severity: "critical",
  affectedCredentials: [EXECUTOR],
  status: "detected",
  exercise: true,
};

const posture: SecurityPosture = {
  agentId: "atlas",
  ensName: "atlas.test",
  assessedAt: new Date().toISOString(),
  score: 65,
  status: "at_risk",
  findings: [],
  summary: "test posture",
};

test("fallback rotates on a critical credential compromise", () => {
  const p = deterministicFallback(incident);
  assert.equal(p.recommendedAction, "rotate_credentials");
  assert.equal(p.classification, "credential_compromise");
});

test("fallback does not rotate an uncorroborated leak report", () => {
  const p = deterministicFallback({ ...incident, severity: "medium" });
  assert.equal(p.recommendedAction, "require_approval");
});

test("fallback restricts on a strong unauthorized attempt, monitors weak ones", () => {
  const strong = deterministicFallback({ ...incident, incidentType: "unauthorized_transaction_attempt", severity: "high" });
  assert.equal(strong.recommendedAction, "restrict_execution");
  const weak = deterministicFallback({ ...incident, incidentType: "unauthorized_transaction_attempt", severity: "low" });
  assert.equal(weak.recommendedAction, "monitor");
});

test("inputHash commits to the exact evidence bundle", () => {
  const bundle = buildEvidenceBundle(incident, posture);
  const h1 = sha256Hex(canonicalJson(bundle));
  const h2 = sha256Hex(canonicalJson(buildEvidenceBundle(incident, posture)));
  assert.equal(h1, h2);
  const changed = buildEvidenceBundle({ ...incident, severity: "low" }, posture);
  assert.notEqual(sha256Hex(canonicalJson(changed)), h1);
});

test("long evidence strings are truncated before hashing/prompting", () => {
  const huge = { ...incident, evidence: [{ ...incident.evidence[0]!, summary: "x".repeat(5000) }] };
  const bundle = buildEvidenceBundle(huge, posture) as { incident: { evidence: { summary: string }[] } };
  assert.ok(bundle.incident.evidence[0]!.summary.length < 600);
});

test("decide records the decision and honours an injected proposal", async () => {
  const d = await decide(incident, posture, {
    propose: async () => ({
      proposal: { classification: "credential_compromise", severity: "critical", recommendedAction: "monitor", rationale: "test", confidence: 0.5 },
      model: "test-model",
      inputHash: "0xdeadbeef",
    }),
    buildPolicyContext: async () => ({
      allowed: true,
      checks: [{ name: "no_state_change", passed: true }],
    }),
  });
  assert.equal(d.recommendedAction, "monitor");
  assert.equal(d.model, "test-model");
  assert.equal(d.inputHash, "0xdeadbeef");
  assert.equal(d.policyValidationResult.allowed, true);
  assert.deepEqual(d.requiredPermissions, []);
  const stored = store.get("decision", d.decisionId);
  assert.ok(stored, "decision doc persisted");
});

test("LLM parse failure falls back to the deterministic rule", () => {
  const bad = parseLlmProposal("not json at all", incident);
  assert.equal(bad.model, "deterministic-fallback");
  assert.equal(bad.proposal.recommendedAction, "rotate_credentials");
  const wrongShape = parseLlmProposal(JSON.stringify({ recommendedAction: "steal" }), incident);
  assert.equal(wrongShape.model, "deterministic-fallback");
  const ok = parseLlmProposal(
    JSON.stringify({ classification: "probe", severity: "low", recommendedAction: "monitor", rationale: "watch", confidence: 0.4 }),
    incident,
  );
  assert.equal(ok.model, "llm");
  assert.equal(ok.proposal.recommendedAction, "monitor");
});

test("decide fails closed for an unregistered agent", async () => {
  const foreign = { ...incident, incidentId: "inc_foreign", agentId: "nobody" };
  const d = await decide(foreign, posture, {
    propose: async () => ({
      proposal: { classification: "c", severity: "high" as const, recommendedAction: "rotate_credentials" as const, rationale: "r", confidence: 0.9 },
      model: "test-model",
      inputHash: "0x0",
    }),
  });
  assert.equal(d.policyValidationResult.allowed, false);
  assert.match(d.policyValidationResult.rejectedReason ?? "", /agent_not_registered/);
});
