"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { TimelineList } from "@/components/timeline";
import { firstLine } from "@/lib/captions";
import { delayUntilNext, replayTimelineStatus, type ReplaySpeed } from "@/lib/replay";
import type { Job } from "@continuum/shared";

/**
 * Plays a stored job's timeline at the original relative timing.
 * Nothing is fetched again and nothing is sent: the events are the ones already on the job.
 */
export function ReplayPlayer({ job }: { job: Job }) {
  const [shown, setShown] = useState(1);
  const [speed, setSpeed] = useState<ReplaySpeed>(1);
  const [showAll, setShowAll] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [run, setRun] = useState(0);

  const total = job.timeline.length;
  const visible = showAll ? total : Math.min(shown, total);
  const done = visible >= total;

  useEffect(() => {
    if (!playing || showAll || shown >= total) return;
    const wait = delayUntilNext(job.timeline, shown, speed);
    const t = setTimeout(() => setShown((n) => Math.min(total, n + 1)), wait);
    return () => clearTimeout(t);
  }, [playing, showAll, shown, speed, total, job.timeline, run]);

  const slice = useMemo(() => job.timeline.slice(0, visible), [job.timeline, visible]);
  const attestationId = job.result?.attestationId;
  const failed = job.status === "failed";

  function restart() {
    setShowAll(false);
    setShown(1);
    setPlaying(true);
    setRun((n) => n + 1);
  }

  function pickSpeed(next: ReplaySpeed) {
    setShowAll(false);
    setSpeed(next);
    setPlaying(true);
  }

  function revealAll() {
    setShowAll(true);
    setShown(total);
    setPlaying(false);
  }

  return (
    <div className="space-y-4">
      {failed && (
        <p className="text-sm text-ink-3">This run failed. The replay shows the steps it recorded, labelled failed.</p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <SpeedButton active={!showAll && speed === 1 && playing} onClick={() => pickSpeed(1)}>
          1x
        </SpeedButton>
        <SpeedButton active={!showAll && speed === 4 && playing} onClick={() => pickSpeed(4)}>
          4x
        </SpeedButton>
        <SpeedButton active={showAll} onClick={revealAll}>
          Show all
        </SpeedButton>
        <button
          type="button"
          onClick={restart}
          className="rounded-md border border-line px-3 py-1.5 text-sm text-ink-2 hover:border-line-2 hover:text-ink"
        >
          Restart
        </button>
        <span className="ml-auto text-xs tabular-nums text-ink-3">
          {total === 0 ? "No steps recorded" : `${Math.min(visible, total)} of ${total}`}
        </span>
      </div>

      <div className="rounded-lg border border-line bg-bg/40 p-5">
        <h2 className="text-base font-semibold text-ink">{job.kind.replace(/_/g, " ")}</h2>
        {job.error && done && <p className="mt-2 text-sm text-red">{firstLine(job.error)}</p>}
        {total === 0 ? (
          <p className="mt-4 text-sm text-ink-3">This job has no timeline events to replay.</p>
        ) : (
          <TimelineList timeline={slice} jobStatus={replayTimelineStatus(done, job.status)} />
        )}
      </div>

      {done && attestationId && (
        <div className="rounded-lg border border-line bg-paper p-4 text-sm">
          <p className="text-ink-2">
            Attestation{" "}
            <Link href={`/attestations/${attestationId}`} className="mono text-accent hover:underline">
              {attestationId}
            </Link>
          </p>
          <p className="mt-2">
            <Link href={`/check?id=${encodeURIComponent(attestationId)}`} className="font-medium text-accent hover:underline">
              Check it in your browser
            </Link>
          </p>
        </div>
      )}
      {done && !attestationId && (
        <p className="text-sm text-ink-3">This run has no attestation id, so there is nothing to check.</p>
      )}
    </div>
  );
}

function SpeedButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-md px-3 py-1.5 text-sm font-medium ${
        active ? "bg-accent text-on-accent" : "border border-line text-ink-2 hover:border-line-2 hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}
