"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api, type SecurityView } from "@/lib/api";
import { usePoll } from "@/lib/usePoll";
import { Panel } from "@/components/panel";
import { HashValue } from "@/components/primitives";
import { formatBaseUnits, formatHbar } from "@/lib/format";
import { agentEnsName, checkHref, latestPassingRun } from "@/lib/judge-links";
import { OldKeyTryPanel } from "@/components/old-key-try";
import { PermissionMatrix } from "@/components/diagrams/permission-matrix";

/**
 * Published proof links, copied from docs/EVIDENCE.md, README.md and SPONSORS.md.
 * The live vault address is never in this list: it is read from the API.
 */
const PROOF = {
  businessAccount: "https://hashscan.io/testnet/account/0.0.11743330",
  hcsTopic: "https://hashscan.io/testnet/topic/0.0.11743343",
  erc8004Registry: "https://hashscan.io/testnet/contract/0.0.7919997",
  continuumEns: "https://app.ens.domains/continuum-security.eth?chain=sepolia",
  atlasEns: "https://app.ens.domains/atlas.continuum-security.eth?chain=sepolia",
  continuumEnsScan: "https://sepolia.etherscan.io/enslookup-search?search=continuum-security.eth",
  atlasEnsScan: "https://sepolia.etherscan.io/enslookup-search?search=atlas.continuum-security.eth",
  parentRolesTx: "https://sepolia.etherscan.io/tx/0x4ad65fd14ac9e4903afc9039a9e1a18bb34548ff877b056c62eead1d5b50ed1d",
  subregistryTx: "https://sepolia.etherscan.io/tx/0x76fffc82a423e957b4d1908faf8337718e46765717151bb07626110d11a0bdad",
  exampleSwap: "https://hashscan.io/testnet/transaction/0x9e1674f634184b656e8685fc00862bd2fc556f742e56aff8fae166ac94c04f82",
  defiReadme: "https://github.com/resistingdestiny/continuum/blob/main/packages/defi/README.md",
} as const;

function Ext({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
      {children}
    </a>
  );
}

function Proofs({ links }: { links: { href: string; label: string }[] }) {
  return (
    <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs">
      {links.map((l) =>
        l.href.startsWith("/") ? (
          <Link key={l.href + l.label} href={l.href} className="text-accent hover:underline">
            {l.label}
          </Link>
        ) : (
          <Ext key={l.href + l.label} href={l.href}>
            {l.label}
          </Ext>
        ),
      )}
    </span>
  );
}

