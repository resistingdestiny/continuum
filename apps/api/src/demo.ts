/**
 * POST /api/demo/run-exercise: the live demo trigger.
 * Plays the CUSTOMER side as Atlas (a separate agent with its own keys):
 *   1. resolve Continuum's ENS name on Sepolia and read its endpoint + manifest
 *   2. call the paid recovery-exercise endpoint it found there; answer the 402 by paying on Hedera
 *   3. hand back the job id Continuum returned, so the UI can follow the live timeline
 * Rate limited: one exercise at a time, and a cooldown, because each run spends testnet HBAR.
 */
import type { Request, Response } from "express";
import { env, nowIso, store, type Job, type TimelineEvent } from "@continuum/shared";
import { sanitize } from "./jobs.ts";

const COOLDOWN_MS = Number(env.opt("DEMO_COOLDOWN_MS") ?? 5 * 60_000);
const DAILY_CAP = Number(env.opt("DEMO_DAILY_CAP") ?? 24);
let running = false;

/** Cooldown and daily cap persist in the store, so a restart does not reset them. */
/** The paid exercise route answered with an error; status is that route's own HTTP status. */
export class PaidRequestRefused extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Status for the demo route's own answer: a refusal's 409 or 429 passes through, anything else is 503 (never 502). */
export function demoFailureStatus(e: unknown): number {
  return e instanceof PaidRequestRefused && (e.status === 409 || e.status === 429) ? e.status : 503;
}

function demoState(): { lastStart: number; day: string; count: number } {
  return store.get("kv", "demo-state") ?? { lastStart: 0, day: "", count: 0 };
}

function prepend(jobId: string, events: TimelineEvent[]) {
  store.update<Job>("job", jobId, (j) => ({ ...j, timeline: [...events, ...j.timeline] }));
}

export async function runDemoExercise(req: Request, res: Response) {
  const admin = env.opt("ADMIN_TOKEN");
  const isAdmin = !!admin && req.get("authorization") === `Bearer ${admin}`;
  const activeJob = store.list<Job>("job", { limit: 20 }).find((j) => j.kind === "recovery_exercise" && (j.status === "running" || j.status === "queued"));
  if (running || activeJob) {
    return res.status(409).json({ error: "An exercise is already running", jobId: activeJob?.jobId });
  }
  const st = demoState();
  const today = new Date().toISOString().slice(0, 10);
  const countToday = st.day === today ? st.count : 0;
  const wait = st.lastStart + COOLDOWN_MS - Date.now();
  if (!isAdmin && wait > 0) {
    return res.status(429).json({ error: `Cooling down, try again in ${Math.ceil(wait / 1000)}s`, retryAfterSeconds: Math.ceil(wait / 1000) });
  }
  if (!isAdmin && countToday >= DAILY_CAP) {
    return res.status(429).json({ error: "Today's live exercise budget is used up. Past runs and their evidence are below." });
  }
  running = true;
  store.put("kv", "demo-state", { lastStart: Date.now(), day: today, count: countToday + 1 });
  const pre: TimelineEvent[] = [];
  try {
    const continuumName = env.req("CONTINUUM_ENS_NAME");
    const { identity } = (await import("@continuum/identity")) as typeof import("@continuum/identity");
    const { atlas, atlasPayer } = (await import("@continuum/customer-agent")) as typeof import("@continuum/customer-agent");
    const { createPaidFetch } = (await import("@continuum/payments")) as typeof import("@continuum/payments");

    const t0 = Date.now();
    const { resolved, manifest } = await identity.discoverService(continuumName);
    pre.push({
      at: nowIso(),
      step: "customer.discover",
      title: `Atlas resolved ${continuumName} on Sepolia ENS and found Continuum's service endpoint`,
      status: "success",
      data: { ensName: continuumName, endpoint: resolved.records, apiBase: manifest.apiBase, ms: Date.now() - t0 },
    });

    const offer = manifest.services.find((s) => s.id === "recovery_exercise");
    if (!offer) throw new Error("Continuum's manifest does not offer recovery_exercise");
    // Atlas pays from its own operating account, not its vault executor key: the executor is
    // the credential the exercise treats as compromised, and it is replaced on every run.
    const opId = env.opt("DEMO_CUSTOMER_ACCOUNT_ID");
    const opKey = env.opt("DEMO_CUSTOMER_KEY");
    const payer = opId && opKey ? { accountId: opId, privateKey: opKey } : await atlasPayer();
    const paidFetch = createPaidFetch({ accountId: payer.accountId, privateKey: payer.privateKey, maxPerRequest: BigInt(offer.price.amount) });
    const url = new URL(offer.path, manifest.apiBase).toString();
    const { response, payment } = await paidFetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId: atlas.agentId }),
    });
    const body = (await response.json()) as { jobId?: string; error?: string };
    if (!response.ok || !body.jobId) throw new PaidRequestRefused(response.status, `Paid request failed (${response.status}): ${body.error ?? "no job id"}`);
    pre.push({
      at: nowIso(),
      step: "customer.pay",
      title: `Atlas received HTTP 402 and paid ${offer.price.display} over x402 on Hedera`,
      status: "success",
      txRef: payment?.txUrl
        ? { network: "hedera-testnet", id: payment.transactionId, url: payment.txUrl, status: "success", description: "x402 payment" }
        : undefined,
      data: { paymentId: payment?.paymentId },
    });
    prepend(body.jobId, pre);
    res.status(202).json({ jobId: body.jobId, statusUrl: `/api/jobs/${body.jobId}` });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[demo] failed:", msg);
    // Pass a refusal's own status through (429 cooling down or limit used up, 409 busy).
    // Not 502: the edge proxy replaces a 502 body with its own error page.
    const status = demoFailureStatus(e);
    const retry = status === 429 ? /retry in (\d+)s/.exec(msg) : null;
    if (retry) res.setHeader("Retry-After", retry[1]);
    res.status(status).json({ error: `The live exercise could not start: ${sanitize(msg).slice(0, 160)}`, steps: pre });
  } finally {
    running = false;
  }
}
