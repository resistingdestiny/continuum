/**
 * Browser-side attestation check. Every step runs in the page: Continuum's API is
 * used only to fetch the document (or the user pastes it). The signed digest, the
 * HCS comparison and the recovery checks are the same functions the server uses.
 *
 * This module never reads process.env and never signs or sends a transaction.
 */
import { isAddress, recoverMessageAddress, type Hex } from "viem";
import { ENS_KEYS } from "@continuum/shared/ens-records";
import type { RecoveryAttestation, TxRef } from "@continuum/shared/schemas";
import { compareAnchoredTxs, txIdOf } from "@continuum/recovery/boundaries";
import { evidenceDigest } from "@continuum/recovery/digest";
import { getTopicMessage, vaultFromRotationTx, type MirrorClient } from "@continuum/recovery/mirror";
import { verifyRecovery, type VerifierEndpoints } from "@continuum/recovery/verify";
import { resolveEnsLive, recordOf } from "./ens";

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

/** Topic id from an ENS record. Accepts `0.0.x` or `hedera:testnet:0.0.x`. */
export function topicIdFromEns(record: string | null | undefined): { id?: string; reason?: string } {
  if (!record) return { reason: "continuum.attestation-topic is unset on continuum-security.eth" };
  const id = record.startsWith("hedera:testnet:") ? record.slice("hedera:testnet:".length) : record;
  if (!/^\d+\.\d+\.\d+$/.test(id)) {
    return { reason: `continuum.attestation-topic is ${record}, which is not a Hedera testnet topic id` };
  }
  if (record !== id && !record.startsWith("hedera:testnet:")) {
    return { reason: `continuum.attestation-topic is ${record}, which does not name Hedera testnet` };
  }
  return { id };
}

