/**
 * Continuum API. Integration owner: lead. Payment gate (gate.ts) owner: Kimi 4.
 * Job orchestration lives in @continuum/security-agent; this file only wires HTTP to it.
 */
import express from "express";
import cors from "cors";
import { env, store, newId, nowIso, assertNoOwnerKeys, type Job, type TimelineEvent, type ServiceManifest } from "@continuum/shared";
import { paymentGate } from "./gate.ts";
import { buildManifest } from "./manifest.ts";
import { runJob, sanitize } from "./jobs.ts";
import { runDemoExercise } from "./demo.ts";
import { tryOldKey } from "./old-key.ts";

// Owner and deploy keys never live in the API process (they stay in .env.owner for scripts).
assertNoOwnerKeys("continuum-api");

const app = express();
// The public site is reached through a reverse proxy. Trust the first hop so
// req.ip is the client address from X-Forwarded-For, not the proxy itself.
app.set("trust proxy", 1);
app.use(cors());
app.use(express.json({ limit: "256kb" }));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "continuum", time: nowIso() });
});

app.get("/api/services", async (_req, res, next) => {
  try {
    const m: ServiceManifest = await buildManifest();
    res.json(m);
  } catch (e) {
    next(e);
  }
});

app.get("/api/agents", (_req, res) => {
  res.json(store.list("agent"));
});
app.get("/api/agents/:id", (req, res) => {
  const a = store.get("agent", req.params.id);
  if (!a) return res.status(404).json({ error: "unknown agent" });
  res.json(a);
});
/** Live vault reads for the dashboard, cached briefly so page polling does not hammer the RPC. */
const liveVault = new Map<string, { at: number; state: unknown }>();
/** Latest vault read and when it was taken; `stale` when the newest attempt failed and an older read is served. */
async function readLiveVault(address: string): Promise<{ state: unknown; at: number; stale: boolean } | undefined> {
  const hit = liveVault.get(address);
  if (hit && Date.now() - hit.at < 15_000) return { ...hit, stale: false };
  try {
    const { readVaultState } = (await import("@continuum/security-agent")) as { readVaultState: (a: string) => Promise<unknown> };
    const state = await readVaultState(address);
    const fresh = { at: Date.now(), state };
    liveVault.set(address, fresh);
    return { ...fresh, stale: false };
  } catch (e) {
    console.warn("[api] live vault read failed:", sanitize(e instanceof Error ? e.message : String(e)));
    return hit ? { ...hit, stale: true } : undefined;
  }
}

app.get("/api/security/:id", async (req, res) => {
  const p = store.list<Record<string, unknown> & { vault?: { address?: string } }>("posture", { agentId: req.params.id, limit: 1 })[0];
  if (!p) return res.status(404).json({ error: "no assessment yet" });
  // The posture is a snapshot from the last assessment; the vault block is re-read live so balances
  // and the executor shown between exercises are current. `vaultAssessed` keeps the snapshot.
  const live = p.vault?.address ? await readLiveVault(p.vault.address) : undefined;
  res.json(
    live
      ? { ...p, vault: live.state, vaultAssessed: p.vault, vaultReadAt: new Date(live.at).toISOString(), vaultStale: live.stale }
      : p,
  );
});

function createJob(kind: Job["kind"], agentId: string, paymentId?: string, target?: Record<string, string>): Job {
  const job: Job & { target?: Record<string, string> } = {
    ...(target ? { target } : {}),
    jobId: newId("job"),
    kind,
    agentId,
    status: "queued",
    createdAt: nowIso(),
    updatedAt: nowIso(),
    paymentId,
    timeline: [],
  };
  store.put("job", job.jobId, job, agentId);
  return job;
}

/**
 * Assessments work for any Hedera agent, not only registered ones: body is
 * { agentId } for a protected agent, or { hederaAccountId } / { evmAddress } (+ optional ensName)
 * for any other agent's account. Validated before payment so a bad request is never charged.
 */
