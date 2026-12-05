"use client";

import Link from "next/link";
import { useMemo } from "react";
import { api } from "@/lib/api";
import { usePoll } from "@/lib/usePoll";
import { erc8004IdOf, ensAppUrl, ENS_KEYS } from "@/lib/ens";
import { EnsLivePanel } from "@/components/ens-panel";
import { Panel } from "@/components/panel";
import { CopyButton, StatusBadge } from "@/components/primitives";
import { SeparationMap } from "@/components/separation-map";
import { formatHbar } from "@/lib/format";
import { COMPARISON_FOOTNOTE, COMPARISON_ROWS } from "@/lib/comparison";
import { formatDuration } from "@/lib/judge-links";
import { HirePipeline } from "@/components/diagrams/hire-pipeline";
import { PermissionMatrix } from "@/components/diagrams/permission-matrix";
import { RecoveryAnatomy } from "@/components/diagrams/recovery-anatomy";

const CONTINUUM_TEXT_KEYS = [
  ENS_KEYS.description,
  ENS_KEYS.url,
  ENS_KEYS.agentContext,
  ENS_KEYS.agentEndpointWeb,
  ENS_KEYS.attestationSigner,
  ENS_KEYS.attestationTopic,
] as const;
const CONTINUUM_DATA_KEYS = [ENS_KEYS.paymentPreference] as const;

function BehindCell({ row }: { row: (typeof COMPARISON_ROWS)[number] }) {
  return (
    <>
      {row.label === "Time to recover" ? <RecoveryTime fallback={row.behind} /> : row.behind}
      {row.note && <sup className="ml-0.5 text-ink-3">{row.note}</sup>}
    </>
  );
}

function RecoveryTime({ fallback }: { fallback: string }) {
  const attestations = usePoll(api.attestations, 5000);
  const latest =
    attestations.state === "ready"
      ? attestations.data.find((a) => a.testResult === "passed") ?? attestations.data[0]
      : undefined;
  const live =
    latest && typeof latest.recoveryDurationMs === "number"
      ? `the key is replaced on chain in about a minute (live: ${formatDuration(latest.recoveryDurationMs)} on the latest attestation)`
      : fallback;
  return (
    <span>
      {live}
      {latest && (
        <>
          {" "}
          <Link href={`/attestations/${latest.attestationId}`} className="text-accent hover:underline">
            {latest.attestationId}
          </Link>
        </>
      )}
    </span>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="px-6 py-5">
      <div className="label">{label}</div>
      <div className="mt-2 text-3xl font-semibold tracking-tight tabular-nums text-ink">{value}</div>
      {hint && <div className="mt-1 text-xs text-ink-3">{hint}</div>}
    </div>
  );
}

const steps = [
  {
    title: "Identity stays put",
    body: "The agent's ENS name keeps resolving on Sepolia through every rotation. Whoever pays it can find it again.",
  },
  {
    title: "Treasury is separated",
    body: "Capital sits in a vault contract on Hedera. A guardian key can freeze the vault or replace its execution key. It cannot move funds itself, and any key it installs is still bound by the vault's allowlists and limits.",
  },
  {
    title: "Execution is replaceable",
    body: "The hot key does the daily work. If it leaks, Continuum swaps in a fresh key and proves the recovery on chain.",
  },
];

