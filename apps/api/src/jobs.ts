/** Job runner: dispatches to @continuum/security-agent. Lead wires the real agent at integration. */
import { store, nowIso, type Job, type TimelineEvent } from "@continuum/shared";

/** A hung RPC must not block the next run until process restart. */
export const JOB_DEADLINE_MS = 10 * 60 * 1000;

/** Deep-sanitizes strings in event data (secrets, local paths) before they reach the public store. */
function scrub(v: unknown): unknown {
  if (typeof v === "string") return sanitize(v);
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x)]));
  return v;
}

export function emitter(jobId: string) {
  return (e: Omit<TimelineEvent, "at"> & { at?: string }) => {
    // Public timeline: one human line per step. Library error dumps (multi-line) are cut to their first line.
    const firstLine = sanitize(String(e.title ?? "")).split("\n")[0].trim().slice(0, 240);
    const ev: TimelineEvent = { ...e, title: firstLine, data: e.data ? (scrub(e.data) as TimelineEvent["data"]) : e.data, at: e.at ?? nowIso() };
    store.update<Job>("job", jobId, (j) => ({ ...j, timeline: [...j.timeline, ev], updatedAt: nowIso() }));
    store.put("event", `${jobId}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`, { ...ev, jobId });
  };
}

async function releaseJobLock(agentId: string): Promise<void> {
  try {
    const sa = (await import("@continuum/security-agent")) as { releaseExerciseLock?: (id: string) => void };
    sa.releaseExerciseLock?.(agentId);
  } catch {
    // lock release is best-effort; a restart also clears locks
  }
}

/** Fail a still-open job past its deadline and release its exercise lock. */
export async function onJobDeadline(jobId: string, agentId: string): Promise<boolean> {
  const error = `job exceeded the ${JOB_DEADLINE_MS / 60_000} minute deadline`;
  if (!failOpenJob(jobId, error)) return false;
  await releaseJobLock(agentId);
  return true;
}

/**
 * Jobs still queued or running belong to a previous process. Mark them failed and release
 * their exercise locks so a restart cannot block the next run.
 */
export async function failInterruptedJobs(): Promise<number> {
  const agentIds = new Set<string>();
  let n = 0;
  for (const j of store.list<Job>("job", { limit: 500 })) {
    if (j.status !== "queued" && j.status !== "running") continue;
    const error = "interrupted by an API restart; start a new job";
    store.update<Job>("job", j.jobId, (x) => ({ ...x, status: "failed", error, updatedAt: nowIso() }));
    const ev: TimelineEvent = { at: nowIso(), step: "job.failed", title: `Job failed: ${error}`, status: "error" };
    store.put("event", `${j.jobId}:${Date.now()}:restart`, { ...ev, jobId: j.jobId });
    agentIds.add(j.agentId);
    n++;
  }
  for (const a of store.list<{ agentId: string }>("agent", { limit: 500 })) agentIds.add(a.agentId);
  const sa = (await import("@continuum/security-agent")) as { releaseExerciseLocksFor?: (ids: Iterable<string>) => number };
  sa.releaseExerciseLocksFor?.(agentIds);
  return n;
}

/** Fail a still-open job. Returns false if it already finished, so a late deadline cannot overwrite success. */
export function failOpenJob(jobId: string, error: string): boolean {
  const cur = store.get<Job>("job", jobId);
  if (!cur || (cur.status !== "running" && cur.status !== "queued")) return false;
  store.update<Job>("job", jobId, (j) => {
    if (j.status !== "running" && j.status !== "queued") return j;
    return { ...j, status: "failed", error, updatedAt: nowIso() };
  });
  const after = store.get<Job>("job", jobId);
  if (after?.status !== "failed" || after.error !== error) return false;
  const ev: TimelineEvent = { at: nowIso(), step: "job.failed", title: `Job failed: ${error}`, status: "error" };
  store.put("event", `${jobId}:${Date.now()}:deadline`, { ...ev, jobId });
  return true;
}

