/**
 * Attestation verify trusts only the configured attester and topic, never the document's own claims.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";

const real = privateKeyToAccount(generatePrivateKey());
const forger = privateKeyToAccount(generatePrivateKey());
process.env.CONTINUUM_ATTESTER_ADDRESS = real.address;
process.env.CONTINUUM_HCS_TOPIC_ID = "0.0.5005";

const { pinnedAttester, signerCheck, topicCheck } = await import("../src/attest.ts");

test("pinned attester comes from configuration", () => {
  assert.equal(pinnedAttester(), real.address.toLowerCase());
});

test("a document signed by another key fails even when it names that key as issuer", () => {
  assert.equal(signerCheck(forger.address, forger.address, pinnedAttester()).passed, false);
});

test("a document naming someone else fails even with the real signature", () => {
  assert.equal(signerCheck(real.address, forger.address, pinnedAttester()).passed, false);
});

test("the real attester naming itself passes", () => {
  assert.equal(signerCheck(real.address, real.address, pinnedAttester()).passed, true);
});

test("only the pinned topic is accepted", () => {
  assert.equal(topicCheck("0.0.5005", "0.0.5005").passed, true);
  assert.equal(topicCheck("0.0.6006", "0.0.5005").passed, false);
  assert.equal(topicCheck(undefined, "0.0.5005").passed, false);
});
