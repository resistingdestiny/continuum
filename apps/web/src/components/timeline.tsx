"use client";

import { StatusBadge, TxLink } from "@/components/primitives";
import { captionForStatus, firstLine } from "@/lib/captions";
import { formatTime } from "@/lib/format";
import { checkRowKind, collapseTimeline, type CheckRow, type CollapsedStep } from "@/lib/timeline";
import type { Job, TimelineEvent } from "@continuum/shared";

function CheckList({ checks }: { checks: CheckRow[] }) {
  if (checks.length === 0) return null;
  const skipped = checks.filter((c) => checkRowKind(c) === "skip");
  const failed = checks.filter((c) => checkRowKind(c) === "fail");
  const passed = checks.filter((c) => checkRowKind(c) === "pass");
  return (
    <div className="mt-2 space-y-1.5">
      {failed.map((c) => (
        <div key={c.name} className="rounded-md border border-red/40 bg-red-soft p-2.5 text-sm">
          <div className="font-semibold text-red">{c.name} failed</div>
          {c.detail && <div className="mt-0.5 text-ink-2">{firstLine(c.detail)}</div>}
        </div>
      ))}
      {skipped.map((c) => (
        <div key={c.name} className="rounded-md border border-line bg-wash p-2.5 text-sm">
          <div className="font-semibold text-ink-3">{c.name} skipped</div>
          {c.detail && <div className="mt-0.5 text-ink-3">{firstLine(c.detail)}</div>}
        </div>
      ))}
      {passed.length > 0 && (
        <p className="text-xs text-ink-3">
          {passed.length} check{passed.length === 1 ? "" : "s"} passed
          <span className="mono"> · {passed.map((c) => c.name).join(", ")}</span>
        </p>
      )}
    </div>
  );
}

function StepRow({ s, i, prev, isLast }: { s: CollapsedStep; i: number; prev?: CollapsedStep; isLast: boolean }) {
  const ev = s.latest;
  const durMs = prev ? new Date(s.firstAt).getTime() - new Date(prev.firstAt).getTime() : null;
  const spinning = ev.status === "running";
  const caption = captionForStatus(s.step, ev.status, ev.title, { stopped: s.stopped });
  return (
    <li key={`${s.step}-${i}`} className="relative flex gap-3 pb-5">
      <div className="flex flex-col items-center">
        <span
          className={`mt-1.5 h-3 w-3 rounded-full ${
            ev.status === "success"
              ? "bg-green"
              : ev.status === "error"
                ? "bg-red"
                : ev.status === "warning"
                  ? "bg-amber"
                  : spinning
                    ? "animate-pulse bg-blue"
                    : "bg-line"
          }`}
        />
        {!isLast && <span className="mt-1 w-px flex-1 bg-line" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-base font-semibold text-ink">{firstLine(ev.title)}</span>
          {spinning ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue">
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-blue border-t-transparent" />
              running
            </span>
          ) : (
            <StatusBadge value={ev.status} />
          )}
        </div>
        {caption && <p className="mt-1 text-xs text-ink-3">{caption}</p>}
        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-3">
          <span>{formatTime(ev.at)}</span>
          {durMs !== null && durMs >= 0 && <span>+{(durMs / 1000).toFixed(1)} s</span>}
          <span className="mono text-xs">{ev.step}</span>
          {s.txRef && (
            <span className="rounded-md bg-accent-soft px-2 py-0.5">
              <TxLink tx={s.txRef} />
            </span>
          )}
        </div>
        {!spinning && <CheckList checks={s.checks} />}
      </div>
    </li>
  );
}

/** Vertical recovery timeline. Same rows the dashboard and the replay page share. */
export function TimelineList({
  timeline,
  jobStatus,
}: {
  timeline: TimelineEvent[];
  jobStatus?: Job["status"];
}) {
  const steps = collapseTimeline(timeline, jobStatus);
  if (steps.length === 0) {
    return <p className="mt-4 text-sm text-ink-3">Waiting for the first step.</p>;
  }
  return (
    <ol className="mt-4 space-y-0">
      {steps.map((s, i) => (
        <StepRow key={`${s.step}-${i}`} s={s} i={i} prev={i > 0 ? steps[i - 1] : undefined} isLast={i === steps.length - 1} />
      ))}
    </ol>
  );
}

export function JobStepper({ job }: { job: Job }) {
  return (
    <div className="rounded-lg border border-line bg-bg/40 p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-base font-semibold text-ink">{job.kind.replace(/_/g, " ")}</h3>
        <StatusBadge value={job.status} />
        <span className="mono text-xs text-ink-3">{job.jobId}</span>
        <span className="ml-auto text-xs text-ink-3">{formatTime(job.createdAt)}</span>
      </div>
      {job.error && <p className="mt-2 text-sm text-red">{firstLine(job.error)}</p>}
      <TimelineList timeline={job.timeline} jobStatus={job.status} />
      {job.result?.attestationId && (
        <p className="mt-2 text-sm">
          <a href={`/attestations/${job.result.attestationId}`} className="text-accent hover:underline">
            View the attestation →
          </a>
        </p>
      )}
    </div>
  );
}
