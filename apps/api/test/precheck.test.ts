/**
 * Exercise precheck runs before the payment gate. A wrong chain or a vault
 * executor that does not match the registry never reaches the handler that
 * would charge, send, or call the model.
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";

process.env.CONTINUUM_DB = `/tmp/continuum-api-precheck-${process.pid}.db`;
process.env.CONTINUUM_API_NO_LISTEN = "1";

import { store, type EvmAddress } from "@continuum/shared";
import { setExerciseChainProbeForTests } from "@continuum/security-agent";
import { exercisePrecheck } from "../src/exercise-precheck.ts";

const VAULT = "0x4444444444444444444444444444444444444444" as EvmAddress;
const EXECUTOR = "0x2222222222222222222222222222222222222222" as EvmAddress;
const OTHER = "0x5555555555555555555555555555555555555555" as EvmAddress;

store.put("agent", "atlas", {
  agentId: "atlas",
  exerciseEligible: true,
  treasuryAddress: VAULT,
  executionAccount: EXECUTOR,
  network: "hedera-testnet",
});

function run(body: unknown): Promise<{ status: number; payments: number; sends: number; llm: number; body: unknown }> {
  const calls = { payments: 0, sends: 0, llm: 0 };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("precheck did not finish")), 2000);
    const req = { body } as Request;
    const res = {
      headersSent: false,
      statusCode: 200,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(payload: unknown) {
        this.headersSent = true;
        clearTimeout(timer);
        resolve({ status: this.statusCode, body: payload, ...calls });
        return this;
      },
    };
    exercisePrecheck(req, res as unknown as Response, () => {
      calls.payments += 1;
      calls.sends += 1;
      calls.llm += 1;
      clearTimeout(timer);
      resolve({ status: 202, body: { charged: true }, ...calls });
    });
  });
}

test("chainId 1 refuses with zero payments, zero sends, zero model calls", async () => {
  setExerciseChainProbeForTests(async () => ({ chainId: 1, executor: EXECUTOR }));
  const r = await run({ agentId: "atlas" });
  assert.equal(r.status, 503);
  assert.match(JSON.stringify(r.body), /chainId 1/);
  assert.equal(r.payments, 0);
  assert.equal(r.sends, 0);
  assert.equal(r.llm, 0);
});

test("executor mismatch refuses with zero payments, zero sends, zero model calls", async () => {
  setExerciseChainProbeForTests(async () => ({ chainId: 296, executor: OTHER }));
  const r = await run({ agentId: "atlas" });
  assert.equal(r.status, 409);
  assert.match(JSON.stringify(r.body), /not the registered executor/);
  assert.equal(r.payments, 0);
  assert.equal(r.sends, 0);
  assert.equal(r.llm, 0);
});
