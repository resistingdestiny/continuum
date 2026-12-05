/**
 * Browser-side attestation check. Continuum's API supplies the document when the
 * page fetches by id, and may suggest an ENS name. The signed digest, the HCS
 * comparison and the recovery checks are the same functions the server uses, and
 * they read Hedera's mirror node and Sepolia directly.
 *
 * The ENS name used for the guardian and identity checks is the one the caller
 * passes in. This module never reads process.env and never signs or sends a transaction.
 */
import { createPublicClient, http, isAddress, recoverMessageAddress, type Hex } from "viem";
import { hederaTestnet, sepolia } from "viem/chains";
import { namehash, normalize } from "viem/ens";
import { ENS_KEYS } from "@continuum/shared/ens-records";
import type { RecoveryAttestation, TxRef } from "@continuum/shared/schemas";
import {
  compareAnchoredTxs,
  legacyConsistent,
  legacyOutcome,
  predatesRefusedCallField,
  REFUSED_CALL_SKIP_DETAIL,
  timestampNanos,
  txIdOf,
} from "@continuum/recovery/boundaries";
import { evidenceDigest } from "@continuum/recovery/digest";
import {
  getBalanceSnapshot,
  getBalanceTinybars,
  getContractResult,
  getTopicMessage,
  type BalanceSnapshot,
  type MirrorClient,
} from "@continuum/recovery/mirror";
import { VAULT_ABI, verifyRecovery, type VerifierEndpoints } from "@continuum/recovery/verify";
import { resolveEnsLive, recordOf, recordRead } from "./ens";

export const CONTINUUM_ENS = "continuum-security.eth";

/** Public endpoints the page is allowed to contact. Named in the brief. */
export const PUBLIC_HOSTS = {
  api: "continuum.benedictaltier.com",
  mirror: "testnet.mirrornode.hedera.com",
  hederaRpc: "testnet.hashio.io",
  sepoliaRpc: "ethereum-sepolia-rpc.publicnode.com",
} as const;

export const MIRROR_URL = `https://${PUBLIC_HOSTS.mirror}`;
export const HEDERA_RPC_URL = `https://${PUBLIC_HOSTS.hederaRpc}/api`;
export const SEPOLIA_RPC_URL = `https://${PUBLIC_HOSTS.sepoliaRpc}`;
export const PUBLIC_API_ORIGIN = `https://${PUBLIC_HOSTS.api}`;

export type StepStatus = "pass" | "fail" | "skipped";

export type BannerKind = "pass" | "fail" | "incomplete" | "legacy";

export interface CheckBanner {
  kind: BannerKind;
  /** Short label shown at the top: PASS, FAIL, INCOMPLETE, or LEGACY. */
  label: string;
  /** The outcome sentence. For LEGACY this is the shared legacy outcome text. */
  text: string;
}

/** Steps that must run whenever the document can be checked. The document step is not one of them. */
const REQUIRED_STEP_IDS = new Set([
  "signer",
  "anchor",
  "rotation_by_guardian",
  "attack_refused",
  "old_authority_rejected",
  "permitted_payment",
  "treasury_reconciliation",
  "identity_continuity",
]);

/**
 * Notes the page adds beside the verifier. A skip here is not a gap in the
 * document, so it does not turn a legacy outcome into incomplete, and it is
 * not part of the server's legacy count.
 */
const NOTE_STEP_IDS = new Set(["ens_update_tx", "treasury_balance_after", "ens_topic"]);

/**
 * Checks the recovery verifier always returns, in order, when it can read the
 * vault. The browser banner counts these, plus the signer and the anchor,
 * which the re-check runs beside the verifier. Document fetch and page notes
 * are not in that count.
 */
export const SERVER_CHECK_IDS = [
  "previous_executor_revoked",
  "rotation_by_guardian",
  "rotation_event",
  "executor_is_replacement",
  "credential_version_advanced",
  "attack_refused",
  "old_authority_rejected",
  "permitted_payment",
  "treasury_reconciliation",
  "treasury_assets_retained",
  "identity_continuity",
] as const;

/** Signer and anchor sit beside the verifier. Together they are the re-check the page reports. */
const BESIDE_VERIFIER = new Set(["signer", "anchor"]);

export interface CheckStep {
  id: string;
  title: string;
  status: StepStatus;
  /** What this step read, in one or two sentences. */
  read: string;
  /** Hosts this step contacted. Empty when nothing was fetched. */
  hosts: string[];
}

export interface BrowserCheckResult {
  attestationId: string;
  steps: CheckStep[];
  hosts: string[];
  passed: number;
  failed: number;
  skipped: number;
  /** Steps that ran (pass or fail). Skipped steps are not in the denominator. */
  ran: number;
  /**
   * One verdict for the page. FAIL if any counted step failed. INCOMPLETE if a
   * required step was skipped. LEGACY for a document that predates the refused-call
   * field and whose only gap is that check. Otherwise PASS.
   */
  banner: CheckBanner;
  /**
   * Set when the chain checks could not run, so the recorded testResult is the
   * only verdict. Absent when the chain was re-read.
   */
  verdictNote?: string;
  /** Where the vault address used for chain checks came from. */
  vaultNote?: string;
}

export interface HostLog {
  hosts: string[];
  note(host: string): void;
}

export function createHostLog(): HostLog {
  const seen = new Set<string>();
  return {
    hosts: [],
    note(host: string) {
      const h = host.replace(/^https?:\/\//, "").split("/")[0]?.split(":")[0] ?? host;
      if (!h || seen.has(h)) return;
      seen.add(h);
      this.hosts.push(h);
    },
  };
}

function step(id: string, title: string, status: StepStatus, read: string, hosts: string[]): CheckStep {
  return { id, title, status, read, hosts };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Parse a pasted or fetched document. Returns the attestation, or a reason it cannot be checked. */
export function parseAttestation(raw: unknown): { ok: true; att: RecoveryAttestation } | { ok: false; reason: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, reason: "The document is not a JSON object." };
  }
  const doc = raw as Partial<RecoveryAttestation>;
  if (typeof doc.attestationId !== "string" || !doc.attestationId.startsWith("att_")) {
    return { ok: false, reason: "The document has no attestation id (expected att_...)." };
  }
  if (typeof doc.evidenceHash !== "string" || !doc.evidenceHash.startsWith("0x")) {
    return { ok: false, reason: "The document has no evidence hash, so the signature cannot be checked." };
  }
  if (!doc.issuer || typeof doc.issuer.signer !== "string") {
    return { ok: false, reason: "The document does not name a signer." };
  }
  return { ok: true, att: doc as RecoveryAttestation };
}

/** The record is `hedera:testnet:0.0.N`. A bare topic id is not accepted. */
const ENS_TOPIC = /^hedera:testnet:(\d+\.\d+\.\d+)$/;

export function topicIdFromEns(record: string | null | undefined, readError?: string): { id?: string; reason?: string } {
  if (!record) {
    return {
      reason: readError
        ? `continuum.attestation-topic could not be read (${readError})`
        : "continuum.attestation-topic is unset on continuum-security.eth",
    };
  }
  const match = ENS_TOPIC.exec(record);
  if (!match) {
    return { reason: `continuum.attestation-topic is ${record}, which is not hedera:testnet:0.0.N` };
  }
  return { id: match[1] };
}

