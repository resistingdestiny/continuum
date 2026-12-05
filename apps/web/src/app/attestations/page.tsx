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
      <h1 className="text-2xl font-semibold text-ink">Attestations</h1>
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
          <ul className="divide-y divide-line">
            {attestations.state === "ready" &&
              attestations.data.map((a: RecoveryAttestation) => (
                <li key={a.attestationId} className="py-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <Link href={`/attestations/${a.attestationId}`} className="text-base font-medium text-accent hover:underline">
                      {a.testScenario}
                    </Link>
                    <StatusBadge value={a.testResult} />
                    <span className="text-xs text-ink-3">{formatTime(a.issuedAt)}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-4 text-sm text-ink-3">
                    <span>agent <span className="mono">{truncMiddle(a.agentId, 8, 4)}</span></span>
                    <span>duration {(a.recoveryDurationMs / 1000).toFixed(1)} s</span>
                    <span>
                      treasury {formatHbar(a.treasuryBalanceBefore)} → {formatHbar(a.treasuryBalanceAfter)}
                    </span>
                    {a.hcsReference && (
                      <a
                        href={a.hcsReference.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mono text-xs text-accent hover:underline"
                      >
                        HCS #{a.hcsReference.sequenceNumber} ↗
                      </a>
                    )}
                  </div>
                </li>
              ))}
          </ul>
        </StateBox>
      </Panel>
    </div>
  );
}
