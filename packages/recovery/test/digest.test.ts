/**
 * The browser check recomputes the signed digest from digest.ts. These tests pin that
 * function to the same canonical JSON and sha256 the attester has always used.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonicalJson, sha256Hex } from "@continuum/shared";
import { evidenceDigest, hashablePayload } from "../src/digest.ts";

function nodeSha256(data: string): string {
  return "0x" + createHash("sha256").update(data).digest("hex");
}

test("hashable payload drops the hash, the signature, the HCS reference and feedback metadata", () => {
  const att = {
    attestationId: "att_example",
    agentId: "atlas",
    evidenceHash: "0xclaimed",
    signature: "0xsig",
    hcsReference: { topicId: "0.0.1", sequenceNumber: 1, consensusTimestamp: "1.0", url: "https://example.invalid" },
    erc8004FeedbackTx: { network: "hedera-testnet", id: "0.0.1@1.0", url: "https://example.invalid", status: "success" },
    testResult: "passed" as const,
    vault: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  };
  const payload = JSON.parse(hashablePayload(att)) as Record<string, unknown>;
  assert.equal("evidenceHash" in payload, false);
  assert.equal("signature" in payload, false);
  assert.equal("hcsReference" in payload, false);
  assert.equal("erc8004FeedbackTx" in payload, false);
  assert.equal(payload.attestationId, "att_example");
  assert.equal(payload.vault, att.vault);
});

test("digest matches Node sha256 of the shared canonical JSON, key order included", async () => {
  const att = {
    z: "last",
    a: "first",
    nested: { b: 2, a: 1 },
    evidenceHash: "0xnot-part-of-the-hash",
    signature: "0xnot-either",
  };
  const expected = nodeSha256(canonicalJson({ z: "last", a: "first", nested: { b: 2, a: 1 } }));
  assert.equal(sha256Hex(canonicalJson({ a: "first", nested: { a: 1, b: 2 }, z: "last" })), expected);
  assert.equal(await evidenceDigest(att), expected);
});

test("a missing vault stays missing rather than becoming an empty field", () => {
  const withVault = hashablePayload({ attestationId: "att_a", vault: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" });
  const without = hashablePayload({ attestationId: "att_a" });
  assert.notEqual(withVault, without);
  assert.equal("vault" in (JSON.parse(without) as object), false);
});

test("a document carrying a dropped key is refused, at any depth", () => {
  const root = JSON.parse('{"attestationId":"att_x","__proto__":{"polluted":true}}') as Record<string, unknown>;
  assert.throws(() => hashablePayload(root as never), /"__proto__" at the root; refusing to digest/);
  const nested = JSON.parse('{"attestationId":"att_x","checks":[{"__proto__":1}]}') as Record<string, unknown>;
  assert.throws(() => hashablePayload(nested as never), /at checks\[0\]/);
  const ctor = JSON.parse('{"attestationId":"att_x","issuer":{"constructor":1}}') as Record<string, unknown>;
  assert.throws(() => hashablePayload(ctor as never), /"constructor"/);
  const proto = JSON.parse('{"attestationId":"att_x","a":[{"b":{"prototype":1}}]}') as Record<string, unknown>;
  assert.throws(() => hashablePayload(proto as never), /"prototype"/);
});

test("the published example documents still digest to their recorded evidence hash", async () => {
  for (const id of ["att_bd1876b4703b4aa1", "att_a5af7906c2424f61"]) {
    const res = await fetch(`https://continuum.benedictaltier.com/api/attestations/${id}`);
    assert.equal(res.ok, true, `could not load ${id}: HTTP ${res.status}`);
    const att = (await res.json()) as { evidenceHash?: string };
    assert.equal(await evidenceDigest(att as never), att.evidenceHash);
  }
});