export interface SignerCheckInput {
  recovered: string;
  claimed: string;
  ensSigner: string | null;
}

/** Address comparison that does not require a mixed-case checksum. */
function sameAddress(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  if (!isAddress(a, { strict: false }) || !isAddress(b, { strict: false })) return false;
  return a.toLowerCase() === b.toLowerCase();
}

export interface NameTie {
  /** The name still publishes this attestation's vault. */
  tied: boolean;
  /**
   * The name now publishes a different vault. Whether that is a real move is decided
   * by the document's ENS update transaction, not by this record alone: see
   * ensUpdateTouchedName. A confirmed move skips the name checks; an unrelated name fails them.
   */
  moved: boolean;
  detail: string;
}

/**
 * Whether the typed name publishes this attestation's vault. A different address is a
 * candidate move only; the caller confirms it from the document's ENS update transaction.
 * `readError` is set when the record could not be read at all (as opposed to unset).
 */
export function nameTreasuryTie(record: string | null | undefined, vault: string | undefined, readError?: string): NameTie {
  if (!vault) {
    return { tied: false, moved: false, detail: "no vault to compare with continuum.treasury" };
  }
  if (!record) {
    return {
      tied: false,
      moved: false,
      detail: readError
        ? `continuum.treasury could not be read (${readError}), so the name is not tied to vault ${vault}`
        : `continuum.treasury is unset, so the name is not tied to vault ${vault}`,
    };
  }
  if (!isAddress(record, { strict: false })) {
    return { tied: false, moved: false, detail: `continuum.treasury is ${record}, which is not an address` };
  }
  if (!sameAddress(record, vault)) {
    return {
      tied: false,
      moved: true,
      detail: `the name has since moved to vault ${record}; this attestation is for vault ${vault}`,
    };
  }
  return { tied: true, moved: false, detail: `continuum.treasury is ${record}, the same as this attestation's vault` };
}

/** Receipt logs, as read from the Sepolia RPC. Only the topics are needed. */
export interface ReceiptLog {
  topics: readonly string[];
  /** The contract that emitted the log. */
  address?: string;
}

/**
 * Whether the document's ENS update transaction wrote records for this name: a resolver
 * log whose node topic is namehash(name). Only then is a different continuum.treasury a
 * real move; otherwise the name is simply not tied to this vault.
 */
export function ensUpdateTouchedName(name: string, logs: readonly ReceiptLog[], resolver?: string | null): boolean {
  // ENSv2 names have their own resolver, and its logs carry a record index, not the
  // namehash: the update wrote this name if its logs came from the name's resolver.
  if (resolver && logs.some((l) => typeof l.address === "string" && l.address.toLowerCase() === resolver.toLowerCase())) {
    return true;
  }
  // A shared resolver logs the namehash as the first indexed topic.
  let node: string;
  try {
    node = namehash(normalize(name.toLowerCase()));
  } catch {
    return false;
  }
  return logs.some((l) => typeof l.topics?.[1] === "string" && l.topics[1].toLowerCase() === node.toLowerCase());
}

/**
 * The guardian recorded for this attestation, against vault.guardian() of the
 * document's vault. The current ENS guardian record is not an argument: it
 * only counts while the name still points at this vault, and the caller passes
 * that recorded address in.
 */
export function guardianMatchesVault(recorded: string | null | undefined, onChain: string | undefined): { ok: boolean; detail: string } {
  if (!recorded || !isAddress(recorded, { strict: false })) {
    return { ok: false, detail: `no guardian is recorded for this attestation (${recorded ?? "unset"})` };
  }
  if (!onChain || !isAddress(onChain, { strict: false })) {
    return { ok: false, detail: `the vault's guardian() was not read (${onChain ?? "unset"})` };
  }
  if (!sameAddress(recorded, onChain)) {
    return { ok: false, detail: `recorded guardian ${recorded} does not match the vault's guardian() ${onChain}` };
  }
  return { ok: true, detail: `recorded guardian ${recorded} matches the vault's guardian()` };
}

/** Guardian the document recorded, from the rotation check it already ran. */
export function recordedGuardian(att: Pick<RecoveryAttestation, "checks">): string | undefined {
  const row = att.checks.find((c) => c.name === "rotation_by_guardian" && c.passed);
  const match = row?.detail.match(/guardian (0x[a-fA-F0-9]{40})(?![a-fA-F0-9])/);
  return match?.[1];
}

/** The recovered key must match both the document and the live ENS record. */
export function signerMatches(input: SignerCheckInput): { passed: boolean; detail: string } {
  const recovered = input.recovered.toLowerCase();
  const claimed = input.claimed.toLowerCase();
  if (!input.ensSigner) {
    return { passed: false, detail: "continuum.attestation-signer is unset, so the recovered key cannot be compared" };
  }
  if (!isAddress(input.ensSigner)) {
    return { passed: false, detail: `continuum.attestation-signer is ${input.ensSigner}, which is not an address` };
  }
  const pinned = input.ensSigner.toLowerCase();
  if (recovered === pinned && claimed === pinned) {
    return { passed: true, detail: `recovered ${input.recovered}, and the document names the same address as continuum.attestation-signer` };
  }
  return {
    passed: false,
    detail: `recovered ${input.recovered}, document names ${input.claimed}, ENS record is ${input.ensSigner}`,
  };
}

/** Decode an HCS message body. The mirror node returns it base64-encoded. */
export function decodeHcsBody(message: string): { ok: true; body: Record<string, unknown> } | { ok: false; reason: string } {
  try {
    const binary = atob(message);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const text = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, reason: "HCS message is not a JSON object" };
    }
    return { ok: true, body: parsed as Record<string, unknown> };
  } catch (err) {
    return { ok: false, reason: `HCS message did not decode: ${(err as Error).message}` };
  }
}

export interface AnchorCheck {
  passed: boolean;
  detail: string;
}

/**
 * The anchored message must carry this attestation's id and evidence hash, and its
 * topic must be the one published on ENS. Tx ids are compared with the same function
 * the server uses when it publishes.
 */
export interface AnchorMessage {
  topic_id?: string;
  sequence_number?: number;
}

