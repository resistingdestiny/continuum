"use client";

import { use, useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { jobForAttestation } from "@/lib/replay";
import { usePoll } from "@/lib/usePoll";
import { HashValue, StatusBadge } from "@/components/primitives";
import { Panel, StateBox } from "@/components/panel";
import { TxRow } from "@/components/txrow";
import { formatHbar, formatTime, truncMiddle } from "@/lib/format";
import { checkStatus, legacyOutcome, legacyPqNote, type VerifyCheck, type VerifyView } from "@/lib/verify-view";

type PqFields = {
  statementHash?: string;
  selfSignatureValid?: boolean;
  /** older documents used this name */
  signatureValid?: boolean;
  matchesRotation?: boolean;
};

/** Older stored attestations used signatureValid; new ones use selfSignatureValid. */
function pqSelfSignatureValid(pq: PqFields): boolean {
  return pq.selfSignatureValid ?? pq.signatureValid ?? false;
}

function PqNote({ pq, stored }: { pq: PqFields; stored: "unknown" | "stored" | "missing" }) {
  if (stored === "missing") {
    return <p className="mt-1 text-xs text-ink-3">legacy: statement not stored</p>;
  }
  // Documents issued before the chain read have no selfSignatureValid. Their match
  // flag was recorded when the statement was built, not read back from the vault.
  if (pq.selfSignatureValid === undefined) {
    return (
      <p className="mt-1 text-xs text-ink-3">
        recorded at issue time, not read from chain
        {pq.matchesRotation === false ? "; fields were recorded as not matching" : ""}.
      </p>
    );
  }
  const sig = pqSelfSignatureValid(pq);
  return (
    <p className="mt-1 text-xs text-ink-3">
      signature valid against the key that made it (that key is not anchored yet): {sig ? "yes" : "no"}; fields{" "}
      {pq.matchesRotation ? "match" : "do not match"} the rotation.
    </p>
  );
}

function Checks({ checks }: { checks: VerifyCheck[] }) {
  const skipped = checks.filter((c) => checkStatus(c) === "skip");
  const failed = checks.filter((c) => checkStatus(c) === "fail");
  const passed = checks.filter((c) => checkStatus(c) === "pass");
  return (
    <div className="space-y-2">
      {failed.map((c) => (
        <div key={c.name} className="rounded-lg border border-red bg-red-soft p-3 text-sm">
          <div className="font-semibold text-red">{c.name} failed</div>
          <div className="mt-0.5 text-ink-2">{c.detail}</div>
        </div>
      ))}
      {skipped.map((c) => (
        <div key={c.name} className="rounded-lg border border-line bg-wash p-3 text-sm">
          <div className="font-semibold text-ink-3">{c.name} skipped</div>
          {c.detail && <div className="mt-0.5 text-ink-3">{c.detail}</div>}
        </div>
      ))}
      {passed.length > 0 && (
        <ul className="space-y-1">
          {passed.map((c) => (
            <li key={c.name} className="flex items-baseline gap-2 text-xs text-ink-3">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-green" />
              <span>
                <span className="font-medium text-ink-2">{c.name}</span>
                {c.detail ? ` · ${c.detail}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      {checks.length === 0 && <p className="text-sm text-ink-3">No checks recorded.</p>}
    </div>
  );
}

function VerifyResult({ view, pqNote }: { view: VerifyView; pqNote?: string }) {
  const outcome = legacyOutcome(view);
  return (
    <div>
      {outcome ? (
        <p className="mb-2 flex flex-wrap items-center gap-2 text-sm">
          <StatusBadge value="unknown" label="LEGACY" />
          <span className="text-ink-2">{outcome}</span>
        </p>
      ) : (
        <p className="mb-2 text-sm">
          Result:{" "}
          <StatusBadge value={view.valid ? "passed" : "failed"} label={view.valid ? "valid" : "invalid"} />
        </p>
      )}
      <Checks checks={view.checks} />
      {pqNote && <p className="mt-2 text-xs text-ink-3">pq_credential_statement: {pqNote}</p>}
    </div>
  );
}

export default function AttestationDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const attestation = usePoll(() => api.attestation(id), 5000);
  const pqHash = attestation.state === "ready" ? attestation.data.pqStatement?.statementHash : undefined;
  const [pqStored, setPqStored] = useState<"unknown" | "stored" | "missing">("unknown");
  useEffect(() => {
    if (!pqHash) {
      setPqStored("unknown");
      return;
    }
    let cancelled = false;
    setPqStored("unknown");
    fetch(`/api/pq/statements/${pqHash}`, { cache: "no-store" })
      .then((res) => {
        if (!cancelled) setPqStored(res.status === 404 ? "missing" : res.ok ? "stored" : "unknown");
      })
      .catch(() => {
        if (!cancelled) setPqStored("unknown");
      });
    return () => {
      cancelled = true;
    };
  }, [pqHash]);
  const jobs = usePoll(api.jobs, 5000);
  const replayJob = jobs.state === "ready" ? jobForAttestation(jobs.data, id) : undefined;
  const [verifyState, setVerifyState] = useState<
    | { state: "idle" }
    | { state: "loading" }
    | { state: "error"; message: string }
    | { state: "ready"; data: VerifyView }
  >({ state: "idle" });

  async function verify() {
    setVerifyState({ state: "loading" });
    try {
      const data = await api.verify(id);
      setVerifyState({ state: "ready", data });
    } catch (e) {
      setVerifyState({
        state: "error",
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <Link href="/attestations" className="text-sm text-accent hover:underline">
          ← all attestations
        </Link>
        <h1 className="mono mt-2 text-xl font-semibold text-ink">{truncMiddle(id, 12, 8)}</h1>
      </div>

      <StateBox result={attestation}>
        {attestation.state === "ready" && (
          <div className="space-y-6">
            <Panel
              title={attestation.data.testScenario}
              subtitle={`issued ${formatTime(attestation.data.issuedAt)} · expires ${formatTime(attestation.data.expiresAt)}`}
              action={<StatusBadge value={attestation.data.testResult} />}
            >
              <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm md:grid-cols-2">
                {attestation.data.vault && (
                  <div className="md:col-span-2">
                    <dt className="label">Vault covered by this attestation</dt>
                    <dd><HashValue value={attestation.data.vault} /></dd>
                  </div>
                )}
                <div>
                  <dt className="label">Previous execution account</dt>
                  <dd><HashValue value={attestation.data.previousExecutionAccount} /></dd>
                </div>
                <div>
                  <dt className="label">Replacement execution account</dt>
                  <dd><HashValue value={attestation.data.replacementExecutionAccount} /></dd>
                </div>
                <div>
                  <dt className="label">Treasury before</dt>
                  <dd className="tabular-nums">{formatHbar(attestation.data.treasuryBalanceBefore)} HBAR</dd>
                </div>
                <div>
                  <dt className="label">Treasury after</dt>
                  <dd className="tabular-nums">{formatHbar(attestation.data.treasuryBalanceAfter)} HBAR</dd>
                </div>
                <div>
                  <dt className="label">Recovery duration</dt>
                  <dd>{(attestation.data.recoveryDurationMs / 1000).toFixed(1)} s</dd>
                </div>
                <div>
                  <dt className="label">Identity continuity</dt>
                  <dd>{attestation.data.identityContinuityVerified ? "verified" : "not verified"}</dd>
                </div>
              </dl>
              <p className="mt-4 text-sm">
                {replayJob ? (
                  <Link href={`/replay/${replayJob.jobId}`} className="font-medium text-accent hover:underline">
                    Replay this run
                  </Link>
                ) : jobs.state === "error" ? (
                  <span className="text-ink-3">Replay is not available yet. The job list could not be loaded.</span>
                ) : jobs.state === "loading" ? (
                  <span className="text-ink-3">Looking up the run behind this attestation.</span>
                ) : (
                  <span className="text-ink-3">No stored job matches this attestation, so there is nothing to replay.</span>
                )}
              </p>
            </Panel>

            <Panel title="Evidence on chain" subtitle="every link opens the live explorer">
              <div className="divide-y divide-line">
                <TxRow label="Withdrawal by the leaked key, refused by the vault" tx={attestation.data.attackTransaction} />
                <TxRow label="Revocation of compromised key" tx={attestation.data.revocationTransaction} />
                <TxRow label="Rotation to replacement key" tx={attestation.data.replacementTransaction} />
                <TxRow label="Permitted action by replacement" tx={attestation.data.verificationTransaction} />
                <TxRow label="Rejected attempt by old key" tx={attestation.data.rejectedOldAuthorityTransaction} />
                <TxRow label="ENS record update" tx={attestation.data.ensUpdateTransaction} />
              </div>
              <div className="mt-4 border-t border-line pt-4 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-ink-3">Evidence hash</span>
                  <HashValue value={attestation.data.evidenceHash} />
                </div>
                {attestation.data.postRecoveryConfigurationHash && (
                  <>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span className="text-ink-3">Vault configuration before</span>
                      <HashValue value={attestation.data.configurationHash} />
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span className="text-ink-3">Vault configuration after</span>
                      <HashValue value={attestation.data.postRecoveryConfigurationHash} />
                    </div>
                  </>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span className="text-ink-3">Signer</span>
                  <HashValue value={attestation.data.issuer.signer} />
                  <span className="text-ink-3">({attestation.data.issuer.ensName})</span>
                </div>
                {attestation.data.signature && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="text-ink-3">Signature</span>
                    <HashValue value={attestation.data.signature} />
                  </div>
                )}
                {attestation.data.hcsReference && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="text-ink-3">HCS anchor</span>
                    <a
                      href={attestation.data.hcsReference.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mono text-xs text-accent hover:underline"
                    >
                      topic {attestation.data.hcsReference.topicId} · seq {attestation.data.hcsReference.sequenceNumber} ↗
                    </a>
                  </div>
                )}
                {legacyPqNote(attestation.data.pqStatement, attestation.data.checks) && (
                  <div className="mt-3 rounded-lg border border-line bg-wash p-3">
                    <p className="text-sm text-ink-3">pq_credential_statement: legacy, not counted</p>
                    <p className="mt-1 text-xs text-ink-3">This document has no stored statement. The recorded check below is unchanged.</p>
                  </div>
                )}
                {attestation.data.pqStatement && (
                  <div className="mt-3 rounded-lg border border-line p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-ink-3">Post-quantum statement (experiment, not part of the result)</span>
                      {attestation.data.pqStatement.url && (
                        <a
                          href={attestation.data.pqStatement.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mono text-xs text-accent hover:underline"
                        >
                          ML-DSA-65 statement ↗
                        </a>
                      )}
                    </div>
                    <PqNote pq={attestation.data.pqStatement} stored={pqStored} />
                  </div>
                )}
              </div>
            </Panel>

            <Panel title="Checks" subtitle="results recorded when the attestation was issued">
              <Checks checks={attestation.data.checks} />
              {legacyPqNote(attestation.data.pqStatement, attestation.data.checks) && (
                <p className="mt-2 text-xs text-ink-3">pq_credential_statement: legacy, not counted</p>
              )}
            </Panel>

            <Panel
              title="Verify"
              subtitle="re-checks the attestation against live chain state through the API (a paid endpoint, rate limited)"
              action={
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/check?id=${encodeURIComponent(id)}`}
                    className="rounded-lg border border-line-2 px-4 py-2 text-sm font-medium text-ink hover:bg-wash"
                  >
                    Check it in your browser
                  </Link>
                  <button
                    type="button"
                    onClick={() => void verify()}
                    disabled={verifyState.state === "loading"}
                    className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-paper hover:opacity-90 disabled:opacity-50"
                  >
                    {verifyState.state === "loading" ? "Verifying…" : "Verify"}
                  </button>
                </div>
              }
            >
              {verifyState.state === "idle" && (
                <p className="text-sm text-ink-3">Press verify to re-check this attestation against the chain.</p>
              )}
              {verifyState.state === "loading" && <p className="text-sm text-ink-3">Verification in progress…</p>}
              {verifyState.state === "error" && (
                <div className="text-sm">
                  <p className="font-medium text-ink-2">Verification is not available right now</p>
                  <p className="mt-1 text-ink-3">The verify endpoint may be payment gated, rate limited, or not wired yet.</p>
                  <p className="mono mt-2 text-xs text-ink-3">{verifyState.message}</p>
                </div>
              )}
              {verifyState.state === "ready" && (
                <VerifyResult
                  view={verifyState.data}
                  pqNote={legacyPqNote(
                    attestation.state === "ready" ? attestation.data.pqStatement : undefined,
                    verifyState.data.checks,
                  )}
                />
              )}
            </Panel>

            <Panel title="Limitations" subtitle="read these before relying on this attestation">
              <ul className="list-disc space-y-1 pl-5 text-sm text-ink-2">
                {attestation.data.limitations.map((l, i) => (
                  <li key={i}>{l}</li>
                ))}
              </ul>
            </Panel>
          </div>
        )}
      </StateBox>
    </div>
  );
}
