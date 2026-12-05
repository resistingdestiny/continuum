"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { api } from "@/lib/api";
import { usePoll } from "@/lib/usePoll";
import { buildRecoveryDiagram, jobForAttestation, LANES, type DiagramArrow, type Lane } from "@/lib/recovery-diagram";
import { useDraw } from "./use-draw";
import { agentEnsName, checkHref } from "@/lib/judge-links";

/** viewBox width. Lanes are spread across it, with room for the end marks. */
const WIDTH = 1120;
const PAD = 88;
const TOP = 52;
const ROW = 72;
const LANE_X = LANES.map((_, i) => PAD + (i * (WIDTH - PAD * 2)) / (LANES.length - 1));

function laneIndex(id: Lane): number {
  return LANES.findIndex((l) => l.id === id);
}

export function RecoveryAnatomy() {
  const attestations = usePoll(api.attestations, 8000);
  const jobs = usePoll(api.jobs, 8000);
  const agents = usePoll(api.agents, 30000);
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [replay, setReplay] = useState(0);
  const { drawn, reduce } = useDraw(node, replay);

  const diagram = useMemo(() => {
    const passed = attestations.state === "ready" ? attestations.data.find((a) => a.testResult === "passed") : undefined;
    const job =
      passed && jobs.state === "ready" ? jobForAttestation(jobs.data, passed.attestationId) : undefined;
    return buildRecoveryDiagram(passed && job ? passed : undefined, job);
  }, [attestations, jobs]);

  const height = TOP + diagram.arrows.length * ROW + 8;

  return (
    <section ref={setNode} className="overflow-hidden rounded-lg border border-line bg-paper">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-5 py-4">
        <div>
          <div className="label">Anatomy of a recovery</div>
          <h2 className="mt-1 text-lg font-semibold tracking-tight text-ink">{diagram.header}</h2>
          {diagram.durationNote && <p className="mt-1 text-xs text-ink-3">{diagram.durationNote}</p>}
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
            <Link
              href={checkHref(
                diagram.attestationId,
                agentEnsName(
                  agents.state === "ready" ? agents.data : undefined,
                  attestations.state === "ready" ? attestations.data.find((a) => a.attestationId === diagram.attestationId)?.agentId : undefined,
                ),
              )} className="text-accent hover:underline">
              Check its proof in your browser
            </Link>
          )}
        </div>
      </div>

      <div className="hidden px-3 py-4 md:block">
        <svg viewBox={`0 0 ${WIDTH} ${height}`} className="h-auto w-full" role="img" aria-label={diagram.header}>
          {LANES.map((lane, i) => (
            <g key={lane.id}>
              <text x={LANE_X[i]} y={16} textAnchor="middle" fill="#e9eef5" fontSize="13" fontFamily="ui-sans-serif, system-ui, sans-serif">
                {lane.label}
              </text>
              <text x={LANE_X[i]} y={32} textAnchor="middle" fill="#8090a6" fontSize="9" fontFamily="ui-monospace, monospace" letterSpacing="0.08em">
                {lane.where.toUpperCase()}
              </text>
              <line x1={LANE_X[i]} y1={42} x2={LANE_X[i]} y2={height - 6} stroke="#1b2330" strokeWidth="1" />
            </g>
          ))}
          {diagram.arrows.map((arrow, i) => (
            <ArrowRow key={`${arrow.id}-${replay}`} arrow={arrow} index={i} drawn={drawn} reduce={reduce} />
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

function ArrowRow({
  arrow,
  index,
  drawn,
  reduce,
}: {
  arrow: DiagramArrow;
  index: number;
  drawn: boolean;
  reduce: boolean;
}) {
  const y = TOP + index * ROW + 30;
  const from = laneIndex(arrow.from);
  const to = laneIndex(arrow.to);
  const x1 = LANE_X[from];
  const x2 = LANE_X[to];
  const self = from === to;
  const goingRight = x2 >= x1;
  // Line ends before the lane. The head sits just left of it. The tick or
  // cross sits just past the lane, so the three never pile on one pixel.
  const tip = goingRight ? x2 - 16 : x2 + 16;
  const colour = arrow.mark === "revert" ? "#ff6b6b" : "#5b9bff";
  const delay = reduce ? 0 : index * 0.45;

  // A self arrow is a small loop on its own lane.
  const loopW = 26;
  const path = self
    ? `M ${x1} ${y - 1} C ${x1 + loopW} ${y - 18}, ${x1 + loopW} ${y + 14}, ${x1 + 1.5} ${y + 5}`
    : `M ${x1} ${y} L ${tip - (goingRight ? 6 : -6)} ${y}`;
  const markX = self ? x1 : goingRight ? x2 + 6 : x2 - 6;
  const markY = self ? y + 5 : y;
  const mid = (x1 + x2) / 2;
  const labelX = self ? x1 + loopW + 10 : mid;
  const labelAnchor = self ? "start" : "middle";
  const meta = [arrow.elapsed, arrow.hash].filter(Boolean).join("  ");
  const headPath = self
    ? ""
    : `M ${tip - (goingRight ? 7 : -7)} ${y - 3.5} L ${tip} ${y} L ${tip - (goingRight ? 7 : -7)} ${y + 3.5}`;

  return (
    <g>
      <path
        d={path}
        fill="none"
        stroke={colour}
        strokeWidth="1.25"
        pathLength={100}
        strokeDasharray="100"
        strokeDashoffset={drawn ? 0 : 100}
        style={reduce ? undefined : { transition: `stroke-dashoffset 0.45s ease ${delay}s` }}
      />
      {!self && (
        <path
          d={headPath}
          fill="none"
          stroke={colour}
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
          style={reduce ? { opacity: 1 } : { opacity: drawn ? 1 : 0, transition: `opacity 0.15s ease ${delay + 0.4}s` }}
        />
      )}
      <g style={reduce ? { opacity: 1 } : { opacity: drawn ? 1 : 0, transition: `opacity 0.2s ease ${delay + 0.4}s` }}>
        {arrow.mark === "revert" ? <Cross x={markX} y={markY} /> : <Tick x={markX} y={markY} />}
      </g>
      <text x={labelX} y={y - 14} textAnchor={labelAnchor} fill="#b6c2d2" fontSize="12" fontFamily="ui-sans-serif, system-ui, sans-serif">
        {arrow.label}
      </text>
      {meta && (
        <a href={arrow.href} target="_blank" rel="noopener noreferrer">
          <text x={labelX} y={y + (self ? 22 : 18)} textAnchor={labelAnchor} fill="#8090a6" fontSize="11" fontFamily="ui-monospace, monospace">
            {meta}
          </text>
        </a>
      )}
    </g>
  );
}

function Tick({ x, y }: { x: number; y: number }) {
  return (
    <path
      d={`M ${x - 5} ${y} l 3.2 3.2 l 6 -6.2`}
      fill="none"
      stroke="#3ddc97"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}

function Cross({ x, y }: { x: number; y: number }) {
  return (
    <g stroke="#ff6b6b" strokeWidth="1.6" strokeLinecap="round">
      <line x1={x - 4} y1={y - 4} x2={x + 4} y2={y + 4} />
      <line x1={x + 4} y1={y - 4} x2={x - 4} y2={y + 4} />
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