export function checkAnchor(args: {
  /** Topic the document names. */
  topicId: string;
  /** Sequence the document names. */
  sequenceNumber: number;
  /** Topic id from continuum.attestation-topic. */
  ensTopicId: string;
  /** The message the mirror returned, including its own topic and sequence. */
  message: AnchorMessage;
  decoded: Record<string, unknown>;
  att: Pick<
    RecoveryAttestation,
    | "attestationId"
    | "evidenceHash"
    | "signature"
    | "revocationTransaction"
    | "replacementTransaction"
    | "verificationTransaction"
    | "rejectedOldAuthorityTransaction"
    | "ensUpdateTransaction"
    | "attackTransaction"
  >;
}): AnchorCheck {
  if (args.topicId !== args.ensTopicId) {
    return { passed: false, detail: `document topic ${args.topicId} is not the ENS topic ${args.ensTopicId}` };
  }
  if (args.message.topic_id !== args.ensTopicId) {
    return {
      passed: false,
      detail: `mirror returned topic ${args.message.topic_id ?? "(none)"}, not the ENS topic ${args.ensTopicId}`,
    };
  }
  if (args.message.sequence_number !== args.sequenceNumber) {
    return {
      passed: false,
      detail: `mirror returned sequence ${String(args.message.sequence_number)}, not the document's ${args.sequenceNumber}`,
    };
  }
  const idOk = args.decoded.attestationId === args.att.attestationId;
  const hashOk = args.decoded.evidenceHash === args.att.evidenceHash;
  const sigOk = args.decoded.signature === args.att.signature;
  const txs = compareAnchoredTxs(args.decoded.txs, args.att);
  const passed = idOk && hashOk && sigOk && txs.passed;
  return {
    passed,
    detail: passed
      ? `topic ${args.message.topic_id} sequence ${args.message.sequence_number} carries attestation ${args.att.attestationId}, its hash and its signature; ${txs.detail}`
      : [
          idOk ? "id matches" : `anchored id ${String(args.decoded.attestationId)} != document ${args.att.attestationId}`,
          hashOk ? "hash matches" : `anchored hash ${String(args.decoded.evidenceHash)} != document ${args.att.evidenceHash}`,
          sigOk ? "signature matches" : "anchored signature does not match the document",
          txs.detail,
        ].join("; "),
  };
}

function baseUnits(value: string | undefined): bigint | undefined {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return undefined;
  return BigInt(value);
}

export interface ChainPlan {
  /** Ready to hand to the recovery verifier. */
  input?: Parameters<typeof verifyRecovery>[0];
  /** Why a check cannot run. Shown as skipped, never as passed. */
  skipped: { name: string; reason: string }[];
}

const CHAIN_CHECKS = [
  "rotation_by_guardian",
  "attack_refused",
  "old_authority_rejected",
  "permitted_payment",
  "treasury_reconciliation",
  "identity_continuity",
] as const;

/**
 * Decide which chain checks can run from this document. A missing vault, a missing
 * transaction, or a missing ENS name skips that check. Nothing here is reported as passed.
 */
export function planChainChecks(att: RecoveryAttestation, ensName: string | undefined): ChainPlan {
  const skipped: { name: string; reason: string }[] = [];
  const lack = (name: string, reason: string) => skipped.push({ name, reason });
  // The caller fills a missing vault from the rotation transaction before planning.
  const vault = att.vault;

  if (!vault) {
    for (const name of CHAIN_CHECKS) lack(name, "this attestation has no vault field, so the chain checks cannot run");
    return { skipped };
  }
  if (!isAddress(vault)) {
    for (const name of CHAIN_CHECKS) lack(name, `vault ${vault} is not an address`);
    return { skipped };
  }
  if (!isAddress(att.previousExecutionAccount) || !isAddress(att.replacementExecutionAccount)) {
    for (const name of CHAIN_CHECKS) lack(name, "the document does not name both execution accounts");
    return { skipped };
  }

  const rotation = att.replacementTransaction ?? att.revocationTransaction;
  if (!rotation) lack("rotation_by_guardian", "no rotation transaction in the document");
  if (!att.attackTransaction) {
    lack(
      "attack_refused",
      predatesRefusedCallField(att)
        ? REFUSED_CALL_SKIP_DETAIL
        : "no attack transaction in the document, and it was issued after that field was added",
    );
  }
  if (!att.rejectedOldAuthorityTransaction) lack("old_authority_rejected", "no rejected-old-authority transaction in the document");
  if (!att.verificationTransaction) lack("permitted_payment", "no permitted payment transaction in the document");
  if (!rotation || !att.verificationTransaction) {
    lack("treasury_reconciliation", "the reconciliation window needs both the rotation and the permitted payment");
  }
  if (!ensName) {
    lack("identity_continuity", "no ENS name was entered, so identity continuity was not checked");
  }

  const before = baseUnits(att.treasuryBalanceBefore);
  const canRun =
    !!rotation &&
    !!att.verificationTransaction &&
    !!att.rejectedOldAuthorityTransaction &&
    isAddress(att.previousExecutionAccount) &&
    isAddress(att.replacementExecutionAccount);

  if (!canRun) return { skipped };

  return {
    skipped,
    input: {
      agentId: att.agentId,
      ensName: ensName ?? "",
      vault,
      previousExecutor: att.previousExecutionAccount,
      replacementExecutor: att.replacementExecutionAccount,
      revocationTx: att.revocationTransaction ?? rotation,
      rotationTx: rotation,
      rejectedOldAuthorityTx: att.rejectedOldAuthorityTransaction!,
      permittedActionTx: att.verificationTransaction!,
      treasuryBalanceBefore: before ?? 0n,
      permittedOutflows: 0n,
      ensUpdateTx: att.ensUpdateTransaction,
      attackTx: att.attackTransaction,
    },
  };
}

export interface RanCheck {
  name: string;
  passed: boolean;
  /** A verifier skip. Never shown as pass, even when passed is true. */
  status?: "pass" | "fail" | "skip";
  detail: string;
}

/**
 * A chain check the verifier ran, rewritten as a browser step.
 * A planned skip wins over whatever the verifier returned. A verifier skip is
 * never a pass.
 */
export function chainStep(
  name: string,
  title: string,
  ran: RanCheck | undefined,
  plannedSkip: string | undefined,
  hosts: string[],
): CheckStep {
  if (plannedSkip) {
    return step(name, title, "skipped", plannedSkip, []);
  }
  if (!ran) {
    return step(name, title, "skipped", "the verifier did not return this check", hosts);
  }
  if (ran.status === "skip") {
    return step(name, title, "skipped", ran.detail, hosts);
  }
  return step(name, title, ran.passed ? "pass" : "fail", ran.detail, hosts);
}

/** Steps that count toward the banner. Fetching the document is not a check. */
export function countedSteps(steps: CheckStep[]): CheckStep[] {
  return steps.filter((s) => s.id !== "document" && !NOTE_STEP_IDS.has(s.id));
}

/**
 * The checks legacyOutcome counts: the verifier's own list, not the document
 * step and not a note the page added. Signer and anchor are reported beside
 * that sentence, the way the server's re-check reports them beside the outcome.
 */
export function legacyCountSteps(steps: CheckStep[]): CheckStep[] {
  const byId = new Map(steps.map((s) => [s.id, s]));
  return SERVER_CHECK_IDS.flatMap((id) => {
    const step = byId.get(id);
    return step ? [step] : [];
  });
}

/**
 * One banner. A failure wins. A required skip is incomplete, unless the document
 * predates the refused-call field and that check is the only gap: then it is legacy.
 * The document step is not counted.
 */
function asVerifierChecks(steps: CheckStep[]) {
  return steps.map((s) => ({
    name: s.id,
    passed: s.status === "pass",
    status: (s.status === "skipped" ? "skip" : s.status) as "pass" | "fail" | "skip",
    detail: s.read,
  }));
}

