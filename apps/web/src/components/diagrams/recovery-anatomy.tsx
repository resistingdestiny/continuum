"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { api } from "@/lib/api";
import { usePoll } from "@/lib/usePoll";
import { buildRecoveryDiagram, jobForAttestation, LANES, type DiagramArrow, type Lane } from "@/lib/recovery-diagram";
import { useDraw } from "./use-draw";

const LANE_X = [92, 236, 380, 524, 668];
const WIDTH = 760;
const TOP = 54;
const ROW = 64;

function laneIndex(id: Lane): number {
  return LANES.findIndex((l) => l.id === id);
}

export function RecoveryAnatomy() {
  const attestations = usePoll(api.attestations, 8000);
  const jobs = usePoll(api.jobs, 8000);
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [replay, setReplay] = useState(0);
  const { drawn, reduce } = useDraw(node, replay);

  const diagram = useMemo(() => {
    const passed = attestations.state === "ready" ? attestations.data.find((a) => a.testResult === "passed") : undefined;
    const job =
      passed && jobs.state === "ready" ? jobForAttestation(jobs.data, passed.attestationId) : undefined;
    return buildRecoveryDiagram(passed && job ? passed : undefined, job);
  }, [attestations, jobs]);

  return (
    <section ref={setNode} className="overflow-hidden rounded-lg border border-line bg-paper">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-5 py-4">
        <div>
          <div className="label">Anatomy of a recovery</div>
          <h2 className="mt-1 text-lg font-semibold tracking-tight text-ink">{diagram.header}</h2>
          {diagram.mode === "illustration" && (
            <p className="mt-1 text-xs text-ink-3">No passed run is loaded, so this shows the steps without times or hashes.</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {!reduce && (
            <button type="button" onClick={() => setReplay((n) => n + 1)} className="text-ink-3 hover:text-ink">
              Replay
            </button>
          )}
          {diagram.jobId && (
            <Link href={`/replay/${diagram.jobId}`} className="text-accent hover:underline">
              Open this run
            </Link>
          )}
          {diagram.attestationId && (
            <Link href={`/check?id=${diagram.attestationId}`} className="text-accent hover:underline">
              Check its proof in your browser
            </Link>
          )}
        </div>
      </div>

      <div className="hidden overflow-x-auto px-2 py-4 md:block">
        <svg viewBox={`0 0 ${WIDTH} ${TOP + diagram.arrows.length * ROW + 16}`} className="mx-auto h-auto w-full max-w-4xl" role="img" aria-label={diagram.header}>
          {LANES.map((lane, i) => (
            <g key={lane.id}>
              <text x={LANE_X[i]} y={18} textAnchor="middle" className="fill-ink" fontSize="12" fontFamily="ui-sans-serif, system-ui, sans-serif">
                {lane.label}
              </text>
              <text x={LANE_X[i]} y={32} textAnchor="middle" className="fill-ink-3" fontSize="9" fontFamily="ui-monospace, monospace" letterSpacing="0.08em">
                {lane.where.toUpperCase()}
              </text>
              <line x1={LANE_X[i]} y1={42} x2={LANE_X[i]} y2={TOP + diagram.arrows.length * ROW} stroke="#1b2330" strokeWidth="1" />
            </g>
          ))}
          {diagram.arrows.map((arrow, i) => (
            <ArrowRow key={arrow.id} arrow={arrow} index={i} drawn={drawn} />
          ))}
        </svg>
      </div>

      <ol className="space-y-3 px-4 py-4 md:hidden">
        {diagram.arrows.map((arrow, i) => (
          <li key={arrow.id} className="border-l border-line pl-3">
            <div className="flex items-center gap-2 text-xs text-ink-3">
              <span className="mono">{String(i + 1).padStart(2, "0")}</span>
              <span>{LANES.find((l) => l.id === arrow.from)?.label} to {LANES.find((l) => l.id === arrow.to)?.label}</span>
              <Mark mark={arrow.mark} />
            </div>
            <p className="mt-1 text-sm text-ink">{arrow.label}</p>
            <ArrowMeta arrow={arrow} />
          </li>
        ))}
      </ol>
    </section>
  );
}

function ArrowRow({ arrow, index, drawn }: { arrow: DiagramArrow; index: number; drawn: boolean }) {
  const y = TOP + index * ROW + 28;
  const from = laneIndex(arrow.from);
  const to = laneIndex(arrow.to);
  const x1 = LANE_X[from];
  const x2 = LANE_X[to];
  const self = from === to;
  const left = Math.min(from, to);
  const path = self
    ? `M ${x1} ${y - 8} C ${x1 + 42} ${y - 20}, ${x1 + 42} ${y + 16}, ${x1 + 2} ${y + 8}`
    : `M ${x1} ${y} L ${x2} ${y}`;
  const endX = self ? x1 + 2 : x2;
  const endY = self ? y + 8 : y;
  const delay = index * 0.45;
  const labelX = self ? x1 + 50 : LANE_X[left] + 10;
  const meta = [arrow.elapsed, arrow.hash].filter(Boolean).join("  ");
  return (
    <g>
      <path
        d={path}
        fill="none"
        stroke={arrow.mark === "revert" ? "#ff6b6b" : "#5b9bff"}
        strokeWidth="1"
        strokeDasharray="280"
        strokeDashoffset={drawn ? 0 : 280}
        style={{ transition: `stroke-dashoffset 0.45s ease ${delay}s` }}
      />
      <g style={{ opacity: drawn ? 1 : 0, transition: `opacity 0.2s ease ${delay + 0.4}s` }}>
        {arrow.mark === "revert" ? <Cross x={endX} y={endY} /> : <Tick x={endX} y={endY} />}
      </g>
      <text x={labelX} y={y - 10} textAnchor="start" fontSize="11" className="fill-ink-2" fontFamily="ui-sans-serif, system-ui, sans-serif">
        {arrow.label}
      </text>
      {meta && (
        <a href={arrow.href} target="_blank" rel="noopener noreferrer">
          <text x={labelX} y={y + 16} textAnchor="start" fontSize="10" className="fill-ink-3" fontFamily="ui-monospace, monospace">
            {meta}
          </text>
        </a>
      )}
    </g>
  );
}

function Tick({ x, y }: { x: number; y: number }) {
  return <path d={`M ${x - 4} ${y} l 2.5 2.5 l 5 -5`} fill="none" stroke="#3ddc97" strokeWidth="1.4" strokeLinecap="round" />;
}

function Cross({ x, y }: { x: number; y: number }) {
  return (
    <g stroke="#ff6b6b" strokeWidth="1.4" strokeLinecap="round">
      <line x1={x - 3.5} y1={y - 3.5} x2={x + 3.5} y2={y + 3.5} />
      <line x1={x + 3.5} y1={y - 3.5} x2={x - 3.5} y2={y + 3.5} />
    </g>
  );
}

function Mark({ mark }: { mark: DiagramArrow["mark"] }) {
  return <span className={mark === "revert" ? "text-red" : "text-green"}>{mark === "revert" ? "reverts" : "ok"}</span>;
}

function ArrowMeta({ arrow }: { arrow: DiagramArrow }) {
  if (!arrow.hash && !arrow.elapsed) return null;
  const text = [arrow.elapsed, arrow.hash].filter(Boolean).join("  ");
  return arrow.href ? (
    <a href={arrow.href} target="_blank" rel="noopener noreferrer" className="mono mt-0.5 block text-xs text-accent hover:underline">
      {text}
    </a>
  ) : (
    <span className="mono mt-0.5 block text-xs text-ink-3">{text}</span>
  );
}
