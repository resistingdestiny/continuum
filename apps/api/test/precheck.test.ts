/**
 * Exercise precheck runs before the payment gate. A wrong chain or a vault
 * executor that does not match the registry never reaches the handler that
 * would charge, send, or call the model.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Request, Response } from "express";

process.env.CONTINUUM_DB = `/tmp/continuum-api-precheck-${process.pid}.db`;
process.env.CONTINUUM_API_NO_LISTEN = "1";

import { store, type EvmAddress } from "@continuum/shared";
import { setExerciseChainProbeForTests } from "@continuum/security-agent";
import { exercisePrecheck, exerciseReservationActive, resetExerciseReservationsForTests } from "../src/exercise-precheck.ts";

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

function run(
  body: unknown,
  opts?: { hold?: boolean; close?: boolean; payment?: boolean },
): Promise<{ status: number; payments: number; sends: number; llm: number; body: unknown; finish: () => void; close: () => void }> {
  const calls = { payments: 0, sends: 0, llm: 0 };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("precheck did not finish")), 2000);
    const req = {
      body,
      header: (name: string) =>
        opts?.payment && (name === "PAYMENT-SIGNATURE" || name === "X-PAYMENT") ? "test-payment-header" : undefined,
    } as unknown as Request;
    const emitter = new EventEmitter();
    const res = Object.assign(emitter, {
      headersSent: false,
      statusCode: 200,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(payload: unknown) {
        this.headersSent = true;
        clearTimeout(timer);
        const done = {
          status: this.statusCode,
          body: payload,
          ...calls,
          finish: () => emitter.emit("finish"),
          close: () => emitter.emit("close"),
        };
        resolve(done);
        // A real response emits finish after the body is written. A held request does not.
        if (!opts?.hold) queueMicrotask(() => emitter.emit("finish"));
        if (opts?.close) queueMicrotask(() => emitter.emit("close"));
        return this;
      },
    });
    exercisePrecheck(req, res as unknown as Response, () => {
      calls.payments += 1;
      calls.sends += 1;
      calls.llm += 1;
      clearTimeout(timer);
      resolve({
        status: 202,
        body: { charged: true },
        ...calls,
        finish: () => emitter.emit("finish"),
        close: () => emitter.emit("close"),
      });
      // A held request is still inside the payment gate. finish is what drops the reservation.
      if (!opts?.hold) queueMicrotask(() => emitter.emit("finish"));
      if (opts?.close) queueMicrotask(() => emitter.emit("close"));
    });
  });
}

test("chainId 1 refuses with zero payments, zero sends, zero model calls", async () => {
  setExerciseChainProbeForTests(async () => ({ chainId: 1, executor: EXECUTOR }));
  const r = await run({ agentId: "atlas" });
  assert.equal(r.status, 503);
  assert.match(JSON.stringify(r.body), /not on Hedera testnet \(chain 296\)/);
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

test("a used-up daily rotation limit refuses before payment", async () => {
  setExerciseChainProbeForTests(async () => ({ chainId: 296, executor: EXECUTOR }));
  store.put("agent", "limited", {
    agentId: "limited",
    exerciseEligible: true,
    treasuryAddress: VAULT,
    executionAccount: EXECUTOR,
    network: "hedera-testnet",
    policy: { allowedActions: ["rotate_credentials"], maxRotationsPerDay: 2 },
  });
  const now = new Date().toISOString();
  for (const id of ["d1", "d2"]) {
    store.put("decision", `limited-${id}`, {
      agentId: "limited",
      recommendedAction: "rotate_credentials",
      policyValidationResult: { allowed: true },
      decisionTimestamp: now,
    }, "limited");
  }
  const r = await run({ agentId: "limited" });
  assert.equal(r.status, 429);
  assert.match(JSON.stringify(r.body), /daily rotation limit \(2\)/);
  assert.equal(r.payments, 0);
});

test("a rotation limit with room left lets the request through to payment", async () => {
  setExerciseChainProbeForTests(async () => ({ chainId: 296, executor: EXECUTOR }));
  store.put("agent", "roomy", {
    agentId: "roomy",
    exerciseEligible: true,
    treasuryAddress: VAULT,
    executionAccount: EXECUTOR,
    network: "hedera-testnet",
    policy: { allowedActions: ["rotate_credentials"], maxRotationsPerDay: 2 },
  });
  const r = await run({ agentId: "roomy" });
  assert.equal(r.status, 202);
});

test("the precheck itself never holds, paid or not", async () => {
  let releaseProbe: (v: { chainId: number; executor: typeof EXECUTOR }) => void = () => {};
  const probe = new Promise<{ chainId: number; executor: typeof EXECUTOR }>((resolve) => {
    releaseProbe = resolve;
  });
  setExerciseChainProbeForTests(() => probe);
  const unpaid = run({ agentId: "atlas" }, { hold: true });
  const paid = run({ agentId: "atlas" }, { hold: true, payment: true });
  await new Promise((r) => setTimeout(r, 20));
  // Both sit in the slow chain read; the hold moved to the payment gate.
  assert.equal(exerciseReservationActive("atlas"), false);
  releaseProbe({ chainId: 296, executor: EXECUTOR });
  assert.equal((await unpaid).status, 202);
  assert.equal((await paid).status, 202);
  resetExerciseReservationsForTests();
});

test("an RPC failure refuses with 503 and a fixed message, never the raw error", async () => {
  setExerciseChainProbeForTests(async () => {
    throw new Error("HTTP request failed. URL: https://rpc.example/secret-path Request body: {\"method\":\"eth_chainId\"}");
  });
  const r = await run({ agentId: "atlas" });
  assert.equal(r.status, 503);
  assert.doesNotMatch(JSON.stringify(r.body), /rpc\.example|Request body/);
  assert.equal(r.payments, 0);
});