/** Why an HCS reference cannot name an anchored message, or undefined if its shape is sound. */
export function hcsReferenceProblem(ref: unknown): string | undefined {
  if (typeof ref !== "object" || ref === null) return "it is not an object";
  const { topicId, sequenceNumber } = ref as { topicId?: unknown; sequenceNumber?: unknown };
  if (typeof topicId !== "string" || !/^0\.0\.[1-9]\d*$/.test(topicId)) return `topicId ${JSON.stringify(topicId)} is not 0.0.N`;
  if (typeof sequenceNumber !== "number" || !Number.isSafeInteger(sequenceNumber) || sequenceNumber < 1) {
    return `sequenceNumber ${JSON.stringify(sequenceNumber)} is not a positive integer`;
  }
  return undefined;
}

/** The anchor note for an older document that was issued without an HCS reference. */
export const NO_HCS_REFERENCE_NOTE = "This attestation has no HCS reference, so there is no topic and sequence to read.";

export function verdictBanner(steps: CheckStep[], predates: boolean): CheckBanner {
  const counted = countedSteps(steps);
  const failed = counted.filter((s) => s.status === "fail");
  if (failed.length > 0) {
    return {
      kind: "fail",
      label: "FAIL",
      text: `${failed.length} check${failed.length === 1 ? "" : "s"} failed. A skipped check is not a pass.`,
    };
  }
  // The outcome sentence counts only what the server's legacyOutcome counts.
  const serverSteps = legacyCountSteps(steps);
  const asChecks = asVerifierChecks(serverSteps);
  // LEGACY needs the document itself confirmed: the signer passed, and the anchor passed or
  // the older document simply has no HCS reference. Anything less is incomplete.
  const signerStep = steps.find((s) => s.id === "signer");
  const anchorStep = steps.find((s) => s.id === "anchor");
  const documentConfirmed =
    signerStep?.status === "pass" &&
    (anchorStep?.status === "pass" || (anchorStep?.status === "skipped" && anchorStep.read === NO_HCS_REFERENCE_NOTE));
  if (predates && documentConfirmed && legacyConsistent(asChecks) && counted.filter((s) => !BESIDE_VERIFIER.has(s.id) && s.status === "skipped").every((s) => s.id === "attack_refused")) {
    // The browser re-runs the recovery verifier's chain checks; the server's paid
    // verifier counts a longer list, so say which list this number is over.
    const text = legacyOutcome(asChecks).replace("checks re-verified", "chain checks re-verified");
    return { kind: "legacy", label: "LEGACY", text };
  }
  // PASS needs every counted check to pass, the same rule as the server's outcome
  // (withLegacyOutcome): any skipped check, required or not, makes it incomplete.
  const skippedSteps = counted.filter((s) => s.status === "skipped");
  if (skippedSteps.length > 0) {
    const required = skippedSteps.filter((s) => REQUIRED_STEP_IDS.has(s.id)).length;
    const reasons = [...new Set(skippedSteps.map((s) => s.read).filter(Boolean))];
    const reason = reasons.length === 1 ? ` ${reasons[0]}` : "";
    const what = required === skippedSteps.length ? "required check" : "check";
    return {
      kind: "incomplete",
      label: "INCOMPLETE",
      text: `${skippedSteps.length} ${what}${skippedSteps.length === 1 ? "" : "s"} did not run: ${skippedSteps.map((s) => s.title).join(", ")}.${reason} A skipped check is not a pass.`,
    };
  }
  const passed = counted.filter((s) => s.status === "pass").length;
  return {
    kind: "pass",
    label: "PASS",
    text: `${passed} of ${counted.length} checks passed in your browser.`,
  };
}

export function summarise(
  steps: CheckStep[],
  hosts: string[],
  attestationId: string,
  extra?: { verdictNote?: string; vaultNote?: string; predates?: boolean },
): BrowserCheckResult {
  const counted = countedSteps(steps);
  const passed = counted.filter((s) => s.status === "pass").length;
  const failed = counted.filter((s) => s.status === "fail").length;
  const skipped = counted.filter((s) => s.status === "skipped").length;
  return {
    attestationId,
    steps,
    hosts,
    passed,
    failed,
    skipped,
    ran: passed + failed,
    banner: verdictBanner(steps, extra?.predates === true),
    verdictNote: extra?.verdictNote,
    vaultNote: extra?.vaultNote,
  };
}

export interface AgentRow {
  agentId?: string;
  ensName?: string;
  treasuryAddress?: string;
}

/**
 * Pick an ENS name from an agent list. Returns undefined when the list has no match.
 */
export function suggestEnsName(att: Pick<RecoveryAttestation, "agentId" | "vault">, rows: AgentRow[]): string | undefined {
  const byVault = att.vault
    ? rows.find((r) => r.treasuryAddress?.toLowerCase() === att.vault?.toLowerCase() && r.ensName)
    : undefined;
  const byId = rows.find((r) => r.agentId === att.agentId && r.ensName);
  return byVault?.ensName || byId?.ensName;
}

/** Name carried on the document, if any. Issuer ENS is Continuum's name, not the agent's. */
export function ensNameOnDocument(att: RecoveryAttestation): string | undefined {
  const extra = att as RecoveryAttestation & { ensName?: unknown; agentEnsName?: unknown };
  for (const value of [extra.ensName, extra.agentEnsName]) {
    if (typeof value === "string" && value.trim().toLowerCase().endsWith(".eth")) return value.trim();
  }
  return undefined;
}

export interface EnsSuggestion {
  ensName?: string;
  /** Host the list was fetched from. Always set when a fetch was attempted. */
  host: string;
  note: string;
}

/**
 * Fetch Continuum's agent list and suggest a name. Records the host on `log`
 * before the request, so a failed fetch is still listed. The page calls this
 * only when the user asks for a suggestion.
 */
export async function fetchEnsSuggestion(
  att: Pick<RecoveryAttestation, "agentId" | "vault">,
  fetchJson: (url: string) => Promise<unknown>,
  apiOrigin: string,
  log: HostLog,
): Promise<EnsSuggestion> {
  const host = hostOf(apiOrigin);
  log.note(host);
  const url = `${apiOrigin.replace(/\/$/, "")}/api/agents`;
  try {
    const raw = await fetchJson(url);
    const rows = Array.isArray(raw) ? (raw as AgentRow[]) : [];
    const ensName = suggestEnsName(att, rows);
    if (ensName) return { ensName, host, note: `suggested ${ensName} from ${host}` };
    return { host, note: `${host} listed no ENS name for this vault or agent id` };
  } catch (err) {
    return { host, note: `agent list could not be read from ${host}: ${(err as Error).message}` };
  }
}

/**
 * What a Suggest click writes. A returned name fills the box, even if the user
 * had typed or cleared one. A failed suggestion leaves the box as it is.
 */
export function applySuggestion(current: string, suggestion: { ensName?: string; note: string }): { name: string; note: string; filled: boolean } {
  if (suggestion.ensName) return { name: suggestion.ensName, note: suggestion.note, filled: true };
  return { name: current, note: suggestion.note, filled: false };
}

/** A name the page may use. Empty or non-ENS input is treated as absent. */
export function normaliseEnsInput(value: string | undefined): string | undefined {
  const v = value?.trim();
  if (!v) return undefined;
  return v;
}

export interface VaultResolution {
  address?: string;
  /** Shown next to the chain checks. */
  note: string;
  /** True when the address came from the rotation transaction, not the document. */
  fromRotation: boolean;
}