export interface SignerCheckInput {
  recovered: string;
  claimed: string;
  ensSigner: string | null;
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
export function checkAnchor(args: {
  topicId: string;
  ensTopicId: string;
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
  >;
}): AnchorCheck {
  if (args.topicId !== args.ensTopicId) {
    return { passed: false, detail: `message topic ${args.topicId} is not the ENS topic ${args.ensTopicId}` };
  }
  const idOk = args.decoded.attestationId === args.att.attestationId;
  const hashOk = args.decoded.evidenceHash === args.att.evidenceHash;
  const txs = compareAnchoredTxs(args.decoded.txs, args.att);
  const passed = idOk && hashOk && txs.passed;
  return {
    passed,
    detail: passed
      ? `topic ${args.topicId} carries attestation ${args.att.attestationId} and hash ${args.att.evidenceHash}; ${txs.detail}`
      : [
          idOk ? "id matches" : `id ${String(args.decoded.attestationId)} != ${args.att.attestationId}`,
          hashOk ? "hash matches" : `hash ${String(args.decoded.evidenceHash)} != ${args.att.evidenceHash}`,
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
 * When the document names no vault, pass the one already read from the rotation transaction.
 */
export function planChainChecks(
  att: RecoveryAttestation,
  ensName: string | undefined,
  vaultFromRotation?: string,
): ChainPlan {
  const skipped: { name: string; reason: string }[] = [];
  const lack = (name: string, reason: string) => skipped.push({ name, reason });
  const vault = att.vault ?? vaultFromRotation;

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
  if (!att.attackTransaction) lack("attack_refused", "no attack transaction in the document (attestations issued before this field omit it)");
  if (!att.rejectedOldAuthorityTransaction) lack("old_authority_rejected", "no rejected-old-authority transaction in the document");
  if (!att.verificationTransaction) lack("permitted_payment", "no permitted payment transaction in the document");
  if (!rotation || !att.verificationTransaction) {
    lack("treasury_reconciliation", "the reconciliation window needs both the rotation and the permitted payment");
  }
  if (!ensName) {
    lack("identity_continuity", "no ENS name for this agent: the document does not carry one, and the agent list did not match the vault");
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

/** A chain check the verifier ran, rewritten as a browser step. Failed stays failed. */
export function chainStep(
  name: string,
  title: string,
  ran: { passed: boolean; detail: string } | undefined,
  plannedSkip: string | undefined,
  hosts: string[],
): CheckStep {
  if (plannedSkip && !ran) {
    return step(name, title, "skipped", plannedSkip, []);
  }
  if (!ran) {
    return step(name, title, "skipped", "the verifier did not return this check", hosts);
  }
  return step(name, title, ran.passed ? "pass" : "fail", ran.detail, hosts);
}

export function summarise(steps: CheckStep[], hosts: string[], attestationId: string): BrowserCheckResult {
  const passed = steps.filter((s) => s.status === "pass").length;
  const failed = steps.filter((s) => s.status === "fail").length;
  const skipped = steps.filter((s) => s.status === "skipped").length;
  return { attestationId, steps, hosts, passed, failed, skipped, ran: passed + failed };
}

interface AgentRow {
  agentId?: string;
  ensName?: string;
  treasuryAddress?: string;
}

/** Find the protected agent's ENS name. The attestation itself does not carry it. */
export async function lookupAgentEns(
  att: RecoveryAttestation,
  fetchJson: (url: string) => Promise<unknown>,
  apiOrigin: string,
  log: HostLog,
): Promise<{ ensName?: string; note: string; host: string }> {
  const host = hostOf(apiOrigin);
  log.note(host);
  try {
    const raw = await fetchJson(`${apiOrigin}/api/agents`);
    const rows = Array.isArray(raw) ? (raw as AgentRow[]) : [];
    const byVault = att.vault
      ? rows.find((r) => r.treasuryAddress?.toLowerCase() === att.vault?.toLowerCase())
      : undefined;
    const byId = rows.find((r) => r.agentId === att.agentId && r.ensName);
    const found = byVault?.ensName || byId?.ensName;
    if (found) return { ensName: found, note: `agent list names ${found}`, host };
    return { note: "agent list has no ENS name for this vault or agent id", host };
  } catch (err) {
    return { note: `agent list could not be read: ${(err as Error).message}`, host };
  }
}

export interface RunCheckOptions {
  att: RecoveryAttestation;
  /** Where the document came from, for the document step's "what it read". */
  source: { kind: "api"; url: string } | { kind: "paste" };
  apiOrigin?: string;
  fetchJson?: (url: string) => Promise<unknown>;
  /** Injected so unit tests never touch the network. */
  readEns?: typeof resolveEnsLive;
  readTopic?: typeof getTopicMessage;
  verify?: typeof verifyRecovery;
  log?: HostLog;
}

const ENS_TEXT_KEYS = [
  ENS_KEYS.attestationSigner,
  ENS_KEYS.attestationTopic,
  ENS_KEYS.guardian,
  ENS_KEYS.executionAccount,
  ENS_KEYS.credentialVersion,
] as const;

async function defaultFetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

/**
 * Run every browser check. Network calls go only to the hosts recorded on `log`.
 * A step that cannot run is skipped with the reason. It is never marked passed.
 */
export async function runBrowserCheck(opts: RunCheckOptions): Promise<BrowserCheckResult> {
  const log = opts.log ?? createHostLog();
  const att = opts.att;
  const steps: CheckStep[] = [];
  const apiOrigin = opts.apiOrigin ?? PUBLIC_API_ORIGIN;
  const fetchJson = opts.fetchJson ?? defaultFetchJson;
  const readEns = opts.readEns ?? resolveEnsLive;
  const readTopic = opts.readTopic ?? getTopicMessage;
  const verify = opts.verify ?? verifyRecovery;

  // 1. Document. The API is named here even when the user pasted JSON.
  if (opts.source.kind === "api") {
    log.note(hostOf(opts.source.url));
    steps.push(
      step(
        "document",
        "Document",
        "pass",
        `Fetched ${att.attestationId} from Continuum's API at ${opts.source.url}. This is the only step that trusts that server, and only for the document itself.`,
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

  // 2. Who signed it. ENS from the browser, digest from the same code the attester uses.
  let ensSigner: string | null = null;
  let ensTopicId: string | undefined;
  const ensHosts = [PUBLIC_HOSTS.sepoliaRpc];
  log.note(PUBLIC_HOSTS.sepoliaRpc);
  try {
    if (!att.signature) throw new Error("the document has no signature");
    const ens = await readEns(CONTINUUM_ENS, { textKeys: ENS_TEXT_KEYS });
    ensSigner = recordOf(ens, ENS_KEYS.attestationSigner);
    const topicRecord = recordOf(ens, ENS_KEYS.attestationTopic);
    const topic = topicIdFromEns(topicRecord);
    ensTopicId = topic.id;
    const recomputed = await evidenceDigest(att);
    if (recomputed !== att.evidenceHash.toLowerCase() && recomputed !== att.evidenceHash) {
      steps.push(
        step(
          "signer",
          "Who signed it",
          "fail",
          `Recomputed digest ${recomputed} does not match the document's evidence hash ${att.evidenceHash}, so the signature was not checked. ENS ${CONTINUUM_ENS} via ${PUBLIC_HOSTS.sepoliaRpc}: signer ${ensSigner ?? "(unset)"}, topic ${topicRecord ?? "(unset)"}.`,
          ensHosts,
        ),
      );
    } else {
      const recovered = await recoverMessageAddress({
        message: { raw: att.evidenceHash as Hex },
        signature: att.signature as Hex,
      });
      const match = signerMatches({ recovered, claimed: att.issuer.signer, ensSigner });
      const topicNote = topic.id
        ? `Topic record ${topicRecord} is ${topic.id}.`
        : topic.reason ?? "No topic record.";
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
    if (!ensTopicId && topic.reason) {
      steps.push(step("ens_topic", "ENS topic record", "fail", topic.reason, ensHosts));
    }
  } catch (err) {
    steps.push(
      step(
        "signer",
        "Who signed it",
        "fail",
        `Could not check the signer: ${(err as Error).message}`,
        ensHosts,
      ),
    );
  }

  // 3. Anchor. Public mirror node, compared with the same tx map the publisher writes.
  const mirror: MirrorClient = { baseUrl: MIRROR_URL };
  log.note(PUBLIC_HOSTS.mirror);
  if (!att.hcsReference) {
    steps.push(
      step(
        "anchor",
        "Anchor",
        "skipped",
        "This attestation has no HCS reference, so there is no topic and sequence to read.",
        [],
      ),
    );
  } else if (!ensTopicId) {
    steps.push(
      step(
        "anchor",
        "Anchor",
        "skipped",
        "The ENS topic record was not read, so the anchored message cannot be compared to it.",
        [],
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
          ensTopicId,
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
      steps.push(
        step(
          "anchor",
          "Anchor",
          "fail",
          `Could not read topic ${att.hcsReference.topicId} sequence ${att.hcsReference.sequenceNumber} from ${PUBLIC_HOSTS.mirror}: ${(err as Error).message}`,
          [PUBLIC_HOSTS.mirror],
        ),
      );
    }
  }

  // 4. Chain evidence. The recovery verifier, with public URLs and the guardian from ENS.
  const agent = await lookupAgentEns(att, fetchJson, apiOrigin, log);
  let vaultFromRotation: string | undefined;
  if (!att.vault) {
    const rotation = att.replacementTransaction ?? att.revocationTransaction;
    if (rotation) {
      try {
        vaultFromRotation = await vaultFromRotationTx(txIdOf(rotation), { mirror });
      } catch {
        vaultFromRotation = undefined;
      }
    }
  }
  const plan = planChainChecks(att, agent.ensName, vaultFromRotation);
  const chainHosts = [PUBLIC_HOSTS.mirror, PUBLIC_HOSTS.hederaRpc, PUBLIC_HOSTS.sepoliaRpc];

  if (!plan.input) {
    for (const skip of plan.skipped) {
      steps.push(step(skip.name, chainTitle(skip.name), "skipped", skip.reason, []));
    }
  } else {
    log.note(PUBLIC_HOSTS.hederaRpc);
    let guardian = "";
    let guardianNote = "no guardian record";
    if (agent.ensName) {
      try {
        const agentEns = await readEns(agent.ensName, { textKeys: [ENS_KEYS.guardian] });
        const g = recordOf(agentEns, ENS_KEYS.guardian);
        if (g && isAddress(g)) {
          guardian = g;
          guardianNote = `${ENS_KEYS.guardian} on ${agent.ensName} is ${g}`;
        } else {
          guardianNote = `${ENS_KEYS.guardian} on ${agent.ensName} is ${g ?? "unset"}`;
        }
      } catch (err) {
        guardianNote = `could not read ${ENS_KEYS.guardian} on ${agent.ensName}: ${(err as Error).message}`;
      }
    }
    const endpoints: VerifierEndpoints = {
      hederaRpcUrl: HEDERA_RPC_URL,
      sepoliaRpcUrl: SEPOLIA_RPC_URL,
      mirror,
      guardianAddress: guardian,
    };
    let ran: { name: string; passed: boolean; detail: string }[] = [];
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
        steps.push(
          step(name, chainTitle(name), "fail", `Verifier did not finish: ${verifyError}`, chainHosts),
        );
        continue;
      }
      const rendered = chainStep(name, chainTitle(name), found, planned, chainHosts);
      if (name === "rotation_by_guardian" && rendered.status !== "skipped") {
        rendered.read = `${guardianNote}, read via ${PUBLIC_HOSTS.sepoliaRpc}. ${rendered.read}`;
      }
      if (name === "identity_continuity" && agent.ensName && rendered.status !== "skipped") {
        rendered.read = `${agent.note}. ${rendered.read}`;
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
  }

  return summarise(steps, log.hosts, att.attestationId);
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