function assessmentTarget(body: Record<string, unknown> | undefined): { agentId: string; target?: Record<string, string> } | string {
  const b = body ?? {};
  const agentId = typeof b.agentId === "string" ? b.agentId : "";
  if (agentId) return store.get("agent", agentId) ? { agentId } : "unknown agentId; for any other agent send hederaAccountId or evmAddress";
  const hederaAccountId = typeof b.hederaAccountId === "string" ? b.hederaAccountId.trim() : "";
  const evmAddress = typeof b.evmAddress === "string" ? b.evmAddress.trim() : "";
  const ensName = typeof b.ensName === "string" ? b.ensName.trim().slice(0, 255) : "";
  if (hederaAccountId && !/^0\.0\.\d{1,12}$/.test(hederaAccountId)) return "hederaAccountId must look like 0.0.12345";
  if (evmAddress && !/^0x[0-9a-fA-F]{40}$/.test(evmAddress)) return "evmAddress must be a 0x-prefixed 20-byte address";
  if (!hederaAccountId && !evmAddress) return "send agentId, hederaAccountId or evmAddress";
  const target: Record<string, string> = {};
  if (hederaAccountId) target.hederaAccountId = hederaAccountId;
  if (evmAddress) target.evmAddress = evmAddress;
  if (ensName) target.ensName = ensName;
  return { agentId: `account:${hederaAccountId || evmAddress.toLowerCase()}`, target };
}

app.post("/api/assessments", paymentGate("security_assessment", (req) => {
  const t = assessmentTarget(req.body);
  return typeof t === "string" ? t : null;
}), (req, res) => {
  const t = assessmentTarget(req.body);
  if (typeof t === "string") return res.status(400).json({ error: t });
  const job = createJob("security_assessment", t.agentId, res.locals.paymentId, t.target);
  void runJob(job.jobId);
  res.status(202).json({ jobId: job.jobId, statusUrl: `/api/jobs/${job.jobId}` });
});

const EXERCISE_COOLDOWN_MS = Number(env.opt("EXERCISE_COOLDOWN_MS") ?? 3 * 60_000);
/** Runs BEFORE the payment gate, so a refused request is never charged. */
const exercisePrecheck: express.RequestHandler = (req, res, next) => {
  const agentId = String(req.body?.agentId ?? "");
  const agent = store.get<{ exerciseEligible?: boolean }>("agent", agentId);
  if (!agent) return res.status(400).json({ error: "agentId must be a registered agent" });
  if (!agent.exerciseEligible) return res.status(403).json({ error: "recovery exercises only run on agents registered as isolated test environments" });
  const recent = store.list<Job>("job", { agentId, limit: 10 }).filter((j) => j.kind === "recovery_exercise");
  const active = recent.find((j) => j.status === "queued" || j.status === "running");
  if (active) return res.status(409).json({ error: "an exercise is already running for this agent", jobId: active.jobId });
  const last = recent[0];
  const wait = last ? Date.parse(last.createdAt) + EXERCISE_COOLDOWN_MS - Date.now() : 0;
  if (wait > 0) return res.status(429).json({ error: `cooling down, retry in ${Math.ceil(wait / 1000)}s`, retryAfterSeconds: Math.ceil(wait / 1000) });
  next();
};

app.post("/api/recovery-exercises", exercisePrecheck, paymentGate("recovery_exercise"), (req, res) => {
  const agentId = String(req.body?.agentId ?? "");
  const job = createJob("recovery_exercise", agentId, res.locals.paymentId);
  void runJob(job.jobId);
  res.status(202).json({ jobId: job.jobId, statusUrl: `/api/jobs/${job.jobId}` });
});

app.get("/api/jobs/:id", (req, res) => {
  const j = store.get<Job>("job", req.params.id);
  if (!j) return res.status(404).json({ error: "unknown job" });
  res.json(j);
});
app.get("/api/jobs", (_req, res) => {
  res.json(store.list<Job>("job", { limit: 50 }));
});

