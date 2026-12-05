"use client";

import Link from "next/link";
import { useMemo } from "react";
import { api } from "@/lib/api";
import { usePoll } from "@/lib/usePoll";
import { erc8004IdOf, ensAppUrl, ENS_KEYS } from "@/lib/ens";
import { EnsLivePanel } from "@/components/ens-panel";
import { Panel } from "@/components/panel";
import { StatusBadge } from "@/components/primitives";
import { formatHbar } from "@/lib/format";

const CONTINUUM_TEXT_KEYS = [
  ENS_KEYS.description,
  ENS_KEYS.url,
  ENS_KEYS.agentContext,
  ENS_KEYS.agentEndpointWeb,
  ENS_KEYS.attestationSigner,
  ENS_KEYS.attestationTopic,
] as const;
const CONTINUUM_DATA_KEYS = [ENS_KEYS.paymentPreference] as const;

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-line bg-paper p-5">
      <div className="text-sm text-ink-3">{label}</div>
      <div className="mt-1 text-3xl font-semibold tabular-nums text-ink">{value}</div>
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
    <div className="space-y-12">
      <section className="max-w-3xl pt-6">
        <h1 className="text-4xl font-semibold leading-tight tracking-tight text-ink">
          The security layer for the autonomous agent economy
        </h1>
        <p className="mt-4 text-lg text-ink-3">
          Continuum is an autonomous security agent that other agents hire. It watches the
          treasury, and when an execution key is compromised it replaces it and proves the
          recovery with an on-chain attestation.
        </p>
        {manifest.state === "ready" && manifest.data.ensName !== "unset" && (
          <p className="mono mt-3 text-sm text-ink-2">
            Find us on ENS: <span className="font-semibold">{manifest.data.ensName}</span>
          </p>
        )}
        <div className="mt-6 flex gap-3">
          <Link
            href="/dashboard"
            className="rounded-lg bg-ink px-4 py-2 text-sm font-medium text-paper hover:bg-ink-2"
          >
            Open the live dashboard
          </Link>
          <Link
            href="/docs"
            className="rounded-lg border border-line px-4 py-2 text-sm font-medium text-ink hover:bg-wash"
          >
            Integration guide
          </Link>
        </div>
      </section>

      <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {steps.map((s, i) => (
          <div key={s.title} className="rounded-xl border border-line bg-paper p-5">
            <div className="mono text-xs text-accent">Step {i + 1}</div>
            <h3 className="mt-2 text-base font-semibold text-ink">{s.title}</h3>
            <p className="mt-1 text-sm text-ink-3">{s.body}</p>
          </div>
        ))}
      </section>

      <section>
        <h2 className="mb-4 text-base font-semibold text-ink">
          Live numbers
          {manifest.state === "ready" && (
            <span className="ml-2">
              <StatusBadge value="info" label={`API ${manifest.data.apiBase}`} />
            </span>
          )}
        </h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <Stat label="Agents protected" value={numbers.agentsProtected} hint="registered with Continuum" />
          <Stat label="Recoveries verified" value={numbers.recoveries} hint="passed attestations" />
          <Stat label="Revenue" value={numbers.revenue} hint="external plus demo" />
        </div>
        {(agents.state === "error" || attestations.state === "error" || ledger.state === "error") && (
          <p className="mt-3 text-sm text-ink-3">
            Some numbers are not available yet: the Continuum API is starting up or has not
            recorded activity. Nothing here is mocked.
          </p>
        )}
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