/**
 * Vault the chain checks should read. The document's field wins. When it is
 * absent, the caller may supply the address read from the rotation transaction.
 */
export function resolveVault(att: RecoveryAttestation, fromRotation?: string): VaultResolution {
  if (att.vault && isAddress(att.vault)) {
    return { address: att.vault, note: `vault ${att.vault} is named on the document`, fromRotation: false };
  }
  if (fromRotation && isAddress(fromRotation)) {
    return {
      address: fromRotation,
      note: `vault taken from the rotation transaction: ${fromRotation}`,
      fromRotation: true,
    };
  }
  return {
    note: "this attestation has no vault field, and the rotation transaction did not yield one",
    fromRotation: false,
  };
}

/** Contract the rotation transaction was sent to, from a mirror contract result. */
export function vaultFromContractResult(result: { to?: string | null }): string | undefined {
  const to = result.to?.trim();
  return to && isAddress(to) ? to : undefined;
}

export interface RunCheckOptions {
  att: RecoveryAttestation;
  /** Where the document came from, for the document step's "what it read". */
  source: { kind: "api"; url: string } | { kind: "paste" };
  /**
   * ENS name the user entered. The only name used for the guardian record and
   * the identity check. Not looked up from Continuum's API here.
   */
  ensName?: string;
  /** Injected so unit tests never touch the network. */
  readEns?: typeof resolveEnsLive;
  readTopic?: typeof getTopicMessage;
  /** Vault guardian() on Hedera, for the document's vault. Injected in tests. */
  readVaultGuardian?: (vault: string) => Promise<string>;
  /**
   * Vault HBAR balance snapshot in tinybars at a consensus-time bound, from the mirror.
   * Injected in tests. When omitted, the public mirror is read.
   */
  readBalanceSnapshot?: (vault: string, movement: string) => Promise<BalanceSnapshot>;
  /** Current vault balance, shown as information when no usable snapshot exists. */
  readBalanceCurrent?: (vault: string) => Promise<bigint>;
  /**
   * Receipt logs of the document's ENS update transaction on Sepolia. Injected in
   * tests. When omitted, the public Sepolia RPC is read.
   */
  readEnsUpdateLogs?: (hash: string) => Promise<ReceiptLog[]>;
  /** The resolver a name uses now (Sepolia). */
  readEnsResolver?: (name: string) => Promise<string | null>;
  /** Mirror contract result, used only when the document has no vault. */
  readContractResult?: typeof getContractResult;
  verify?: typeof verifyRecovery;
  log?: HostLog;
}

const ENS_TEXT_KEYS = [
  ENS_KEYS.attestationSigner,
  ENS_KEYS.attestationTopic,
  ENS_KEYS.guardian,
  ENS_KEYS.treasury,
  ENS_KEYS.executionAccount,
  ENS_KEYS.credentialVersion,
] as const;

/**
 * Run every browser check. Network calls go only to the hosts recorded on `log`.
 * A step that cannot run is skipped with the reason. It is never marked passed.
 */