app.get("/api/attestations", (_req, res) => {
  res.json(store.list("attestation", { limit: 100 }));
});
app.get("/api/attestations/:id", (req, res) => {
  const a = store.get("attestation", req.params.id);
  if (!a) return res.status(404).json({ error: "unknown attestation" });
  res.json(a);
});
// Signed post-quantum credential statements, so anyone can re-check one named in an attestation.
app.get("/api/pq/statements/:hash", (req, res) => {
  const st = store.get("pq_statement", req.params.hash);
  if (!st) return res.status(404).json({ error: "unknown statement" });
  res.json(st);
});
app.get("/api/attestations/:id/verify", (req, res, next) => {
  if (!store.get("attestation", req.params.id)) return res.status(404).json({ error: "unknown attestation" });
  next();
}, paymentGate("attestation_verification"), async (req, res, next) => {
  try {
    const { verifyAttestationById } = await import("./verify.ts");
    res.json(await verifyAttestationById(req.params.id));
  } catch (e) {
    next(e);
  }
});

/**
 * Mirror-node reconciliation of every ledger record. Runs at startup and every 5 minutes so a
 * payment whose confirmation lagged is upgraded from pending, and the last report is public.
 */
let lastReconcile: unknown;
async function runReconcile(): Promise<void> {
  try {
    const { reconcile } = (await import("@continuum/payments")) as { reconcile: () => Promise<unknown> };
    lastReconcile = await reconcile();
  } catch (e) {
    console.warn("[api] reconcile failed:", sanitize(e instanceof Error ? e.message : String(e)));
  }
}
app.get("/api/ledger/reconcile", (_req, res) => {
  if (!lastReconcile) return res.status(503).json({ error: "first reconciliation still running" });
  res.json(lastReconcile);
});

app.get("/api/ledger", async (_req, res, next) => {
  try {
    const { ledgerSummary } = await import("./ledger.ts");
    res.json(await ledgerSummary());
  } catch (e) {
    next(e);
  }
});

app.post("/api/demo/run-exercise", (req, res) => void runDemoExercise(req, res));
app.post("/api/demo/try-old-key", (req, res) => void tryOldKey(req, res));

app.get("/api/events", (_req, res) => {
  res.json(store.list<TimelineEvent>("event", { limit: 200 }));
});

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error("[api] error:", msg);
  res.status(500).json({ error: "internal error" });
});

/**
 * Jobs still queued or running belong to a previous process (jobs run in-process). Mark them
 * failed so the one-exercise-at-a-time rule cannot block the route forever after a restart.
 */
function failInterruptedJobs(): number {
  let n = 0;
  for (const j of store.list<Job>("job", { limit: 500 })) {
    if (j.status !== "queued" && j.status !== "running") continue;
    const error = "interrupted by an API restart; start a new job";
    store.update<Job>("job", j.jobId, (x) => ({ ...x, status: "failed", error, updatedAt: nowIso() }));
    const ev: TimelineEvent = { at: nowIso(), step: "job.failed", title: `Job failed: ${error}`, status: "error" };
    store.put("event", `${j.jobId}:${Date.now()}:restart`, { ...ev, jobId: j.jobId });
    n++;
  }
  return n;
}

const port = env.apiPort();
const interrupted = failInterruptedJobs();
app.listen(port, "127.0.0.1", async () => {
  console.log(`[api] continuum listening on 127.0.0.1:${port}`);
  if (interrupted > 0) console.log(`[api] marked ${interrupted} interrupted job(s) failed`);
  void runReconcile();
  setInterval(() => void runReconcile(), 5 * 60_000).unref();
  try {
    const sa = (await import("@continuum/security-agent")) as Record<string, unknown>;
    const reg = sa.registerAtlasFromEnv as (() => Promise<unknown>) | undefined;
    if (reg) {
      await reg();
      console.log("[api] registered protected agents from env");
    }
  } catch (e) {
    console.error("[api] agent registration skipped:", e instanceof Error ? e.message : e);
  }
});
