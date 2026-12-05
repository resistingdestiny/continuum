/**
 * Timeline and verification display helpers.
 * Jobs emit a "running" event and then a final event for the same step.
 * The UI shows one row per step, with the latest status.
 */
import type { Job, SecurityPosture, TimelineEvent } from "@continuum/shared";

export interface CheckRow {
  name: string;
  passed: boolean;
  detail: string;
  /** A verifier skip. Absent on older events that only recorded passed. */
  status?: "pass" | "fail" | "skip";
}

export interface CollapsedStep {
  step: string;
  latest: TimelineEvent;
  /** Timestamp of the first event for this step, used for duration. */
  firstAt: string;
  /** Transaction from any event of this step (the final event often omits it). */
  txRef: TimelineEvent["txRef"];
  checks: CheckRow[];
  /**
   * The job finished while this step was still running, and nothing after it
   * continued the run. A later non-error event means the step was left as running
   * only because that is all it emits.
   */
  stopped?: boolean;
}

function checksOf(data: TimelineEvent["data"]): CheckRow[] {
  const raw = data?.checks;
  if (!Array.isArray(raw)) return [];
  const out: CheckRow[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    if (typeof c.name !== "string" || typeof c.passed !== "boolean") continue;
    const status = c.status === "pass" || c.status === "fail" || c.status === "skip" ? c.status : undefined;
    out.push({ name: c.name, passed: c.passed, detail: typeof c.detail === "string" ? c.detail : "", status });
  }
  return out;
}

/**
 * One row per step occurrence, in order. A later event folds into an earlier row only when that
 * row is still "running" for the same step and the new event is a final one (the running -> final
 * pair); a step that starts again later gets its own row, so times never run backwards.
 * When the job has finished, a row that never got a final event is shown as done, not spinning.
 */
export function collapseTimeline(timeline: TimelineEvent[], jobStatus?: Job["status"]): CollapsedStep[] {
  const steps: CollapsedStep[] = [];
  for (const ev of timeline) {
    const checks = checksOf(ev.data);
    let i = -1;
    // A new "running" event is a fresh start of the step, never a continuation.
    for (let k = steps.length - 1; ev.status !== "running" && k >= 0; k--) {
      if (steps[k].step === ev.step && steps[k].latest.status === "running") {
        i = k;
        break;
      }
    }
    if (i >= 0) {
      const prev = steps[i];
      steps[i] = {
        step: ev.step,
        latest: ev,
        firstAt: prev.firstAt,
        txRef: ev.txRef ?? prev.txRef,
        checks: checks.length > 0 ? checks : prev.checks,
      };
    } else {
      steps.push({ step: ev.step, latest: ev, firstAt: ev.at, txRef: ev.txRef, checks });
    }
  }
  const finished = jobStatus !== undefined && jobStatus !== "queued" && jobStatus !== "running";
  if (!finished) return steps;
  const succeeded = jobStatus === "succeeded";
  return steps.map((s, i) => {
    if (s.latest.status !== "running") return s;
    // A later step that is not an error means the run continued, so this row
    // only ever emitted running. Stopped is reserved for the step the job cut off.
    const continued = succeeded || steps.slice(i + 1).some((next) => next.latest.status !== "error");
    return {
      ...s,
      stopped: !continued,
      latest: { ...s.latest, status: continued ? "success" : "info" },
    };
  });
}

/** Skip stays skip. A missing status falls back to the boolean. */
export function checkRowKind(check: CheckRow): "pass" | "fail" | "skip" {
  if (check.status === "skip") return "skip";
  if (check.status === "fail" || !check.passed) return "fail";
  return "pass";
}

export function isPosture(v: unknown): v is SecurityPosture {
  if (!v || typeof v !== "object") return false;
  const p = v as Record<string, unknown>;
  return typeof p.assessedAt === "string" && typeof p.score === "number" && Array.isArray(p.findings);
}

/**
 * Postures captured on a job: the assess-start snapshot (job result, when present)
 * and a later assess.after snapshot (newest posture doc stamped during that step).
 */
export function posturesFromJob(job: Job, docs: SecurityPosture[]): SecurityPosture[] {
  const found: SecurityPosture[] = [];
  if (isPosture(job.result?.posture)) found.push(job.result.posture);

  const after = [...job.timeline].reverse().find((e) => e.step === "assess.after" && e.status !== "warning" && e.status !== "error");
  if (after) {
    const at = new Date(after.at).getTime();
    const match = docs
      .filter((d) => d.agentId === job.agentId)
      .map((d) => ({ d, t: new Date(d.assessedAt).getTime() }))
      .filter((x) => Number.isFinite(x.t) && Math.abs(x.t - at) < 15_000)
      .sort((a, b) => Math.abs(a.t - at) - Math.abs(b.t - at))[0];
    if (match && !found.some((p) => p.assessedAt === match.d.assessedAt)) found.push(match.d);
  }
  return found.sort((a, b) => new Date(a.assessedAt).getTime() - new Date(b.assessedAt).getTime());
}