export async function runBrowserCheck(opts: RunCheckOptions): Promise<BrowserCheckResult> {
  const log = opts.log ?? createHostLog();
  const att = opts.att;
  const steps: CheckStep[] = [];
  const readEns = opts.readEns ?? resolveEnsLive;
  const readTopic = opts.readTopic ?? getTopicMessage;
  const readContractResult = opts.readContractResult ?? getContractResult;
  const readVaultGuardian = opts.readVaultGuardian ?? (async (vault: string) => {
    const client = createPublicClient({ chain: hederaTestnet, transport: http(HEDERA_RPC_URL) });
    const g = await client.readContract({ address: vault as Hex, abi: VAULT_ABI, functionName: "guardian" });
    return g as string;
  });
  const mirror: MirrorClient = { baseUrl: MIRROR_URL };
  const readBalanceSnapshot =
    opts.readBalanceSnapshot ?? ((vault: string, movement: string) => getBalanceSnapshot(vault, movement, { mirror }));
  const readBalanceCurrent = opts.readBalanceCurrent ?? ((vault: string) => getBalanceTinybars(vault, { mirror }));
  const readEnsUpdateLogs =
    opts.readEnsUpdateLogs ??
    (async (hash: string) => {
      const client = createPublicClient({ chain: sepolia, transport: http(SEPOLIA_RPC_URL) });
      const receipt = await client.getTransactionReceipt({ hash: hash as Hex });
      return receipt.logs.map((l) => ({ topics: l.topics as readonly string[], address: l.address }));
    });
  const readEnsResolver =
    opts.readEnsResolver ??
    (async (name: string) => {
      const client = createPublicClient({ chain: sepolia, transport: http(SEPOLIA_RPC_URL) });
      return client.getEnsResolver({ name: normalize(name) });
    });
  const verify = opts.verify ?? verifyRecovery;
  const ensName = normaliseEnsInput(opts.ensName);

  // 1. Document. The API is named here even when the user pasted JSON.
  if (opts.source.kind === "api") {
    log.note(hostOf(opts.source.url));
    steps.push(
      step(
        "document",
        "Document",
        "pass",
        `Fetched the document ${att.attestationId} from Continuum's API at ${opts.source.url}. Later steps do not ask that API to verify it.`,
        [hostOf(opts.source.url)],
      ),
    );
  } else {
    steps.push(
      step(
        "document",
        "Document",
        "pass",
        `You pasted ${att.attestationId}. Continuum's API was not used for the document.`,
        [],
      ),
    );
  }

  if (att.testResult === "failed") {
    steps.push(
      step(
        "document_result",
        "Recorded result",
        "fail",
        "The document itself records testResult failed. The checks below still re-read the chain. They do not treat the recorded result as proof.",
        [],
      ),
    );
  }

  // 2. Who signed it. The document is checked against its own signature first, without
  // ENS: a changed document, an unrecoverable signature or a signer other than the one the
  // document names fails whatever ENS does. ENS only says whether that signer is the one
  // Continuum publishes; if ENS cannot be read, only that comparison is left unchecked.
  let ensSigner: string | null = null;
  let ensTopicId: string | undefined;
  let ensTopicRecord: string | null = null;
  const ensHosts = [PUBLIC_HOSTS.sepoliaRpc];
  const oneLine = (err: unknown) => String((err as Error)?.message ?? err).split("\n")[0];
  log.note(PUBLIC_HOSTS.sepoliaRpc);
  if (!att.signature) {
    steps.push(step("signer", "Who signed it", "fail", "The document has no signature, so the signer was not recovered.", ensHosts));
  } else {
    let recovered: string | undefined;
    let documentFail: string | undefined;
    try {
      const recomputed = await evidenceDigest(att);
      if (recomputed.toLowerCase() !== att.evidenceHash.toLowerCase()) {
        documentFail = `Recomputed digest ${recomputed} does not match the document's evidence hash ${att.evidenceHash}: the document was changed after it was signed.`;
      } else {
        recovered = await recoverMessageAddress({
          message: { raw: att.evidenceHash as Hex },
          signature: att.signature as Hex,
        });
        if (recovered.toLowerCase() !== att.issuer.signer.toLowerCase()) {
          documentFail = `Recovered ${recovered} from the signature, but the document names ${att.issuer.signer} as its signer.`;
        }
      }
    } catch (err) {
      documentFail = `The signature could not be recovered from the document: ${oneLine(err)}.`;
    }
    if (documentFail || !recovered) {
      steps.push(step("signer", "Who signed it", "fail", documentFail ?? "The signature could not be recovered.", []));
    } else {
      let ens: Awaited<ReturnType<typeof readEns>> | undefined;
      let ensError: string | undefined;
      try {
        ens = await readEns(CONTINUUM_ENS, { textKeys: ENS_TEXT_KEYS });
      } catch (err) {
        ensError = oneLine(err);
      }
      if (!ens) {
        steps.push(
          step(
            "signer",
            "Who signed it",
            "skipped",
            `The document matches its signature (recovered ${recovered}, the signer it names), but ${CONTINUUM_ENS} could not be read to confirm that is Continuum's published signer (${ensError}).`,
            ensHosts,
          ),
        );
      } else {
        const signerRec = recordRead(ens, ENS_KEYS.attestationSigner);
        ensSigner = signerRec.value;
        const topicRec = recordRead(ens, ENS_KEYS.attestationTopic);
        const topicRecord = topicRec.value;
        ensTopicRecord = topicRecord;
        const topic = topicIdFromEns(topicRecord, topicRec.readError);
        ensTopicId = topic.id;
        const topicNote = topic.id ? `Topic record ${topicRecord} is ${topic.id}.` : topic.reason ?? "No topic record.";
        if (!ensSigner) {
          const signerNote = signerRec.readError
            ? `${ENS_KEYS.attestationSigner} on ${CONTINUUM_ENS} could not be read (${signerRec.readError})`
            : `${ENS_KEYS.attestationSigner} on ${CONTINUUM_ENS} is not set`;
          steps.push(
            step(
              "signer",
              "Who signed it",
              "skipped",
              `The document matches its signature (recovered ${recovered}, the signer it names), but ${signerNote}, so it is not confirmed as Continuum's published signer. ${topicNote}`,
              ensHosts,
            ),
          );
        } else {
          const match = signerMatches({ recovered, claimed: att.issuer.signer, ensSigner });
          steps.push(
            step(
              "signer",
              "Who signed it",
              match.passed ? "pass" : "fail",
              `Read ${ENS_KEYS.attestationSigner} and ${ENS_KEYS.attestationTopic} from ${CONTINUUM_ENS} via ${PUBLIC_HOSTS.sepoliaRpc}. Recomputed the signed digest with Continuum's signing code and recovered ${recovered}. ${match.detail}. ${topicNote}`,
              ensHosts,
            ),
          );
        }
        if (!ensTopicId && topic.reason && !topicRecord) {
          // A missing record is a note. A record that is present but not hedera:testnet:0.0.N
          // fails the anchor step below.
          steps.push(step("ens_topic", "ENS topic record", "skipped", topic.reason, ensHosts));
        }
      }
    }
  }

  // 3. Anchor. Public mirror node, compared with the same tx map the publisher writes.
  log.note(PUBLIC_HOSTS.mirror);
  if (!att.hcsReference) {
    const current = !predatesRefusedCallField(att);
    steps.push(
      step(
        "anchor",
        "Anchor",
        current ? "fail" : "skipped",
        current
          ? "This document was issued after the refused-call field and has no HCS reference, so the anchor cannot be read."
          : NO_HCS_REFERENCE_NOTE,
        [],
      ),
    );
  } else if (hcsReferenceProblem(att.hcsReference)) {
    // The reference is not covered by the signature, so its shape is checked here: a
    // malformed one is a failure of the document, never a read problem.
    steps.push(
      step(
        "anchor",
        "Anchor",
        "fail",
        `The document's HCS reference is malformed: ${hcsReferenceProblem(att.hcsReference)}, so it does not name an anchored message.`,
        [],
      ),
    );
  } else if (!ensTopicId) {
    // A topic record that is present but not hedera:testnet:0.0.N is a failure; only a
    // missing record is a note, and then the anchor cannot be compared.
    const wrong = ensTopicRecord !== null;
    steps.push(
      step(
        "anchor",
        "Anchor",
        wrong ? "fail" : "skipped",
        wrong
          ? `${ENS_KEYS.attestationTopic} on ${CONTINUUM_ENS} is ${ensTopicRecord}, which is not hedera:testnet:0.0.N, so the anchored message cannot be compared to it.`
          : "The ENS topic record was not read, so the anchored message cannot be compared to it.",
        wrong ? ensHosts : [],
      ),
    );
  } else if (att.hcsReference.topicId !== ensTopicId) {
    steps.push(
      step(
        "anchor",
        "Anchor",
        "fail",
        `The document points at topic ${att.hcsReference.topicId}, but ${ENS_KEYS.attestationTopic} on ${CONTINUUM_ENS} is ${ensTopicId}. The message was not fetched.`,
        ensHosts,
      ),
    );
  } else {
    try {
      const msg = await readTopic(att.hcsReference.topicId, att.hcsReference.sequenceNumber, { mirror });
      const decoded = decodeHcsBody(msg.message);
      if (!decoded.ok) {
        steps.push(
          step(
            "anchor",
            "Anchor",
            "fail",
            `Read topic ${att.hcsReference.topicId} sequence ${att.hcsReference.sequenceNumber} from ${PUBLIC_HOSTS.mirror}. ${decoded.reason}`,
            [PUBLIC_HOSTS.mirror],
          ),
        );
      } else {
        const anchor = checkAnchor({
          topicId: att.hcsReference.topicId,
          sequenceNumber: att.hcsReference.sequenceNumber,
          ensTopicId,
          message: msg,
          decoded: decoded.body,
          att,
        });
        steps.push(
          step(
            "anchor",
            "Anchor",
            anchor.passed ? "pass" : "fail",
            `Read topic ${msg.topic_id} sequence ${msg.sequence_number} (consensus ${msg.consensus_timestamp}) from ${PUBLIC_HOSTS.mirror}. ${anchor.detail}`,
            [PUBLIC_HOSTS.mirror],
          ),
        );
      }
    } catch (err) {
      // The mirror node not answering (network error, 429, 5xx) leaves the anchor unchecked.
      // Any other 4xx (no message at that topic and sequence, a rejected id) is a failure.
      const message = String((err as Error)?.message ?? err).split("\n")[0];
      const status = Number(/^mirror node (\d{3})\b/.exec(message)?.[1] ?? NaN);
      const missing = status >= 400 && status < 500 && status !== 429;
      steps.push(
        step(
          "anchor",
          "Anchor",
          missing ? "fail" : "skipped",
          missing
            ? `${PUBLIC_HOSTS.mirror} answered ${status} for topic ${att.hcsReference.topicId} sequence ${att.hcsReference.sequenceNumber}, so the anchor the document names does not exist.`
            : `Could not read topic ${att.hcsReference.topicId} sequence ${att.hcsReference.sequenceNumber} from ${PUBLIC_HOSTS.mirror} (${message.slice(0, 200)}), so the anchor was not checked.`,
          [PUBLIC_HOSTS.mirror],
        ),
      );
    }
  }

  // 4. Chain evidence. The recovery verifier, with public URLs.
  // The ENS name is only the one the caller passed. The vault is the document's,
  // or the contract the rotation transaction was sent to.
  let fromRotation: string | undefined;
  let rotationReadFailed = false;
  if (!att.vault) {
    const rotation = att.replacementTransaction ?? att.revocationTransaction;
    if (rotation) {
      log.note(PUBLIC_HOSTS.mirror);
      try {
        const res = await readContractResult(txIdOf(rotation), { mirror });
        fromRotation = vaultFromContractResult(res);
        if (!fromRotation) rotationReadFailed = true;
      } catch {
        rotationReadFailed = true;
      }
    } else {
      rotationReadFailed = true;
    }
  }
  const vault = resolveVault(att, fromRotation);
  const attForChain = vault.address ? { ...att, vault: vault.address as RecoveryAttestation["vault"] } : att;
  const plan = planChainChecks(attForChain, ensName);
  const chainHosts = [PUBLIC_HOSTS.mirror, PUBLIC_HOSTS.hederaRpc, PUBLIC_HOSTS.sepoliaRpc];
  const verdictNote = !vault.address
    ? "from the document only, not re-checked"
    : undefined;

  // The permitted payment's consensus time is the attestation's last recorded vault
  // movement; the balance snapshot is only meaningful at or after it.
  const movementTs = async (): Promise<string | undefined> => {
    const ref = att.verificationTransaction;
    if (!ref) return undefined;
    try {
      const res = await readContractResult(txIdOf(ref), { mirror });
      return res.timestamp;
    } catch {
      return undefined;
    }
  };
  const balanceDeps: BalanceDeps = {
    movement: movementTs,
    snapshot: readBalanceSnapshot,
    current: readBalanceCurrent,
  };

  if (!plan.input) {
    for (const skip of plan.skipped) {
      const reason = vault.fromRotation && skip.reason.includes("no vault")
        ? vault.note
        : rotationReadFailed && skip.reason.includes("no vault")
          ? `${skip.reason} The rotation transaction was read on ${PUBLIC_HOSTS.mirror} and did not yield a vault. Verdict: from the document only, not re-checked.`
          : skip.reason;
      steps.push(step(skip.name, chainTitle(skip.name), "skipped", reason, rotationReadFailed ? [PUBLIC_HOSTS.mirror] : []));
    }
    steps.push(await balanceAfterStep(att, vault.address, balanceDeps, log));
  } else {
    log.note(PUBLIC_HOSTS.hederaRpc);
    let guardian = "";
    // Name problems (moved, not tied, unreadable) only skip identity_continuity, with the
    // reason. The name is a visitor's input: a wrong or unreachable name never fails a proof.
    let nameIssue = "";
    let tieDetail = "";
    // The guardian is checked against guardian() of the document's own vault, with or without
    // a name. A recorded guardian that differs from the vault's fails. A guardian that could
    // not be established (read error, nothing recorded) leaves the step skipped, with the reason.
    let guardianMismatch = "";
    let guardianUnknown = "";
    let guardianNote = "";
    const firstLineOf = (err: unknown) => String((err as Error)?.message ?? err).split("\n")[0];
    const checkGuardian = async (recorded: string | undefined) => {
      const suffix = tieDetail ? `. ${tieDetail}` : "";
      if (!recorded) {
        guardianUnknown = `no guardian is recorded for this attestation, so the rotation's signer was not checked${suffix}`;
        return;
      }
      let onChain: string;
      try {
        onChain = await readVaultGuardian(vault.address!);
      } catch (err) {
        guardianUnknown = `vault.guardian() of ${vault.address} could not be read (${firstLineOf(err)}), so the rotation's signer was not checked${suffix}`;
        return;
      }
      const match = guardianMatchesVault(recorded, onChain);
      if (match.ok) {
        guardian = recorded;
        guardianNote = `${match.detail}${suffix}`;
      } else {
        guardianMismatch = `${match.detail}${suffix}`;
      }
    };
    const fromDocument = recordedGuardian(att);
    let ensGuardian: string | undefined;
    if (ensName) {
      // A typed or linked name is a visitor's input, and anyone can point their own name's
      // records at this vault. The name is used only if the document's own ENS update
      // transaction wrote records for it; otherwise identity is not checked against it, and
      // its records (guardian included) are never used.
      const ref = att.ensUpdateTransaction;
      let belongs = false;
      if (!ref) {
        nameIssue = `${ensName} was not checked: the document has no ENS update transaction, so nothing ties this name to the attestation`;
      } else {
        log.note(PUBLIC_HOSTS.sepoliaRpc);
        try {
          const logs = await readEnsUpdateLogs(txIdOf(ref));
          belongs = ensUpdateTouchedName(ensName, logs) || ensUpdateTouchedName(ensName, logs, await readEnsResolver(ensName));
          if (!belongs) {
            nameIssue = `${ensName} was not checked: the document's ENS update transaction wrote no record for this name, so it is not the name this attestation updated`;
          }
        } catch (err) {
          nameIssue = `${ensName} was not checked: the document's ENS update transaction or the name's resolver could not be read (${firstLineOf(err)}), so whether this is the attestation's name cannot be decided`;
        }
      }
      if (belongs) {
        try {
          const agentEns = await readEns(ensName, { textKeys: [ENS_KEYS.guardian, ENS_KEYS.treasury] });
          const treasuryRead = recordRead(agentEns, ENS_KEYS.treasury);
          const treasury = nameTreasuryTie(treasuryRead.value, vault.address, treasuryRead.readError);
          tieDetail = `${ensName}: ${treasury.detail}`;
          if (treasury.tied) {
            // The name's own guardian record counts only while the name points at this vault.
            const guardianRead = recordRead(agentEns, ENS_KEYS.guardian);
            ensGuardian = guardianRead.value ?? undefined;
            if (!guardianRead.value && guardianRead.readError) {
              tieDetail = `${tieDetail}. continuum.guardian could not be read (${guardianRead.readError})`;
            }
          } else if (treasury.moved) {
            // The attestation updated this name and it now points at another vault: a move.
            nameIssue = tieDetail;
          } else {
            nameIssue = `${ensName}: the name is not tied to this vault: ${treasury.detail}`;
          }
        } catch (err) {
          nameIssue = `could not read ${ensName}: ${firstLineOf(err)}`;
        }
      }
      if (nameIssue) tieDetail = nameIssue;
    }
    await checkGuardian(fromDocument ?? ensGuardian);
    const endpoints: VerifierEndpoints = {
      hederaRpcUrl: HEDERA_RPC_URL,
      sepoliaRpcUrl: SEPOLIA_RPC_URL,
      mirror,
      guardianAddress: guardian,
    };
    let ran: RanCheck[] = [];
    let verifyError: string | undefined;
    try {
      const result = await verify(plan.input, endpoints);
      ran = result.checks;
    } catch (err) {
      verifyError = (err as Error).message;
    }
    const wanted = new Set<string>([
      "rotation_by_guardian",
      "attack_refused",
      "old_authority_rejected",
      "permitted_payment",
      "treasury_reconciliation",
      "identity_continuity",
    ]);
    // Also surface executor / version / asset checks the verifier already ran. They are
    // part of "re-run the recovery verifier", and a failure must not be hidden.
    for (const extra of ["previous_executor_revoked", "rotation_event", "executor_is_replacement", "credential_version_advanced", "treasury_assets_retained"]) {
      if (ran.some((c) => c.name === extra)) wanted.add(extra);
    }
    const skipByName = new Map(plan.skipped.map((s) => [s.name, s.reason]));
    for (const name of wanted) {
      const found = ran.find((c) => c.name === name);
      const planned = skipByName.get(name);
      if (verifyError && !found) {
        // The verifier stopped (usually a public RPC or mirror read failed). The signed
        // document is checked above on its own; these chain checks simply did not run.
        steps.push(
          step(name, chainTitle(name), "skipped", `Verifier did not finish, so this was not checked: ${verifyError.split("\n")[0]}`, chainHosts),
        );
        continue;
      }
      const rendered = chainStep(name, chainTitle(name), found, planned, chainHosts);
      // The verifier reports a failed ENS read as a failed identity check. Here a read
      // error is not evidence against the document, so it is shown as not checked.
      if (name === "identity_continuity" && rendered.status === "fail" && /^ENS continuity check failed: /.test(found?.detail ?? "")) {
        rendered.status = "skipped";
        rendered.read = `The ENS records could not be read, so identity was not checked: ${(found?.detail ?? "").replace(/^ENS continuity check failed: /, "").split("\n")[0]}`;
      }
      if (name === "identity_continuity" && nameIssue) {
        rendered.status = "skipped";
        rendered.read = nameIssue;
        rendered.hosts = ensHosts;
      } else if (name === "rotation_by_guardian" && guardianMismatch && !planned) {
        // A real mismatch fails even though the verifier skipped the step: it was given no
        // guardian precisely because the recorded one did not match the vault.
        rendered.status = "fail";
        rendered.read = guardianMismatch;
      } else if (name === "rotation_by_guardian" && !guardian && guardianUnknown && !planned) {
        rendered.status = "skipped";
        rendered.read = guardianUnknown;
      } else if (name === "rotation_by_guardian" && guardianNote) {
        rendered.read = `${guardianNote}. ${rendered.read}`;
      }
      if (name === "identity_continuity" && ensName && rendered.status === "pass") {
        rendered.read = `ENS name entered: ${ensName}. ${tieDetail}. ${rendered.read}`;
      }
      if (vault.fromRotation && rendered.status !== "skipped") {
        rendered.read = `${vault.note}. ${rendered.read}`;
      }
      steps.push(rendered);
    }
    if (!att.ensUpdateTransaction) {
      steps.push(
        step(
          "ens_update_tx",
          "ENS update transaction",
          "skipped",
          "The document has no ENS update transaction, so that transaction was not re-read. The identity check above still reads the live records.",
          [],
        ),
      );
    }
    steps.push(await balanceAfterStep(att, vault.address, balanceDeps, log));
  }

  return summarise(steps, log.hosts, att.attestationId, {
    verdictNote,
    vaultNote: vault.note,
    predates: predatesRefusedCallField(att),
  });
}

