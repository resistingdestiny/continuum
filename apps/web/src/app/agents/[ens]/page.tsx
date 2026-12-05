"use client";

import { use, useMemo } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { usePoll } from "@/lib/usePoll";
import { EnsLivePanel } from "@/components/ens-panel";
import { erc8004IdOf, ENS_KEYS } from "@/lib/ens";
import { Panel, StateBox } from "@/components/panel";
import { HashValue } from "@/components/primitives";
import type { AgentIdentity } from "@continuum/shared";

const ATLAS_TEXT_KEYS = [
  ENS_KEYS.treasury,
  ENS_KEYS.executionAccount,
  ENS_KEYS.credentialVersion,
  ENS_KEYS.guardian,
  ENS_KEYS.securityStatus,
  ENS_KEYS.attestation,
  ENS_KEYS.agentContext,
  ENS_KEYS.agentEndpointWeb,
] as const;

export default function AgentPage({ params }: { params: Promise<{ ens: string }> }) {
  const ens = decodeURIComponent(use(params).ens);
  const agents = usePoll(api.agents, 5000);

  const agent = useMemo(() => {
    if (agents.state !== "ready") return undefined;
    return agents.data.find((a: AgentIdentity) => a.ensName === ens);
  }, [agents, ens]);

  const erc8004Id = erc8004IdOf(agent);
  const agentIds = erc8004Id ? [erc8004Id] : [];

  return (
    <div className="space-y-6">
      <div>
        <Link href="/dashboard" className="text-sm text-accent hover:underline">
          ← dashboard
        </Link>
        <h1 className="mono mt-2 text-2xl font-semibold text-ink">{ens}</h1>
        <p className="mt-1 text-sm text-ink-3">
          Everything below is read live from Sepolia ENS in your browser. Nothing comes from a fixture.
        </p>
      </div>

      <Panel title="Identity (live ENS)" subtitle="ENSv2 Universal Resolver on Sepolia, via the public RPC">
        <StateBox result={agents} isEmpty={false}>
          <EnsLivePanel
            ensName={ens}
            textKeys={ATLAS_TEXT_KEYS}
            agentIds={agentIds}
            expectedExecutor={agent?.executionAccount}
            showOwnership
          />
        </StateBox>
      </Panel>

      {agent && (
        <Panel title="Registered with Continuum" subtitle="what the API knows about this agent">
          <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm md:grid-cols-2">
            <div>
              <dt className="text-ink-3">Agent id</dt>
              <dd className="mono text-ink-2">{agent.agentId}</dd>
            </div>
            <div>
              <dt className="text-ink-3">Credential version</dt>
              <dd className="tabular-nums text-ink-2">v{agent.credentialVersion}</dd>
            </div>
            <div>
              <dt className="text-ink-3">Vault executor (from API)</dt>
              <dd><HashValue value={agent.executionAccount} /></dd>
            </div>
            <div>
              <dt className="text-ink-3">Treasury</dt>
              <dd><HashValue value={agent.treasuryAddress} /></dd>
            </div>
            <div className="md:col-span-2">
              <dt className="text-ink-3">ERC-8004 agent id</dt>
              <dd>
                {erc8004Id ? (
                  <span className="mono text-ink-2">{erc8004Id}</span>
                ) : (
                  <span className="text-ink-3">not exposed by the API yet</span>
                )}
              </dd>
            </div>
          </dl>
        </Panel>
      )}
      {agents.state === "ready" && !agent && (
        <div className="rounded-lg border border-line bg-wash p-4 text-sm text-ink-3">
          This name is not a registered protected agent in the API. The live ENS resolution above is
          still shown, but the vault consistency check is skipped.
        </div>
      )}
    </div>
  );
}