export default function LandingPage() {
  const manifest = usePoll(api.services, 5000);
  const agents = usePoll(api.agents, 5000);
  const attestations = usePoll(api.attestations, 5000);
  const ledger = usePoll(api.ledger, 5000);

  const numbers = useMemo(() => {
    const agentsProtected =
      agents.state === "ready" ? String(agents.data.length) : "n/a";
    const recoveries =
      attestations.state === "ready"
        ? String(attestations.data.filter((a) => a.testResult === "passed").length)
        : "n/a";
    const revenue =
      ledger.state === "ready"
        ? `${formatHbar(
            (BigInt(ledger.data.revenue.external) + BigInt(ledger.data.revenue.demo)).toString(),
          )} HBAR`
        : "n/a";
    return { agentsProtected, recoveries, revenue };
  }, [agents, attestations, ledger]);

  return (
    <div className="space-y-10">
      <section className="relative overflow-hidden rounded-xl border border-line bg-paper">
        <div
          className="grid-bg pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_at_70%_40%,black,transparent_75%)]"
          aria-hidden
        />
        <div className="relative grid items-center gap-8 p-8 md:p-10 lg:grid-cols-[1fr_1.15fr]">
          <div>
            <div className="label flex items-center gap-2">
              <span className="live-dot" />
              Agent security on Hedera and ENS
            </div>
            <h1 className="mt-4 text-4xl font-semibold leading-[1.08] tracking-tight text-ink md:text-5xl">
              The security layer for the autonomous agent economy
            </h1>
            <p className="mt-5 max-w-xl text-base leading-relaxed text-ink-2">
              Continuum is an autonomous security agent that other agents hire. It watches the
              treasury, and when an execution key is compromised it replaces it and proves the
              recovery with an on-chain attestation.
            </p>
            {manifest.state === "ready" && manifest.data.ensName !== "unset" && (
              <p className="mt-4 flex flex-wrap items-center gap-2 text-sm text-ink-3">
                Find us on ENS:
                <span className="mono rounded border border-line bg-wash px-2 py-0.5 text-ink">
                  {manifest.data.ensName}
                </span>
                <CopyButton text={manifest.data.ensName} />
              </p>
            )}
            <div className="mt-7 flex flex-wrap gap-3">
              <Link
                href="/dashboard"
                className="rounded-md bg-ink px-4 py-2 text-sm font-semibold text-bg hover:bg-white"
              >
                Open the live dashboard
              </Link>
              <Link
                href="/docs"
                className="rounded-md border border-line-2 px-4 py-2 text-sm font-medium text-ink hover:bg-wash"
              >
                Integration guide
              </Link>
            </div>
          </div>
          <div className="hidden sm:block">
            <SeparationMap />
          </div>
        </div>

        <div className="relative border-t border-line">
          <div className="flex flex-wrap items-center justify-between gap-2 px-6 pt-4">
            <h2 className="label">Live numbers</h2>
            {manifest.state === "ready" && <StatusBadge value="info" label={`API ${manifest.data.apiBase}`} />}
          </div>
          <div className="grid grid-cols-1 divide-y divide-line md:grid-cols-3 md:divide-x md:divide-y-0">
            <Stat label="Agents protected" value={numbers.agentsProtected} hint="registered with Continuum" />
            <Stat label="Recoveries verified" value={numbers.recoveries} hint="passed attestations" />
            <Stat label="Revenue" value={numbers.revenue} hint="external plus demo" />
          </div>
          {(agents.state === "error" || attestations.state === "error" || ledger.state === "error") && (
            <p className="px-6 pb-4 text-sm text-ink-3">
              Some numbers are not available yet: the Continuum API is starting up or has not
              recorded activity. Nothing here is mocked.
            </p>
          )}
        </div>
      </section>

      <HirePipeline />
      <RecoveryAnatomy />

      <section>
        <div className="mb-3">
          <h2 className="text-xl font-semibold tracking-tight text-ink">One hot key vs. behind Continuum</h2>
          <p className="mt-1 text-sm text-ink-3">
            What a leaked execution key can do on its own, and what the vault still refuses.
          </p>
        </div>
        <div className="space-y-3 sm:hidden">
          {COMPARISON_ROWS.map((row) => (
            <div key={row.label} className="rounded-lg border border-line bg-paper p-4">
              <h3 className="text-sm font-semibold text-ink">{row.label}</h3>
              <div className="mt-3">
                <div className="label">One hot key</div>
                <p className="mt-1 text-sm text-ink-2">{row.hotKey}</p>
              </div>
              <div className="mt-3">
                <div className="label">Behind Continuum</div>
                <p className="mt-1 text-sm text-ink-2">
                  <BehindCell row={row} />
                </p>
              </div>
            </div>
          ))}
          <p className="px-1 text-xs text-ink-3">
            <sup>1</sup> {COMPARISON_FOOTNOTE}
          </p>
        </div>
        <div className="hidden overflow-hidden rounded-lg border border-line sm:block">
          <div className="grid grid-cols-1 sm:grid-cols-[11rem_1fr_1fr]">
            <div className="border-b border-line bg-wash/40 px-4 py-3" />
            <div className="border-b border-line bg-wash/40 px-4 py-3 text-sm font-semibold text-ink-3">One hot key</div>
            <div className="border-b border-line bg-accent-soft px-4 py-3 text-sm font-semibold text-ink">Behind Continuum</div>
            {COMPARISON_ROWS.map((row) => (
              <div key={row.label} className="contents">
                <div className="border-b border-line bg-paper px-4 py-3 text-sm font-medium text-ink sm:border-r">{row.label}</div>
                <div className="border-b border-line bg-paper px-4 py-3 text-sm text-ink-2 sm:border-r">{row.hotKey}</div>
                <div className="border-b border-line bg-paper px-4 py-3 text-sm text-ink-2">
                  <BehindCell row={row} />
                </div>
              </div>
            ))}
          </div>
          <p className="border-t border-line px-4 py-3 text-xs text-ink-3">
            <sup>1</sup> {COMPARISON_FOOTNOTE}
          </p>
        </div>
      </section>

      <PermissionMatrix />

      <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {steps.map((s, i) => (
          <div key={s.title} className="rounded-lg border border-line bg-paper p-5 transition-colors hover:border-line-2">
            <div className="flex items-center justify-between">
              <span className="mono text-xs text-accent">{String(i + 1).padStart(2, "0")}</span>
              <span className="label">Step {i + 1}</span>
            </div>
            <h3 className="mt-3 text-base font-semibold text-ink">{s.title}</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-3">{s.body}</p>
          </div>
        ))}
      </section>

      {manifest.state === "ready" && manifest.data.ensName !== "unset" && (
        <Panel
          title={`Continuum on ENS: ${manifest.data.ensName}`}
          subtitle="resolved live from Sepolia in your browser, the same way any customer discovers us"
          action={
            <a
              href={ensAppUrl(manifest.data.ensName)}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm text-accent hover:underline"
            >
              app.ens.domains ↗
            </a>
          }
        >
          <EnsLivePanel
            ensName={manifest.data.ensName}
            textKeys={CONTINUUM_TEXT_KEYS}
            dataKeys={CONTINUUM_DATA_KEYS}
            agentIds={erc8004IdOf(manifest.data) ? [erc8004IdOf(manifest.data)!] : []}
          />
          {erc8004IdOf(manifest.data) && (
            <p className="mt-2 text-sm text-ink-3">
              ERC-8004 agent id: <span className="mono">{erc8004IdOf(manifest.data)}</span>
            </p>
          )}
        </Panel>
      )}
    </div>
  );
}
