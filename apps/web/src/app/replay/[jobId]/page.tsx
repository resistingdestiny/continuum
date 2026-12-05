"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";
import { StatusBadge } from "@/components/primitives";
import { ReplayPlayer } from "@/components/replay-player";
import { api, type ApiResult } from "@/lib/api";
import { firstLine } from "@/lib/captions";
import { formatUtc } from "@/lib/format";
import type { Job } from "@continuum/shared";

export default function ReplayPage({ params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = use(params);
  const [job, setJob] = useState<ApiResult<Job>>({ state: "loading" });

  useEffect(() => {
    const ac = new AbortController();
    setJob({ state: "loading" });
    api
      .jobOnce(jobId, ac.signal)
      .then((data) => {
        if (!ac.signal.aborted) setJob({ state: "ready", data });
      })
      .catch((e: unknown) => {
        if (!ac.signal.aborted) setJob({ state: "error", message: e instanceof Error ? e.message : String(e) });
      });
    return () => ac.abort();
  }, [jobId]);

  return (
    <div className="space-y-6">
      <div>
        <Link href="/dashboard" className="text-sm text-accent hover:underline">
          ← dashboard
        </Link>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-ink">Replay</h1>
      </div>

      <div className="rounded-lg border border-line bg-wash p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center rounded bg-violet-soft px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-violet ring-1 ring-inset ring-current/20">
            Replay
          </span>
          {job.state === "ready" && <StatusBadge value={job.data.status} />}
          <span className="mono text-xs text-ink-3">{jobId}</span>
        </div>
        <p className="mt-2 text-sm text-ink">
          {job.state === "ready"
            ? `Replay of a real run from ${formatUtc(job.data.timeline[0]?.at ?? job.data.createdAt)}. Every link is the real transaction from that run. Nothing is sent now.`
            : "Replay of a stored run. Every link is a real transaction from that run. Nothing is sent now."}
        </p>
        <p className="mt-1 text-sm text-ink-3">This page does not start a live exercise and does not spend HBAR.</p>
      </div>

      {job.state === "loading" && (
        <div className="space-y-2 py-2" role="status" aria-label="Loading">
          <div className="h-3 w-2/3 animate-pulse rounded bg-wash" />
          <div className="h-3 w-1/2 animate-pulse rounded bg-wash" />
        </div>
      )}

      {job.state === "error" && <ReplayError message={job.message} />}

      {job.state === "ready" && <ReplayPlayer job={job.data} />}
    </div>
  );
}

function ReplayError({ message }: { message: string }) {
  const unknown = /unknown job|404/i.test(message);
  return (
    <div className="rounded-lg border border-line bg-wash p-4 text-sm">
      <p className="font-medium text-ink-2">{unknown ? "Unknown job" : "This replay could not be loaded"}</p>
      <p className="mt-1 text-ink-3">
        {unknown
          ? "No stored run has that id. Check the link, or pick a run from the dashboard."
          : "The job could not be read from the API. Nothing was sent."}
      </p>
      <p className="mono mt-2 text-xs text-ink-3">{firstLine(message)}</p>
    </div>
  );
}
