/**
 * Runs before the payment gate. A refused request is never charged.
 * Chain id comes from eth_chainId (must be 296). The vault executor is read
 * from the contract and compared with the registered executor.
 */
import type { RequestHandler } from "express";
import { env, store, type EvmAddress, type Job } from "@continuum/shared";
import { sanitize } from "./jobs.ts";
import { assertExerciseReady, countRotationsToday, exerciseLockHeld, getAgent } from "@continuum/security-agent";

const EXERCISE_COOLDOWN_MS = Number(env.opt("EXERCISE_COOLDOWN_MS") ?? 3 * 60_000);

/** Held from precheck until the payment gate rejects, the response ends without a job, or the job is created. */
const reserved = new Set<string>();

export function exerciseReserved(agentId: string): boolean {
  return reserved.has(agentId);
}

export function releaseExerciseReservation(agentId: string): void {
  reserved.delete(agentId);
}

function reserveExercise(agentId: string): boolean {
  if (reserved.has(agentId)) return false;
  reserved.add(agentId);
  return true;
}

export const exercisePrecheck: RequestHandler = (req, res, next) => {
  const agentId = String(req.body?.agentId ?? "");
  const agent = store.get<{ exerciseEligible?: boolean; treasuryAddress?: EvmAddress; executionAccount?: EvmAddress }>("agent", agentId);
  if (!agent) return res.status(400).json({ error: "agentId must be a registered agent" });
  if (!agent.exerciseEligible) return res.status(403).json({ error: "recovery exercises only run on agents registered as isolated test environments" });
  const recent = store.list<Job>("job", { agentId, limit: 10 }).filter((j) => j.kind === "recovery_exercise");
  const active = recent.find((j) => j.status === "queued" || j.status === "running");
  if (active) return res.status(409).json({ error: "an exercise is already running for this agent", jobId: active.jobId });
  // A run past its deadline is marked failed but may still be signing: it holds the lock until it ends.
  if (exerciseLockHeld(agentId)) return res.status(409).json({ error: "the previous exercise for this agent is still finishing; check the vault and retry later" });
  const last = recent[0];
  const wait = last ? Date.parse(last.createdAt) + EXERCISE_COOLDOWN_MS - Date.now() : 0;
  if (wait > 0) return res.status(429).json({ error: `cooling down, retry in ${Math.ceil(wait / 1000)}s`, retryAfterSeconds: Math.ceil(wait / 1000) });
  // The policy would refuse the rotation after payment and after the attack tx: refuse here instead.
  const maxPerDay = getAgent(agentId)?.policy?.maxRotationsPerDay;
  if (typeof maxPerDay === "number") {
    const used = countRotationsToday(store.list("decision", { agentId }) as Parameters<typeof countRotationsToday>[0]);
    if (used >= maxPerDay) {
      return res.status(429).json({ error: `this agent's daily rotation limit (${maxPerDay}) is used up; it resets at 00:00 UTC` });
    }
  }
  if (!agent.treasuryAddress || !agent.executionAccount) {
    return res.status(503).json({ error: "registered agent has no vault or executor; not starting" });
  }
  // Second in-flight request stops here, before the payment gate.
  if (!reserveExercise(agentId)) {
    return res.status(409).json({ error: "an exercise is already running for this agent" });
  }
  const release = () => releaseExerciseReservation(agentId);
  // finish covers a payment-gate rejection and a response that ends without a job.
  // close covers a client that drops the connection before that response is written.
  res.once("finish", release);
  res.once("close", release);
  void assertExerciseReady(agent.treasuryAddress, agent.executionAccount).then(
    () => next(),
    (e: unknown) => {
      release();
      const message = e instanceof Error ? e.message : String(e);
      // Fixed texts only: a raw RPC error carries the RPC URL and the request body.
      let status = 503;
      let error = "could not read the vault right now; nothing was charged, try again shortly";
      if (/not the registered executor/.test(message)) {
        status = 409;
        error = "the vault's executor is not the registered executor; nothing was charged";
      } else if (/chainId/.test(message)) {
        error = "the Hedera RPC is not on Hedera testnet (chain 296); nothing was charged";
      }
      console.error(`[precheck] refused ${agentId}: ${sanitize(message).split("\n")[0].slice(0, 240)}`);
      if (!res.headersSent) res.status(status).json({ error });
    },
  );
};
