/** Job runner: dispatches to @continuum/security-agent. Lead wires the real agent at integration. */
import { store, nowIso, type Job, type TimelineEvent } from "@continuum/shared";

export function emitter(jobId: string) {
  return (e: Omit<TimelineEvent, "at"> & { at?: string }) => {
    const ev: TimelineEvent = { ...e, at: e.at ?? nowIso() };
    store.update<Job>("job", jobId, (j) => ({ ...j, timeline: [...j.timeline, ev], updatedAt: nowIso() }));
    store.put("event", `${jobId}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`, { ...ev, jobId });
  };
}

export async function runJob(jobId: string): Promise<void> {
  const emit = emitter(jobId);
  store.update<Job>("job", jobId, (j) => ({ ...j, status: "running", updatedAt: nowIso() }));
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
      emit({ step: "assess.done", title: "Assessment complete", status: "success" });
      store.update<Job>("job", jobId, (j) => ({ ...j, status: "succeeded", result: { posture: posture as Job["result"] extends infer R ? R extends { posture?: infer P } ? P : never : never }, updatedAt: nowIso() }));
    } else if (job.kind === "security_assessment") {
      const posture = await sa.assess(job.agentId, emit);
      store.update<Job>("job", jobId, (j) => ({ ...j, status: "succeeded", result: { posture }, updatedAt: nowIso() }));
    } else {
      const r = await sa.runRecoveryExercise(job.agentId, emit);
      store.update<Job>("job", jobId, (j) => ({ ...j, status: "succeeded", result: r, updatedAt: nowIso() }));
    }
  } catch (e) {
    const msg = sanitize(e instanceof Error ? e.message : String(e));
    emit({ step: "job.failed", title: `Job failed: ${msg}`, status: "error" });
    store.update<Job>("job", jobId, (j) => ({ ...j, status: "failed", error: msg, updatedAt: nowIso() }));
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
