/**
 * Keystore lookup must not treat inherited object names as stored keys.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { EvmAddress } from "@continuum/shared";
import { Keystore } from "../src/keystore.ts";

test("has() is false for inherited names and true only for a stored address", () => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-keystore-"));
  const ks = new Keystore(join(dir, "atlas.json"));
  const pk = generatePrivateKey();
  const address = privateKeyToAccount(pk).address;

  assert.equal(ks.has("toString" as EvmAddress), false);
  assert.equal(ks.has("constructor" as EvmAddress), false);
  assert.equal(ks.has("toString" as EvmAddress), false);
  assert.equal(ks.has("__proto__" as EvmAddress), false);
  assert.equal(ks.has(address), false);

  ks.add(pk, "active");
  assert.equal(ks.has(address), true);
  assert.equal(ks.has(address.toLowerCase() as EvmAddress), false);
  assert.equal(ks.has("constructor" as EvmAddress), false);
});