/**
 * Deps for the balance step. `movement` is the permitted payment's consensus time (the
 * attestation's last recorded vault movement); `snapshot` is the mirror's balance
 * snapshot at that bound; `current` is the current balance, shown as information when
 * no usable snapshot exists.
 */
export interface BalanceDeps {
  movement: () => Promise<string | undefined>;
  snapshot: (vault: string, movement: string) => Promise<BalanceSnapshot>;
  current: (vault: string) => Promise<bigint>;
}

/**
 * Compare the document's treasuryBalanceAfter with the mirror's balance snapshot of the
 * vault at the permitted payment's consensus time. The step passes only when the
 * snapshot's own timestamp is at or after that movement and the balance matches: after
 * that point the vault may legitimately move again, so any other outcome is labelled
 * checked by signature only, with the current balance shown as information.
 */
export async function balanceAfterStep(
  att: Pick<RecoveryAttestation, "treasuryBalanceAfter">,
  vault: string | undefined,
  deps: BalanceDeps,
  log: HostLog,
): Promise<CheckStep> {
  const claimed = att.treasuryBalanceAfter;
  if (!vault || !/^\d+$/.test(claimed)) {
    return step(
      "treasury_balance_after",
      "Treasury balance after",
      "skipped",
      "Checked by signature only. The document has no vault or no treasury balance to compare.",
      [],
    );
  }
  log.note(PUBLIC_HOSTS.mirror);
  const claimedUnits = BigInt(claimed);
  const movement = await deps.movement().catch(() => undefined);
  let gap: string | undefined;
  if (movement) {
    try {
      const snap = await deps.snapshot(vault, movement);
      if (timestampNanos(snap.timestamp) >= timestampNanos(movement)) {
        if (snap.balance === claimedUnits) {
          return step(
            "treasury_balance_after",
            "Treasury balance after",
            "pass",
            `The mirror's balance snapshot of vault ${vault} at ${snap.timestamp} (at or after the permitted payment at ${movement}) is ${snap.balance} tinybars, the same as treasuryBalanceAfter.`,
            [PUBLIC_HOSTS.mirror],
          );
        }
        gap = `the snapshot at ${snap.timestamp} is ${snap.balance} tinybars, and the vault may have moved after the permitted payment`;
      } else {
        gap = `the snapshot the mirror returned is at ${snap.timestamp}, before the permitted payment at ${movement}`;
      }
    } catch (err) {
      gap = `no balance snapshot at ${movement} could be read: ${(err as Error).message}`;
    }
  } else {
    gap = "the permitted payment's consensus time could not be read";
  }
  try {
    const current = await deps.current(vault);
    return step(
      "treasury_balance_after",
      "Treasury balance after",
      "skipped",
      `Checked by signature only. The mirror reports the current balance of vault ${vault} as ${current} tinybars; the document records ${claimedUnits} at issue, and ${gap}.`,
      [PUBLIC_HOSTS.mirror],
    );
  } catch (err) {
    return step(
      "treasury_balance_after",
      "Treasury balance after",
      "skipped",
      `Checked by signature only. The mirror balance of vault ${vault} could not be read: ${(err as Error).message}`,
      [PUBLIC_HOSTS.mirror],
    );
  }
}

function chainTitle(name: string): string {
  const titles: Record<string, string> = {
    rotation_by_guardian: "Rotation signed by the guardian",
    attack_refused: "Leaked key's withdrawal refused",
    old_authority_rejected: "Retired key refused after rotation",
    permitted_payment: "New key's permitted payment",
    treasury_reconciliation: "Nothing else moved in between",
    identity_continuity: "ENS records updated",
    previous_executor_revoked: "Previous executor revoked",
    rotation_event: "Rotation event",
    executor_is_replacement: "Executor is the replacement",
    credential_version_advanced: "Credential version advanced",
    treasury_assets_retained: "Swap output retained",
    ens_update_tx: "ENS update transaction",
  };
  return titles[name] ?? name;
}

/** A TxRef the page can show. Absent fields stay absent. */
export function txLabel(ref: TxRef | undefined): string {
  if (!ref) return "(none)";
  return txIdOf(ref);
}
