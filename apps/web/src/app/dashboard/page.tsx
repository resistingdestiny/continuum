"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ApiError, api, runExercise } from "@/lib/api";
import { usePoll } from "@/lib/usePoll";
import { erc8004IdOf, ENS_KEYS } from "@/lib/ens";
import { EnsCompact } from "@/components/ens-panel";
import { HashValue, StatusBadge, TxLink } from "@/components/primitives";
import { Panel, StateBox } from "@/components/panel";
import { formatClock, formatHbar, formatTime } from "@/lib/format";
import { collapseTimeline, posturesFromJob } from "@/lib/timeline";
import type { AgentIdentity, Job, SecurityPosture } from "@continuum/shared";

function FindingList({ findings }: { findings: SecurityPosture["findings"] }) {
  return (
    <ul className="space-y-1.5">
      {findings.map((f, i) => (
        <li key={`${f.id}-${i}`} className="flex items-start gap-2 text-sm">
          <span
            className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[10px] font-bold ${
              f.passed ? "bg-green-soft text-green" : "bg-amber-soft text-amber"
            }`}
            aria-label={f.passed ? "passed" : "needs attention"}
          >
            {f.passed ? "✓" : "!"}
          </span>
          <span className="min-w-0 text-ink-2 [overflow-wrap:anywhere]">
            <span className="font-medium">{f.title}</span>
            <span className="text-ink-3"> · {f.detail}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function AgentCard({ agent }: { agent: AgentIdentity }) {
  const posture = usePoll(() => api.security(agent.agentId), 3000);
  const attestations = usePoll(api.attestations, 5000);
  const jobs = usePoll(api.jobs, 5000);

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

  // The security endpoint returns the newest posture doc. If that doc was taken
  // by the latest exercise's opening assess step, say so. A later assess.after
  // step (or a newer posture doc) becomes current, and the earlier one collapses.
  const postureMeta = useMemo(() => {
    type Before = { score?: number; assessedAt: string; findings?: SecurityPosture["findings"]; note?: string };
    const empty = {
      label: "Current posture",
      current: p,
      before: undefined as Before | undefined,
    };
    if (!p || jobs.state !== "ready") return empty;
    const exercise = jobs.data.find((j) => j.agentId === agent.agentId && j.kind === "recovery_exercise");
    if (!exercise) return empty;

    const snapshots = posturesFromJob(exercise, [p]);
    const start = exercise.timeline.find((t) => t.step === "assess.start");
    const startDone = exercise.timeline.find((t) => t.step === "assess.done");
    const after = [...exercise.timeline].reverse().find((t) => t.step === "assess.after");
    const afterOk = !!after && after.status !== "warning" && after.status !== "error";
    const pTime = new Date(p.assessedAt).getTime();
    const startTime = start ? new Date(start.at).getTime() : 0;
    const afterTime = after ? new Date(after.at).getTime() : 0;
    const fromAfter = afterOk && Math.abs(pTime - afterTime) < 60_000;
    const fromStart = !!start && !fromAfter && (!afterOk || pTime < afterTime - 5_000);

    const earlier = snapshots.length >= 2 ? snapshots[0] : undefined;
    const startScore = startDone?.title.match(/score (\d+)\/100/)?.[1];
    const before: Before | undefined = earlier
      ? { score: earlier.score, assessedAt: earlier.assessedAt, findings: earlier.findings }
      : afterOk && start
        ? {
            score: startScore ? Number(startScore) : undefined,
            assessedAt: startDone?.at ?? start.at,
            note: "Taken at the start of the exercise. The API keeps the newest posture doc, so the full findings are the current ones.",
          }
        : undefined;

    if (fromAfter) {
      return { label: "Current posture (after the latest exercise)", current: snapshots[snapshots.length - 1] ?? p, before };
    }
    if (fromStart) {
      return { label: "Posture at the start of the latest exercise", current: p, before: undefined };
    }
    return empty;
  }, [p, jobs, agent.agentId]);

  return (
    <div className="rounded-lg border border-line bg-bg/40 p-5">
      <div className="flex flex-wrap items-center gap-3">
        <span
          className="flex h-10 w-10 items-center justify-center rounded-lg border border-line-2 bg-gradient-to-br from-green-soft to-accent-soft text-base font-semibold text-ink"
          aria-hidden
        >
          {agent.ensName.slice(0, 1).toUpperCase()}
        </span>
        <div className="min-w-0">
          <div className="label">Protected agent</div>
          <h3 className="mono text-lg font-semibold text-ink">{agent.ensName}</h3>
        </div>
        {p ? (
          <StatusBadge value={p.status} />
        ) : (
          <StatusBadge value="unknown" label={posture.state === "error" ? "no assessment yet" : "loading"} />
        )}
        <span className="mono rounded border border-line px-1.5 py-0.5 text-xs text-ink-3">
          credential v{p?.vault?.credentialVersion ?? agent.credentialVersion}
        </span>
      </div>

      <dl className="mt-5 grid grid-cols-1 overflow-hidden rounded-lg border border-line text-sm md:grid-cols-2 [&>div]:border-line [&>div]:p-4 md:[&>div:nth-child(odd)]:border-r md:[&>div:last-child]:border-r-0 [&>div:not(:last-child)]:border-b">
        <div>
          <dt className="label">Treasury balance</dt>
          <dd className="mt-1 text-2xl font-semibold tracking-tight tabular-nums text-ink">
            {p?.vault ? `${formatHbar(p.vault.balance)} HBAR` : "not available yet"}
          </dd>
          {p?.vaultReadAt && (
            <dd className="mt-0.5 text-xs text-ink-3">{p.vaultStale ? `last read at ${formatClock(p.vaultReadAt)}; the latest live read failed` : `read live at ${formatClock(p.vaultReadAt)}`}</dd>
          )}
        </div>
        <div>
          <dt className="label">Vault contract</dt>
          <dd className="mt-1.5">
            <HashValue value={p?.vault?.address ?? agent.treasuryAddress} />
          </dd>
        </div>
        <div>
          <dt className="label">Active executor</dt>
          <dd className="mt-1.5">
            {p?.vault ? <HashValue value={p.vault.executor} /> : <span className="text-ink-3">not available yet</span>}
          </dd>
          {p?.vaultReadAt && (
            <dd className="mt-0.5 text-xs text-ink-3">{p.vaultStale ? `last read at ${formatClock(p.vaultReadAt)}; the latest live read failed` : `read live at ${formatClock(p.vaultReadAt)}`}</dd>
          )}
        </div>
        <div>
          <dt className="label">Guardian</dt>
          <dd className="mt-1.5">{p?.vault ? <HashValue value={p.vault.guardian} /> : <span className="text-ink-3">not available yet</span>}</dd>
        </div>
        <div className="md:col-span-2">
          <dt className="label">Revoked executors</dt>
          <dd className="mt-2 flex flex-wrap gap-2">
            {revokedExecutors.length === 0 ? (
              <span className="text-ink-3">none recorded</span>
            ) : (
              revokedExecutors.map((addr) => (
                <span key={addr} className="inline-flex items-center gap-1.5 rounded-md bg-red-soft px-1.5 py-0.5 ring-1 ring-inset ring-red/25">
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-red">revoked</span>
                  <HashValue value={addr} />
                </span>
              ))
            )}
          </dd>
        </div>
      </dl>

      {postureMeta.current && (
        <div className="mt-4 border-t border-line pt-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="font-medium text-ink-2">
              {postureMeta.label}: score <span className="tabular-nums text-ink">{postureMeta.current.score}/100</span>
            </span>
            <span className="tabular-nums text-ink-3">{formatTime(postureMeta.current.assessedAt)}</span>
          </div>
          <div className="mb-4 h-1.5 overflow-hidden rounded-full bg-wash" aria-hidden>
            <div
              className={`h-full rounded-full ${postureMeta.current.score >= 90 ? "bg-green" : postureMeta.current.score >= 60 ? "bg-amber" : "bg-red"}`}
              style={{ width: `${Math.max(0, Math.min(100, postureMeta.current.score))}%` }}
            />
          </div>
          <FindingList findings={postureMeta.current.findings} />
          {postureMeta.before && (
            <details className="mt-3 rounded-md border border-line bg-wash/60 p-3 text-sm">
              <summary className="cursor-pointer text-ink-3">
                Before
                {postureMeta.before.score !== undefined ? `: score ${postureMeta.before.score}/100` : ""}
                {" · "}
                {formatTime(postureMeta.before.assessedAt)}
              </summary>
              <div className="mt-2">
                {postureMeta.before.findings ? (
                  <FindingList findings={postureMeta.before.findings} />
                ) : (
                  <p className="text-ink-3">{postureMeta.before.note}</p>
                )}
              </div>
            </details>
          )}
        </div>
      )}
      {posture.state === "error" && (
        <p className="mt-4 text-sm text-ink-3">Posture findings not available yet. Run an assessment from the API to populate this panel.</p>
      )}

      <div className="mt-4 border-t border-line pt-4">
        <div className="flex items-center justify-between text-sm">
          <span className="label">Identity</span>
          <Link href={`/agents/${encodeURIComponent(agent.ensName)}`} className="text-accent hover:underline">
            full ENS records →
          </Link>
        </div>
        <EnsCompact
          ensName={agent.ensName}
          agentIds={erc8004IdOf(agent) ? [erc8004IdOf(agent)!] : []}
          expectedExecutor={p?.vault?.executor ?? agent.executionAccount}
          keys={[ENS_KEYS.executionAccount, ENS_KEYS.credentialVersion, ENS_KEYS.securityStatus]}
        />
      </div>
    </div>
  );
}

function CheckList({ checks }: { checks: { name: string; passed: boolean; detail: string }[] }) {
  if (checks.length === 0) return null;
  const failed = checks.filter((c) => !c.passed);
  const passed = checks.filter((c) => c.passed);
  return (
    <div className="mt-2 space-y-1.5">
      {failed.map((c) => (
        <div key={c.name} className="rounded-md border border-red/40 bg-red-soft p-2.5 text-sm">
          <div className="font-semibold text-red">{c.name} failed</div>
          {c.detail && <div className="mt-0.5 text-ink-2">{c.detail}</div>}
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

function JobStepper({ job }: { job: Job }) {
  const steps = collapseTimeline(job.timeline, job.status);
  return (
    <div className="rounded-lg border border-line bg-bg/40 p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-base font-semibold text-ink">{job.kind.replace(/_/g, " ")}</h3>
        <StatusBadge value={job.status} />
        <span className="mono text-xs text-ink-3">{job.jobId}</span>
        <span className="ml-auto text-xs text-ink-3">{formatTime(job.createdAt)}</span>
      </div>
      {job.error && <p className="mt-2 text-sm text-red">{job.error}</p>}
      {steps.length === 0 ? (
        <p className="mt-4 text-sm text-ink-3">Waiting for the first step.</p>
      ) : (
        <ol className="mt-4 space-y-0">
          {steps.map((s, i) => {
            const ev = s.latest;
            const prev = i > 0 ? steps[i - 1] : undefined;
            const durMs = prev ? new Date(s.firstAt).getTime() - new Date(prev.firstAt).getTime() : null;
            const spinning = ev.status === "running";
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
                  {i < steps.length - 1 && <span className="mt-1 w-px flex-1 bg-line" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-base font-semibold text-ink">{ev.title}</span>
                    {spinning ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue">
                        <span className="h-3 w-3 animate-spin rounded-full border-2 border-blue border-t-transparent" />
                        running
                      </span>
                    ) : (
                      <StatusBadge value={ev.status} />
                    )}
                  </div>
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

function formatWait(seconds: number): string {
  if (seconds < 90) return `${seconds}s`;
  const min = Math.ceil(seconds / 60);
  return min === 1 ? "1 min" : `${min} min`;
}

export default function DashboardPage() {
  const agents = usePoll(api.agents, 3000);
  const jobs = usePoll(api.jobs, 2500);
  const [exerciseJobId, setExerciseJobId] = useState<string | null>(null);
  const [exerciseError, setExerciseError] = useState<string | null>(null);
  const [retryAfter, setRetryAfter] = useState<number | null>(null);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [starting, setStarting] = useState(false);

  const latestExercise = useMemo<Job | undefined>(() => {
    if (jobs.state !== "ready") return undefined;
    if (exerciseJobId) return jobs.data.find((j) => j.jobId === exerciseJobId);
    return jobs.data.find((j) => j.kind === "recovery_exercise");
  }, [jobs, exerciseJobId]);

  const paidAssessments = useMemo<Job[]>(() => {
    if (jobs.state !== "ready") return [];
    return jobs.data.filter((j) => j.kind === "security_assessment" && j.agentId.startsWith("account:"));
  }, [jobs]);

  const cooldownLeft = cooldownUntil ? Math.max(0, Math.ceil((cooldownUntil - now) / 1000)) : 0;

  useEffect(() => {
    if (!cooldownUntil) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [cooldownUntil]);

  async function startExercise() {
    setStarting(true);
    setExerciseError(null);
    setRetryAfter(null);
    try {
      const firstAgent = agents.state === "ready" ? agents.data[0]?.agentId : undefined;
      const r = await runExercise(firstAgent);
      setExerciseJobId(r.jobId);
      setCooldownUntil(null);
    } catch (e) {
      setExerciseError(e instanceof Error ? e.message : String(e));
      if (e instanceof ApiError && e.status === 429) {
        const wait = e.retryAfterSeconds ?? 0;
        setRetryAfter(wait || null);
        if (wait > 0) setCooldownUntil(Date.now() + wait * 1000);
        if (typeof e.remainingRuns === "number") setRemaining(e.remainingRuns);
      }
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold tracking-tight text-ink">Dashboard</h1>
        <div className="flex flex-col items-end gap-1">
          <button
            type="button"
            onClick={() => void startExercise()}
            disabled={starting || cooldownLeft > 0 || remaining === 0}
            className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-on-accent hover:opacity-90 disabled:opacity-50"
          >
            {starting
              ? "Starting…"
              : cooldownLeft > 0
                ? `Cooling down, ${formatWait(cooldownLeft)}`
                : "Run live recovery exercise"}
          </button>
          <p className="text-xs text-ink-3">
            {remaining === null
              ? "Public runs are limited each day. The next response shows how many remain."
              : remaining === 0
                ? "No public runs left today. Past runs and their evidence are below."
                : `${remaining} public run${remaining === 1 ? "" : "s"} left today`}
            {cooldownLeft > 0 && remaining !== 0 && ` · next run in ${formatWait(cooldownLeft)}`}
          </p>
        </div>
      </div>
      {exerciseError && (
        <div className="rounded-lg border border-line bg-wash p-4 text-sm">
          <p className="font-medium text-ink-2">
            {retryAfter ? `Cooling down. Try again in ${formatWait(cooldownLeft || retryAfter)}.` : "Exercise could not start"}
          </p>
          <p className="mt-1 text-ink-3">
            {retryAfter
              ? "Public exercise runs are rate limited because each run spends testnet HBAR. Past runs and their evidence are below."
              : "The demo endpoint may not be available yet on the API, or it declined the request."}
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

      <Panel
        title="Recovery timeline"
        subtitle={exerciseJobId ? "following the exercise you started" : "latest recovery exercise"}
      >
        <StateBox
          result={jobs}
          isEmpty={jobs.state === "ready" && !latestExercise}
          emptyLabel="No recovery exercise yet. Start one to see the live timeline."
        >
          {latestExercise ? <JobStepper job={latestExercise} /> : <p className="text-sm text-ink-3">Loading job…</p>}
        </StateBox>
      </Panel>

      <Panel
        title="Recent paid assessments"
        subtitle="other agents buying a posture assessment from Continuum"
      >
        <StateBox
          result={jobs}
          isEmpty={jobs.state === "ready" && paidAssessments.length === 0}
          emptyLabel="No outside assessments yet. Any Hedera agent can buy one through the 402 flow."
        >
          <PaidAssessments jobs={paidAssessments} />
        </StateBox>
      </Panel>
    </div>
  );
}

function accountLabel(job: Job): string {
  const target = (job as Job & { target?: { hederaAccountId?: string; evmAddress?: string; ensName?: string } }).target;
  if (target?.hederaAccountId) return target.hederaAccountId;
  if (target?.evmAddress) return target.evmAddress;
  const rest = job.agentId.startsWith("account:") ? job.agentId.slice("account:".length) : job.agentId;
  return rest || "unknown account";
}

function paymentTxUrl(paymentId: string | undefined): string | undefined {
  if (!paymentId) return undefined;
  if (paymentId.startsWith("http")) return paymentId;
  return `https://hashscan.io/testnet/transaction/${paymentId}`;
}

function PaidAssessments({ jobs }: { jobs: Job[] }) {
  if (jobs.length === 0) return null;
  return (
    <ul className="divide-y divide-line">
      {jobs.map((job) => {
        const posture = job.result?.posture;
        const account = accountLabel(job);
        const ens = (job as Job & { target?: { ensName?: string } }).target?.ensName;
        const payUrl = paymentTxUrl(job.paymentId);
        return (
          <li key={job.jobId} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="mono text-ink">{account}</span>
                {ens && <span className="text-ink-3">{ens}</span>}
                <StatusBadge value={job.status} />
              </div>
              <div className="mt-1 text-xs text-ink-3">{formatTime(job.createdAt)}</div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {posture ? (
                <span className="flex items-center gap-2">
                  <StatusBadge value={posture.status} />
                  <span className="tabular-nums text-ink-2">score {posture.score}/100</span>
                </span>
              ) : (
                <span className="text-ink-3">{job.status === "failed" ? "no score" : "score pending"}</span>
              )}
              {payUrl ? (
                <a href={payUrl} target="_blank" rel="noopener noreferrer" className="mono text-xs text-accent hover:underline">
                  payment ↗
                </a>
              ) : (
                <span className="text-xs text-ink-3">payment not recorded</span>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