export async function runJob(jobId: string): Promise<void> {
  const emit = emitter(jobId);
  store.update<Job>("job", jobId, (j) => ({ ...j, status: "running", updatedAt: nowIso() }));
  const started = store.get<Job>("job", jobId);
  // Only a recovery exercise holds the agent's exercise lock; other jobs must never release it.
  const holdsLock = started?.kind === "recovery_exercise";
  const deadline = setTimeout(() => {
    if (started?.agentId) {
      if (holdsLock) void onJobDeadline(jobId, started.agentId);
      else failOpenJob(jobId, `job exceeded the ${JOB_DEADLINE_MS / 60_000} minute deadline`);
    }
  }, JOB_DEADLINE_MS);
  deadline.unref?.();
  try {
    const job = store.get<Job>("job", jobId)!;
    const agent = await import("@continuum/security-agent");
    const sa = (agent as Record<string, unknown>).securityAgent as
      | { assess: Function; runRecoveryExercise: Function }
      | undefined;
    const assessAccount = (agent as Record<string, unknown>).assessAccount as ((t: unknown) => Promise<unknown>) | undefined;
    if (!sa) throw new Error("security agent not wired yet");
    const target = (job as Job & { target?: Record<string, string> }).target;
    if (job.kind === "security_assessment" && target) {
      if (!assessAccount) throw new Error("account assessment not available");
      emit({ step: "assess.account", title: `Assessing ${target.hederaAccountId ?? target.evmAddress} from public Hedera mirror node data`, status: "running" });
      const posture = await assessAccount(target);
      store.put("posture", `${jobId}`, posture as object, job.agentId);
      const ps = posture as { score?: number; status?: string };
      // Same step key as the "running" event, so the timeline collapses to one row.
      emit({ step: "assess.account", title: `Assessment complete: score ${ps.score ?? "?"}/100 (${ps.status ?? "unknown"})`, status: "success" });
      store.update<Job>("job", jobId, (j) => ({ ...j, status: "succeeded", result: { posture: posture as Job["result"] extends infer R ? R extends { posture?: infer P } ? P : never : never }, updatedAt: nowIso() }));
    } else if (job.kind === "security_assessment") {
      const posture = await sa.assess(job.agentId, emit);
      store.update<Job>("job", jobId, (j) => ({ ...j, status: "succeeded", result: { posture }, updatedAt: nowIso() }));
    } else {
      const r = await sa.runRecoveryExercise(job.agentId, emit);
      // A recovery job succeeds only with a passed attestation; anything else is a failure.
      const attestationId = (r as { attestationId?: string } | undefined)?.attestationId;
      const att = attestationId ? store.get<{ testResult?: string; checks?: { name: string; passed: boolean }[] }>("attestation", attestationId) : undefined;
      if (!att || att.testResult !== "passed") {
        const failed = att?.checks?.filter((c) => !c.passed).map((c) => c.name).join(", ");
        const msg = !attestationId
          ? "the exercise ended without an attestation"
          : !att
            ? `attestation ${attestationId} was not stored`
            : `attestation ${attestationId} did not pass${failed ? `: ${failed}` : ""}`;
        emit({ step: "job.failed", title: `Job failed: ${msg}`, status: "error" });
        store.update<Job>("job", jobId, (j) => ({ ...j, status: "failed", result: r, error: msg, updatedAt: nowIso() }));
        return;
      }
      store.update<Job>("job", jobId, (j) => ({ ...j, status: "succeeded", result: r, updatedAt: nowIso() }));
    }
  } catch (e) {
    const msg = sanitize(e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 240);
    const cur = store.get<Job>("job", jobId);
    if (cur && (cur.status === "running" || cur.status === "queued")) {
      emit({ step: "job.failed", title: `Job failed: ${msg}`, status: "error" });
      store.update<Job>("job", jobId, (j) => ({ ...j, status: "failed", error: msg, updatedAt: nowIso() }));
    }
  } finally {
    // The exercise releases its own lock when it ends; releasing here could free a lock
    // that a concurrent exercise for the same agent holds.
    clearTimeout(deadline);
  }
}

/** Strip anything that looks like a secret or a local path before it reaches public job timelines. */
export function sanitize(msg: string): string {
  let out = msg.slice(0, 400);
  for (const [k, v] of Object.entries(process.env)) {
    if (v && v.length >= 16 && /KEY|PK|TOKEN|SECRET/.test(k)) out = out.split(v).join("[redacted]");
  }
  return out.replace(/\/home\/[^\s"']+/g, "[path]");
}
