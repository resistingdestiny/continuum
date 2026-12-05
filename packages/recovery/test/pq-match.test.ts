import test from "node:test";
import assert from "node:assert/strict";
import { pqMatchesChain, pqRotationFromEvent } from "../src/verify.ts";

const VAULT = "0x4444444444444444444444444444444444444444";
const NEW = "0x5555555555555555555555555555555555555555";
const OTHER = "0x6666666666666666666666666666666666666666";

test("a statement matches the executor and version read from the vault", () => {
  assert.equal(
    pqMatchesChain({
      statement: { vault: VAULT, executionAccount: NEW, credentialVersion: 2 },
      vault: VAULT,
      executor: NEW.toUpperCase().replace("0X", "0x"),
      credentialVersion: 2n,
    }),
    true,
  );
});

test("a statement that only repeats its own inputs does not match a different chain read", () => {
  assert.equal(
    pqMatchesChain({
      statement: { vault: VAULT, executionAccount: NEW, credentialVersion: 2 },
      vault: VAULT,
      executor: OTHER,
      credentialVersion: 3n,
    }),
    false,
  );
});

test("a later rotation still matches the event from this rotation", () => {
  assert.equal(
    pqMatchesChain({
      statement: { vault: VAULT, executionAccount: NEW, credentialVersion: 2 },
      vault: VAULT,
      executor: OTHER,
      credentialVersion: 3n,
      rotation: { replacement: NEW, credentialVersion: 2n, vault: VAULT },
    }),
    true,
  );
});

test("the event fallback is omitted unless the rotation check passed", () => {
  assert.equal(pqRotationFromEvent(false, NEW, 2n, VAULT), undefined);
  assert.equal(pqRotationFromEvent(true, undefined, 2n, VAULT), undefined);
  assert.deepEqual(pqRotationFromEvent(true, NEW, 2n, VAULT), {
    replacement: NEW,
    credentialVersion: 2n,
    vault: VAULT,
  });
});

test("the event fallback uses the event replacement, not a caller-supplied address", () => {
  assert.equal(
    pqMatchesChain({
      statement: { vault: VAULT, executionAccount: NEW, credentialVersion: 2 },
      vault: VAULT,
      executor: OTHER,
      credentialVersion: 3n,
      rotation: { replacement: OTHER, credentialVersion: 2n, vault: VAULT },
    }),
    false,
  );
});

test("a statement for another vault does not match", () => {
  assert.equal(
    pqMatchesChain({
      statement: { vault: OTHER, executionAccount: NEW, credentialVersion: 2 },
      vault: VAULT,
      executor: NEW,
      credentialVersion: 2n,
    }),
    false,
  );
});
