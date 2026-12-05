/**
 * Maps a recovery job's timeline and attestation onto the anatomy diagram.
 * Times and hashes come only from those records. Missing fields stay blank.
 */
import type { Job, RecoveryAttestation, TimelineEvent, TxRef } from "@continuum/shared";

export type Lane = "atlas" | "vault" | "continuum" | "ens" | "hcs";

export interface DiagramArrow {
  id: string;
  from: Lane;
  to: Lane;
  label: string;
  /** revert: vault refused. ok: the step succeeded. */
  mark: "revert" | "ok";
  /** Explorer URL, only when the record has one. */
  href?: string;
  /** Short id for the label. Empty when the record has no tx. */
  hash?: string;
  /** Seconds from the leaked key's attempt, one decimal. Absent when unknown. */
  elapsed?: string;
}

export interface RecoveryDiagram {
  mode: "live" | "illustration";
  header: string;
  /** Present when the attestation duration is not the same span as the diagram. */
  durationNote?: string;
  jobId?: string;
  attestationId?: string;
  arrows: DiagramArrow[];
}

export const LANES: { id: Lane; label: string; where: string }[] = [
  { id: "atlas", label: "Atlas", where: "the agent" },
  { id: "vault", label: "Vault", where: "Hedera" },
  { id: "continuum", label: "Continuum", where: "guardian" },
  { id: "ens", label: "ENS", where: "Sepolia" },
  { id: "hcs", label: "HCS", where: "Hedera" },
];

const SCRIPT: Omit<DiagramArrow, "href" | "hash" | "elapsed">[] = [
  { id: "attack", from: "atlas", to: "vault", label: "Leaked key tries an unapproved withdrawal", mark: "revert" },
  { id: "incident", from: "vault", to: "continuum", label: "Continuum opens an incident", mark: "ok" },
  { id: "decide", from: "continuum", to: "continuum", label: "Model proposes, policy decides", mark: "ok" },
  { id: "rotate", from: "continuum", to: "vault", label: "Guardian rotates the executor, one tx", mark: "ok" },
  { id: "retired", from: "atlas", to: "vault", label: "Old key tries again", mark: "revert" },
  { id: "pay", from: "atlas", to: "vault", label: "New key pays an approved recipient", mark: "ok" },
  { id: "ens", from: "continuum", to: "ens", label: "ENS records move to the new key", mark: "ok" },
  { id: "attest", from: "continuum", to: "hcs", label: "Attestation signed and anchored", mark: "ok" },
];

function shortId(id: string): string {
  if (id.startsWith("0x") && id.length > 12) return `${id.slice(0, 6)}…${id.slice(-4)}`;
  if (id.includes("@")) return id.split("@")[0];
  const topic = id.split("#")[0];
  if (/^0\.0\.\d+$/.test(topic)) return topic;
  return id.length > 18 ? `${id.slice(0, 10)}…` : id;
}

function eventTx(timeline: TimelineEvent[], step: string): TxRef | undefined {
  for (let i = timeline.length - 1; i >= 0; i--) {
    if (timeline[i].step === step && timeline[i].txRef?.url) return timeline[i].txRef;
  }
  return undefined;
}

function eventAt(timeline: TimelineEvent[], step: string): string | undefined {
  for (let i = timeline.length - 1; i >= 0; i--) {
    if (timeline[i].step === step) return timeline[i].at;
  }
  return undefined;
}

function elapsed(startMs: number, at: string | undefined): string | undefined {
  if (!at) return undefined;
  const t = new Date(at).getTime();
  if (!Number.isFinite(t)) return undefined;
  const seconds = Math.max(0, (t - startMs) / 1000);
  return `+${seconds.toFixed(1)}s`;
}

/** Seconds of the last arrow that has a time, measured from the attack. */
export function spanSeconds(arrows: DiagramArrow[]): number | undefined {
  let last: number | undefined;
  for (const arrow of arrows) {
    const n = arrow.elapsed ? Number(arrow.elapsed.slice(1, -1)) : NaN;
    if (Number.isFinite(n)) last = n;
  }
  return last;
}

function headerDate(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

function bind(
  arrow: (typeof SCRIPT)[number],
  tx: TxRef | undefined,
  at: string | undefined,
  startMs: number | undefined,
): DiagramArrow {
  return {
    ...arrow,
    href: tx?.url,
    hash: tx ? shortId(tx.evmHash ?? tx.id) : undefined,
    elapsed: startMs !== undefined ? elapsed(startMs, at) : undefined,
  };
}

export function buildRecoveryDiagram(
  attestation: RecoveryAttestation | undefined,
  job: Job | undefined,
): RecoveryDiagram {
  if (!attestation || !job) {
    return {
      mode: "illustration",
      header: "Anatomy of a recovery, illustration",
      arrows: SCRIPT.map((a) => ({ ...a })),
    };
  }
  const timeline = job.timeline ?? [];
  const byId: Record<string, { tx?: TxRef; at?: string }> = {
    attack: { tx: attestation.attackTransaction ?? eventTx(timeline, "exercise.attack"), at: eventAt(timeline, "exercise.attack") },
    incident: { at: eventAt(timeline, "monitor.incident") },
    decide: { at: eventAt(timeline, "decide.done") ?? eventAt(timeline, "policy.revalidate") },
    rotate: { tx: attestation.replacementTransaction ?? eventTx(timeline, "guardian.rotate"), at: eventAt(timeline, "guardian.rotate") },
    retired: { tx: attestation.rejectedOldAuthorityTransaction ?? eventTx(timeline, "exercise.retired_key"), at: eventAt(timeline, "exercise.retired_key") },
    pay: { tx: attestation.verificationTransaction ?? eventTx(timeline, "exercise.permitted_payment"), at: eventAt(timeline, "exercise.permitted_payment") },
    ens: { tx: attestation.ensUpdateTransaction ?? eventTx(timeline, "ens.update"), at: eventAt(timeline, "ens.update") },
    attest: {
      tx: attestation.hcsReference
        ? { network: "hedera-testnet", id: `${attestation.hcsReference.topicId}#${attestation.hcsReference.sequenceNumber}`, url: attestation.hcsReference.url, status: "success" }
        : eventTx(timeline, "attest"),
      at: eventAt(timeline, "attest"),
    },
  };
  const attackAt = byId.attack?.at;
  const attackMs = attackAt ? new Date(attackAt).getTime() : NaN;
  const startMs = Number.isFinite(attackMs) ? attackMs : undefined;
  const arrows = SCRIPT.map((a) => bind(a, byId[a.id]?.tx, byId[a.id]?.at, startMs));
  const span = spanSeconds(arrows);
  const measured = attestation.recoveryDurationMs / 1000;
  const when = headerDate(attestation.issuedAt);
  const spanText = span !== undefined ? `${span.toFixed(1)} s` : "duration not recorded";
  const differ =
    span !== undefined && Number.isFinite(measured) && Math.abs(span - measured) >= 0.05;
  return {
    mode: "live",
    header: `A real recovery${when ? `, ${when}` : ""}: leaked key to anchored proof in ${spanText}`,
    durationNote: differ ? `leak report to attestation, as the attestation records it: ${measured.toFixed(1)} s` : undefined,
    jobId: job.jobId,
    attestationId: attestation.attestationId,
    arrows,
  };
}

export function jobForAttestation(jobs: Job[], attestationId: string): Job | undefined {
  return jobs.find((j) => j.result?.attestationId === attestationId);
}
