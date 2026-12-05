/**
 * Runs before the payment gate. A refused request is never charged.
 * Chain id comes from eth_chainId (must be 296). The vault executor is read
 * from the contract and compared with the registered executor.
 */
import { randomUUID } from "node:crypto";
import type { RequestHandler, Response as ExpressResponse } from "express";
import { env, store, type EvmAddress, type Job } from "@continuum/shared";
import { sanitize } from "./jobs.ts";
import { assertExerciseReady, countRotationsToday, exerciseLockHeld, getAgent } from "@continuum/security-agent";

const EXERCISE_COOLDOWN_MS = Number(env.opt("EXERCISE_COOLDOWN_MS") ?? 3 * 60_000);

/**
 * Backstop: how long a hold lasts if nothing ever ends the response. Above the payment
 * gate's worst case (vault reads, verify 45 s, settle 45 s, confirm 20 s, counterparty
 * mirror reads), so a hold never lapses while its own request is still settling.
 */
const RESERVATION_TTL_MS = 10 * 60_000;

/**
 * Taken at precheck. Released when the response is ended (the payment gate's own 402 or
 * error, a refusal, or the 202 once the job exists), whether or not the client is still
 * connected. A client that drops while the gate is settling a payment keeps the hold until
 * the gate finishes, so a second request cannot pay for the same slot.
 */
const reserved = new Map<string, { token: string; at: number }>();

/**
 * Drops the hold, but only the hold this token took: a late release from an
 * expired request never drops a newer request's hold.
 */
export function releaseExerciseReservation(agentId: string, token: string): void {
  const held = reserved.get(agentId);
  if (!held || held.token !== token) return;
  reserved.delete(agentId);
}

/** Test-only: drop every outstanding hold. */
export function resetExerciseReservationsForTests(): void {
  reserved.clear();
}

/** True while a hold taken within the last 10 minutes is still in the map. */
export function exerciseReservationActive(agentId: string, now = Date.now()): boolean {
  const held = reserved.get(agentId);
  if (held === undefined) return false;
  if (now - held.at >= RESERVATION_TTL_MS) {
    reserved.delete(agentId);
    return false;
  }
  return true;
}

function reserveExercise(agentId: string, now = Date.now()): string | undefined {
  if (exerciseReservationActive(agentId, now)) return undefined;
  const token = randomUUID();
  reserved.set(agentId, { token, at: now });
  return token;
}

/**
 * Take the hold for a verified payment, called by the payment gate between
 * verify and settle. A request that never verified a payment never holds.
 * Returns a 409 descriptor when the slot is taken; otherwise installs the
 * release wiring (response end, gate finish, job creation) and reserves.
 */
export function reserveExerciseSlot(agentId: string, res: ExpressResponse): { status: number; body: Record<string, unknown> } | undefined {
  // The deadline already answered: the gate's late-answer path handles it.
  if (res.headersSent || res.locals?.exerciseDeadlineFired) return undefined;
  const token = reserveExercise(agentId);
  if (!token) {
    return { status: 409, body: { error: "an exercise is already running for this agent" } };
  }
  if (res.locals) {
    res.locals.exerciseHold = token;
    res.locals.exerciseHoldAgent = agentId;
  }
  const release = () => {
    // The route deadline keeps the hold: a settlement may still be in flight and
    // the gate releases when it finishes (the 10 minute backstop covers a hang).
    if (res.locals?.exerciseHoldKeep) return;
    releaseExerciseReservation(agentId, token);
  };
  // Node emits "finish" only when the response reaches a live socket, so a client that
  // drops first would leave the hold behind. Release on res.end itself instead: the gate
  // still ends the response (402, refusal, or 202 after the job) after a disconnect.
  if (typeof res.end === "function") {
    const end = res.end.bind(res) as (...args: unknown[]) => typeof res;
    res.end = ((...args: unknown[]) => {
      release();
      return end(...args);
    }) as typeof res.end;
  }
  res.once("finish", release);
  return undefined;
}

/** Per-client request cap for the exercise route. In-memory, one process. */
export const exerciseRate = {
  maxPerMinute: Number(env.opt("EXERCISE_RATE_LIMIT_PER_MINUTE") ?? 6),
};
const rateHits = new Map<string, number[]>();

/** Test-only: clear every rate window. */
export function resetExerciseRateForTests(): void {
  rateHits.clear();
}

/** 429 with Retry-After past maxPerMinute requests in a rolling minute (req.ip, trust proxy is set). */
export const exerciseRateLimit: RequestHandler = (req, res, next) => {
  const now = Date.now();
  const ip = req.ip ?? "unknown";
  const hits = (rateHits.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (hits.length >= exerciseRate.maxPerMinute) {
    const retryAfter = Math.max(1, Math.ceil((hits[0]! + 60_000 - now) / 1000));
    res.setHeader("Retry-After", retryAfter);
    res.status(429).json({ error: "too many exercise requests; slow down", retryAfterSeconds: retryAfter });
    return;
  }
  hits.push(now);
  rateHits.set(ip, hits);
  next();
};

const ROUTE_DEADLINE_MS = Number(env.opt("EXERCISE_ROUTE_DEADLINE_MS") ?? 5 * 60_000);

/**
 * One overall deadline for the precheck plus payment gate. Past it the caller gets
 * a 503 instead of waiting on a stuck read or facilitator. The 503 does NOT end
 * the precheck hold: a settlement may still be in flight, and the hold is released
 * only when the gate finishes (or the 10 minute backstop lapses).
 */
export function exerciseRouteDeadline(ms = ROUTE_DEADLINE_MS): RequestHandler {
  return (_req, res, next) => {
    const timer = setTimeout(() => {
      if (res.locals) {
        res.locals.exerciseDeadlineFired = true;
        // A payment may still be settling: the hold stays until the gate finishes.
        res.locals.exerciseHoldKeep = true;
      }
      if (!res.headersSent) {
        res
          .status(503)
          .json({ error: "the payment could not be settled in time; retry with the same PAYMENT-SIGNATURE header" });
      }
    }, ms);
    timer.unref?.();
    res.once("finish", () => clearTimeout(timer));
    res.once("close", () => clearTimeout(timer));
    next();
  };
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
  // Read-only checks only. The hold moves to the payment gate, which reserves
  // after the payment verifies (reserveExerciseSlot): junk or unpaid requests
  // can never hold the slot.
  void assertExerciseReady(agent.treasuryAddress, agent.executionAccount).then(
    () => {
      // The route deadline already answered while the chain read was in flight.
      if (res.headersSent || res.locals?.exerciseDeadlineFired) return;
      next();
    },
    (e: unknown) => {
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
