"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { api, runExercise } from "@/lib/api";
import { usePoll } from "@/lib/usePoll";
import { erc8004IdOf } from "@/lib/ens";
import { EnsCompact } from "@/components/ens-panel";
import { HashValue, StatusBadge, TxLink } from "@/components/primitives";
import { Panel, StateBox } from "@/components/panel";
import { formatHbar, formatTime } from "@/lib/format";
import type { AgentIdentity, Job, RecoveryAttestation } from "@continuum/shared";

function AgentCard({ agent }: { agent: AgentIdentity }) {
  const posture = usePoll(() => api.security(agent.agentId), 3000);
  const attestations = usePoll(api.attestations, 5000);

  const revokedExecutors = useMemo(() => {
    if (attestations.state !== "ready") return [];
    const seen = new Set<string>();
    return attestations.data
      .filter((a) => a.agentId === agent.agentId)
      .flatMap((a) => [a.previousExecutionAccount])
      .filter((addr) => {
        const k = addr.toLowerCase();
        if (seen.has(k) || k === agent.executionAccount.toLowerCase()) return false;
        seen.add(k);
        return true;
      });
  }, [attestations, agent.agentId, agent.executionAccount]);

  const p = posture.state === "ready" ? posture.data : undefined;

  return (
    <div className="rounded-xl border border-line bg-paper p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-lg font-semibold text-ink">{agent.ensName}</h3>
        {p ? (
          <StatusBadge value={p.status} />
        ) : (
          <StatusBadge value="unknown" label={posture.state === "error" ? "no assessment yet" : "loading"} />
        )}
        <span className="mono text-xs text-ink-3">credential v{agent.credentialVersion}</span>
      </div>

      <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-3 text-sm md:grid-cols-2">
        <div>
          <dt className="text-ink-3">Treasury balance</dt>
          <dd className="tabular-nums text-lg font-medium text-ink">
            {p?.vault ? `${formatHbar(p.vault.balance)} HBAR` : "not available yet"}
          </dd>
        </div>
        <div>
          <dt className="text-ink-3">Vault contract</dt>
          <dd>
            <HashValue value={agent.treasuryAddress} />
          </dd>
        </div>
        <div>
          <dt className="text-ink-3">Active executor</dt>
          <dd>
            <HashValue value={agent.executionAccount} />
          </dd>
        </div>
        <div>
          <dt className="text-ink-3">Guardian</dt>
          <dd>{p?.vault ? <HashValue value={p.vault.guardian} /> : <span className="text-ink-3">not available yet</span>}</dd>
        </div>
        <div className="md:col-span-2">
          <dt className="text-ink-3">Revoked executors</dt>
          <dd className="mt-1 flex flex-wrap gap-2">
            {revokedExecutors.length === 0 ? (
              <span className="text-ink-3">none recorded</span>
            ) : (
              revokedExecutors.map((addr) => (
                <span key={addr} className="inline-flex items-center rounded-md bg-red-soft px-2 py-0.5">
                  <HashValue value={addr} />
                </span>
              ))
            )}
          </dd>
        </div>
      </dl>

      {p && (
        <div className="mt-4 border-t border-line pt-4">
          <div className="mb-2 flex items-center justify-between text-sm">
            <span className="font-medium text-ink-2">
              Latest posture: score {p.score}/100
            </span>
            <span className="text-ink-3">{formatTime(p.assessedAt)}</span>
          </div>
          <ul className="space-y-1.5">
            {p.findings.map((f) => (
              <li key={f.id} className="flex items-start gap-2 text-sm">
                <span className={`mt-0.5 h-2 w-2 shrink-0 rounded-full ${f.passed ? "bg-green" : "bg-amber"}`} />
                <span className="text-ink-2">
                  <span className="font-medium">{f.title}</span>
                  <span className="text-ink-3"> · {f.detail}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {posture.state === "error" && (
        <p className="mt-4 text-sm text-ink-3">Posture findings not available yet. Run an assessment from the API to populate this panel.</p>
      )}

      <div className="mt-4 border-t border-line pt-4">
        <div className="flex items-center justify-between text-sm">
          <span className="font-medium text-ink-2">Identity</span>
          <Link href={`/agents/${encodeURIComponent(agent.ensName)}`} className="text-accent hover:underline">
            full ENS records →
          </Link>
        </div>
        <EnsCompact
          ensName={agent.ensName}
          agentIds={erc8004IdOf(agent) ? [erc8004IdOf(agent)!] : []}
          expectedExecutor={agent.executionAccount}
        />
      </div>
    </div>
  );
}

function JobStepper({ job }: { job: Job }) {
  return (
    <div className="rounded-xl border border-line bg-paper p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-base font-semibold text-ink">{job.kind.replace(/_/g, " ")}</h3>
        <StatusBadge value={job.status} />
        <span className="mono text-xs text-ink-3">{job.jobId}</span>
        <span className="ml-auto text-xs text-ink-3">{formatTime(job.createdAt)}</span>
      </div>
      {job.error && <p className="mt-2 text-sm text-red">{job.error}</p>}
      {job.timeline.length === 0 ? (
        <p className="mt-4 text-sm text-ink-3">Waiting for the first step.</p>
      ) : (
        <ol className="mt-4 space-y-0">
          {job.timeline.map((ev, i) => {
            const prev = i > 0 ? job.timeline[i - 1] : undefined;
            const durMs = prev ? new Date(ev.at).getTime() - new Date(prev.at).getTime() : null;
            return (
            <li key={i} className="relative flex gap-3 pb-5">
              <div className="flex flex-col items-center">
                <span
                  className={`mt-1.5 h-3 w-3 rounded-full ${
                    ev.status === "success"
                      ? "bg-green"
                      : ev.status === "error"
                        ? "bg-red"
                        : ev.status === "warning"
                          ? "bg-amber"
                          : ev.status === "running"
                            ? "animate-pulse bg-blue"
                            : "bg-line"
                  }`}
                />
                {i < job.timeline.length - 1 && <span className="mt-1 w-px flex-1 bg-line" />}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="text-base font-semibold text-ink">{ev.title}</span>
                  <StatusBadge value={ev.status} />
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-3">
                  <span>{formatTime(ev.at)}</span>
                  {durMs !== null && durMs >= 0 && <span>+{(durMs / 1000).toFixed(1)} s</span>}
                  <span className="mono text-xs">{ev.step}</span>
                  {ev.txRef && (
                    <span className="rounded-md bg-accent-soft px-2 py-0.5">
                      <TxLink tx={ev.txRef} />
                    </span>
                  )}
                </div>
              </div>
            </li>
            );
          })}
        </ol>
      )}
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

export default function DashboardPage() {
  const agents = usePoll(api.agents, 3000);
  const jobs = usePoll(api.jobs, 2500);
  const [exerciseJobId, setExerciseJobId] = useState<string | null>(null);
  const [exerciseError, setExerciseError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const latestJob = useMemo<Job | undefined>(() => {
    if (jobs.state !== "ready") return undefined;
    if (exerciseJobId) return jobs.data.find((j) => j.jobId === exerciseJobId);
    return jobs.data[0];
  }, [jobs, exerciseJobId]);

  async function startExercise() {
    setStarting(true);
    setExerciseError(null);
    try {
      const firstAgent = agents.state === "ready" ? agents.data[0]?.agentId : undefined;
      const r = await runExercise(firstAgent);
      setExerciseJobId(r.jobId);
    } catch (e) {
      setExerciseError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-ink">Dashboard</h1>
        <button
          type="button"
          onClick={() => void startExercise()}
          disabled={starting}
          className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-paper hover:opacity-90 disabled:opacity-50"
        >
          {starting ? "Starting…" : "Run live recovery exercise"}
        </button>
      </div>
      {exerciseError && (
        <div className="rounded-lg border border-line bg-wash p-4 text-sm">
          <p className="font-medium text-ink-2">Exercise could not start</p>
          <p className="mt-1 text-ink-3">
            The demo endpoint may not be available yet on the API, or it declined the request.
          </p>
          <p className="mono mt-2 text-xs text-ink-3">{exerciseError}</p>
        </div>
      )}

      <Panel title="Protected agents" subtitle="registered agents and their live treasury state">
        <StateBox
          result={agents}
          isEmpty={agents.state === "ready" && agents.data.length === 0}
          emptyLabel="No agents registered yet. The API seeds Atlas during integration."
        >
          <div className="space-y-4">
            {agents.state === "ready" &&
              agents.data.map((a) => <AgentCard key={a.agentId} agent={a} />)}
          </div>
        </StateBox>
      </Panel>

      <Panel title="Recovery timeline" subtitle={exerciseJobId ? "following the exercise you started" : "latest job from the API"}>
        <StateBox
          result={jobs}
          isEmpty={jobs.state === "ready" && jobs.data.length === 0}
          emptyLabel="No jobs yet. Start a recovery exercise to see the live timeline."
        >
          {latestJob ? <JobStepper job={latestJob} /> : <p className="text-sm text-ink-3">Loading job…</p>}
        </StateBox>
      </Panel>
    </div>
  );
}