export default function JudgesPage() {
  const jobs = usePoll(api.jobs, 5000);
  const attestations = usePoll(api.attestations, 5000);
  const agents = usePoll(api.agents, 5000);
  const ledger = usePoll(api.ledger, 5000);
  const services = usePoll(api.services, 10000);

  const atlasId = agents.state === "ready" ? agents.data[0]?.agentId : undefined;
  const [security, setSecurity] = useState<SecurityView | undefined>();
  useEffect(() => {
    if (!atlasId) return;
    let cancelled = false;
    api.security(atlasId).then((data) => {
      if (!cancelled) setSecurity(data);
    }).catch(() => {
      // keep the last good read; the agents list still has the treasury address
    });
    return () => {
      cancelled = true;
    };
  }, [atlasId]);

  const passing = useMemo(() => {
    if (jobs.state !== "ready" || attestations.state !== "ready") return undefined;
    return latestPassingRun(jobs.data, attestations.data);
  }, [jobs, attestations]);

  const vaultAddress = security?.vault?.address ?? (agents.state === "ready" ? agents.data[0]?.treasuryAddress : undefined);
  const latestAttestation = attestations.state === "ready" ? attestations.data[0] : undefined;

  const vaultLinks = vaultAddress
    ? [{ href: `https://hashscan.io/testnet/contract/${vaultAddress}`, label: "vault on HashScan" }]
    : [];
  const sourcifyLinks = vaultAddress
    ? [{ href: `https://sourcify.dev/#/lookup/${vaultAddress}`, label: "vault source on Sourcify" }]
    : [];

  return (
    <div className="space-y-8">
      <div>
        <div className="label text-accent">For judges</div>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-ink">Check Continuum in a few minutes</h1>
        <p className="mt-2 max-w-2xl text-sm text-ink-3">
          Testnets only. Atlas, the demo customer, is run by the team. Every link below is either live from
          the API or copied from the published evidence.
        </p>
      </div>

      <section>
        <h2 className="text-xl font-semibold tracking-tight text-ink">Check it in five minutes</h2>
        <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-lg border border-line bg-paper p-5">
            <div className="mono text-xs text-accent">01</div>
            <h3 className="mt-2 text-base font-semibold text-ink">Watch a recovery</h3>
            <p className="mt-1 text-sm text-ink-3">The dashboard follows a live exercise, or you can replay the latest passing run.</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Link href="/dashboard" className="rounded-md bg-ink px-3 py-1.5 text-sm font-semibold text-bg hover:bg-white">
                Watch a recovery
              </Link>
              {passing ? (
                <Link href={`/replay/${passing.jobId}`} className="rounded-md border border-line-2 px-3 py-1.5 text-sm text-ink hover:bg-wash">
                  or replay the latest passing run
                </Link>
              ) : (
                <span className="rounded-md border border-dashed border-line-2 px-3 py-1.5 text-sm text-ink-3">
                  no passing run loaded yet
                </span>
              )}
            </div>
          </div>

          <div className="rounded-lg border border-line bg-paper p-5">
            <div className="mono text-xs text-accent">02</div>
            <h3 className="mt-2 text-base font-semibold text-ink">Check the proof in your browser</h3>
            <p className="mt-1 text-sm text-ink-3">
              Re-check the latest passing attestation in your browser. This site supplies the document and a suggested ENS name. The signature, the anchor and the chain evidence are read from Hedera's mirror node and Sepolia.
            </p>
            <div className="mt-4">
              {passing ? (
                <Link href={checkHref(passing.attestationId, agentEnsName(agents.state === "ready" ? agents.data : undefined, attestations.state === "ready" ? attestations.data.find((a) => a.attestationId === passing.attestationId)?.agentId : undefined))} className="rounded-md bg-ink px-3 py-1.5 text-sm font-semibold text-bg hover:bg-white">
                  Check the proof in your browser
                </Link>
              ) : (
                <span className="text-sm text-ink-3">Waiting for a passing attestation from the API.</span>
              )}
            </div>
          </div>

          <section id="old-key" className="rounded-lg border border-line bg-paper p-5">
            <div className="mono text-xs text-accent">03</div>
            <h3 className="mt-2 text-base font-semibold text-ink">Try the old key yourself</h3>
            <p className="mt-1 text-sm text-ink-3">
              A key Continuum already replaced tries to move money out of the vault. Watch the vault refuse it on chain.
            </p>
            <OldKeyTryPanel />
          </section>

          <div className="rounded-lg border border-line bg-paper p-5">
            <div className="mono text-xs text-accent">04</div>
            <h3 className="mt-2 text-base font-semibold text-ink">Be a customer</h3>
            <p className="mt-1 text-sm text-ink-3">Pay Continuum from your own Hedera testnet account and watch the ledger.</p>
            <div className="mt-4">
              <Link href="/try" className="rounded-md bg-ink px-3 py-1.5 text-sm font-semibold text-bg hover:bg-white">
                Be a customer
              </Link>
            </div>
          </div>
        </div>
      </section>

      <PermissionMatrix />

      <section className="space-y-4">
        <h2 className="text-xl font-semibold tracking-tight text-ink">What to look at for each prize</h2>

        <Panel title="Hedera Most Profitable Agent" subtitle="Continuum earns and spends from its own Hedera account">
          <ul className="space-y-4 text-sm text-ink-2">
            <li>
              <p>Continuum's business account receives x402 revenue and pays for inputs and fees.</p>
              <Proofs links={[{ href: PROOF.businessAccount, label: "business account on HashScan" }, { href: "/api/ledger", label: "/api/ledger" }, { href: "/economics", label: "Economics" }]} />
              {ledger.state === "ready" && (
                <p className="mt-1 text-xs text-ink-3">
                  Live: external {formatBaseUnits(ledger.data.revenue.external, ledger.data.assetDecimals, ledger.data.asset)}, demo{" "}
                  {formatBaseUnits(ledger.data.revenue.demo, ledger.data.assetDecimals, ledger.data.asset)}, paid inputs{" "}
                  {formatBaseUnits(ledger.data.expenses.paidInputs, ledger.data.assetDecimals, ledger.data.asset)}, network fees{" "}
                  {formatBaseUnits(ledger.data.expenses.networkFees, ledger.data.assetDecimals, ledger.data.asset)}.
                </p>
              )}
            </li>
            <li>
              <p>Every ledger entry carries a Hedera transaction. Reconcile re-checks each one against the mirror node.</p>
              <Proofs links={[{ href: "/api/ledger", label: "/api/ledger" }, { href: "/api/ledger/reconcile", label: "/api/ledger/reconcile" }, { href: "/economics", label: "Economics" }]} />
            </li>
            <li>
              <p>
                External revenue is a payer whose funding history has no link to the team's accounts. Unverifiable
                payers, and our own test accounts, count as demo. Outside payments are still waiting.
              </p>
              <Proofs links={[{ href: "/economics", label: "Economics" }, { href: "/api/ledger", label: "/api/ledger" }]} />
            </li>
            <li>
              <p>Recovery attestations are published to an HCS topic. Continuum is agent 330 and Atlas is agent 331 on the Hedera ERC-8004 registry.</p>
              <Proofs
                links={[
                  { href: PROOF.hcsTopic, label: "HCS topic" },
                  { href: PROOF.erc8004Registry, label: "ERC-8004 registry" },
                  ...(latestAttestation
                    ? [{ href: `/attestations/${latestAttestation.attestationId}`, label: `latest attestation ${latestAttestation.attestationId}` }]
                    : []),
                ]}
              />
            </li>
          </ul>
        </Panel>

        <Panel title="ENS Best Integration of AI Agents with ENSv2" subtitle="Sepolia ENSv2, resolved live, not hard-coded in the dashboard">
          <ul className="space-y-4 text-sm text-ink-2">
            <li>
              <p>Customers find Continuum's endpoint and prices through its ENS name. A protected agent keeps its name while the execution key is replaced.</p>
              <Proofs
                links={[
                  { href: PROOF.continuumEns, label: "continuum-security.eth" },
                  { href: PROOF.atlasEns, label: "atlas.continuum-security.eth" },
                  { href: PROOF.continuumEnsScan, label: "Sepolia Etherscan" },
                  { href: "/dashboard", label: "Dashboard" },
                ]}
              />
              {services.state === "ready" && services.data.ensName !== "unset" && (
                <p className="mt-1 text-xs text-ink-3">Live manifest name: {services.data.ensName}.</p>
              )}
            </li>
            <li>
              <p>Continuum's operator may edit only the execution records. It cannot redirect the treasury. The parent gave up its power to re-point the Atlas subname, for as long as both names are renewed.</p>
              <Proofs
                links={[
                  { href: PROOF.parentRolesTx, label: "parent roles dropped" },
                  { href: PROOF.subregistryTx, label: "subregistry lock" },
                  { href: PROOF.atlasEns, label: "Atlas on app.ens.domains" },
                  { href: PROOF.atlasEnsScan, label: "Atlas on Etherscan" },
                ]}
              />
            </li>
            <li>
              <p>ENSIP-26 endpoint, ENSIP-25 ERC-8004 link, and an ENSIP-31 payment preference are set on the name. The dashboard resolves them in your browser.</p>
              <Proofs links={[{ href: "/", label: "Home ENS panel" }, { href: PROOF.continuumEns, label: "app.ens.domains" }]} />
            </li>
          </ul>
        </Panel>

        <Panel title="Hedera Smartest DeFi Agent" subtitle="The vault executes a guarded swap. The model only proposes.">
          <ul className="space-y-4 text-sm text-ink-2">
            <li>
              <p>
                Inside a recovery exercise the agent reads the market, a model proposes a small swap, a deterministic
                guard checks vault limits and allowlists, and the new key executes it. Output stays in the vault.
              </p>
              <Proofs
                links={[
                  { href: PROOF.exampleSwap, label: "example swap on HashScan" },
                  { href: PROOF.defiReadme, label: "how the agent decides" },
                  ...vaultLinks,
                ]}
              />
              {vaultAddress && (
                <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-3">
                  Live vault:
                  <HashValue value={vaultAddress} />
                  {security?.vault && <span>{formatHbar(security.vault.balance)} HBAR</span>}
                </p>
              )}
            </li>
            <li>
              <p>The vault's source is verified on Sourcify, so the code on chain can be read line by line.</p>
              <Proofs links={[...sourcifyLinks, ...vaultLinks]} />
            </li>
            <li>
              <p>Bonus checks that are met: live quotes, an allowlist, the Chainlink HBAR/USD price with its age flagged to the model, an HCS audit line, an x402 data purchase, and ERC-8004 identity.</p>
              <Proofs
                links={[
                  { href: PROOF.hcsTopic, label: "HCS topic" },
                  { href: "/api/ledger", label: "/api/ledger" },
                  { href: PROOF.erc8004Registry, label: "ERC-8004 registry" },
                ]}
              />
            </li>
          </ul>
        </Panel>
        {agents.state === "error" && (
          <p className="text-sm text-ink-3">Protected agents are not available yet, so the live vault address is not shown.</p>
        )}
      </section>

      <Panel title="What is real, what is a demo" subtitle="condensed from the README limitations. Nothing here is a new claim.">
        <ul className="list-disc space-y-2 pl-5 text-sm text-ink-2">
          <li>Testnets only: Hedera testnet and Sepolia. Not audited, and not production custody.</li>
          <li>An attestation describes one controlled exercise of one scenario. It is not a general security certification.</li>
          <li>Atlas, the demo customer, is run by the team. Its payments count as demo revenue, not external revenue.</li>
          <li>In this demo a harness plays Atlas inside the same API process, and that harness signs Atlas's transactions. A real customer signs on its own machines.</li>
          <li>External revenue counts only a payer whose mirror-node funding history has no link to the team's accounts. Anything unverifiable counts as demo.</li>
          <li>The post-quantum statement is an experiment. It does not make Hedera or Ethereum accounts quantum-safe, and its public key is not anchored on chain.</li>
          <li>A leaked executor still cannot pay an arbitrary address, but on the DeFi vault it can swap within the day's limits at a bad price. The owner's recovery key can freeze, rotate back, or sweep.</li>
        </ul>
      </Panel>
    </div>
  );
}
