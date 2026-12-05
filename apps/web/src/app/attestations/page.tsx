"use client";

import Link from "next/link";
import { api } from "@/lib/api";
import { usePoll } from "@/lib/usePoll";
import { StatusBadge } from "@/components/primitives";
import { Panel, StateBox } from "@/components/panel";
import { formatHbar, formatTime, truncMiddle } from "@/lib/format";
import type { RecoveryAttestation } from "@continuum/shared";

export default function AttestationsPage() {
  const attestations = usePoll(api.attestations, 5000);

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-semibold tracking-tight text-ink">Attestations</h1>
      <p className="text-sm text-ink-3">
        Every attestation below is anchored on Hedera Consensus Service and verifiable
        against on-chain evidence. Nothing here is generated locally.
      </p>
      <Panel title="Recovery attestations" subtitle="issued by Continuum's attestation signer">
        <StateBox
          result={attestations}
          isEmpty={attestations.state === "ready" && attestations.data.length === 0}
          emptyLabel="No attestations yet. They appear here after the first verified recovery exercise."
        >
          <div className="-mx-5 -my-5 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left">
                  <th className="label px-5 py-3 font-semibold">Attestation</th>
                  <th className="label px-3 py-3 font-semibold">Result</th>
                  <th className="label px-3 py-3 font-semibold">Issued</th>
                  <th className="label px-3 py-3 font-semibold">Agent</th>
                  <th className="label px-3 py-3 text-right font-semibold">Duration</th>
                  <th className="label px-3 py-3 text-right font-semibold">Treasury (HBAR)</th>
                  <th className="label px-5 py-3 text-right font-semibold">HCS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {attestations.state === "ready" &&
                  attestations.data.map((a: RecoveryAttestation) => (
                    <tr key={a.attestationId} className="transition-colors hover:bg-wash/60">
                      <td className="px-5 py-3">
                        <Link href={`/attestations/${a.attestationId}`} className="font-medium text-accent hover:underline">
                          {a.testScenario}
                        </Link>
                        <div className="mono mt-0.5 text-xs text-ink-3">{a.attestationId}</div>
                      </td>
                      <td className="px-3 py-3">
                        <StatusBadge value={a.testResult} />
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap tabular-nums text-ink-2">{formatTime(a.issuedAt)}</td>
                      <td className="px-3 py-3">
                        <span className="mono text-ink-2">{truncMiddle(a.agentId, 8, 4)}</span>
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums text-ink-2">
                        {(a.recoveryDurationMs / 1000).toFixed(1)} s
                      </td>
                      <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums text-ink-2">
                        {formatHbar(a.treasuryBalanceBefore)} <span className="text-ink-3">→</span>{" "}
                        <span className="text-ink">{formatHbar(a.treasuryBalanceAfter)}</span>
                      </td>
                      <td className="px-5 py-3 text-right">
                        {a.hcsReference && (
                          <a
                            href={a.hcsReference.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mono text-xs text-accent hover:underline"
                          >
                            #{a.hcsReference.sequenceNumber} ↗
                          </a>
                        )}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </StateBox>
      </Panel>
    </div>
  );
}
