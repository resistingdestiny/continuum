/**
 * Attestation service: builds the evidence hash of a recovery attestation, signs it with
 * the Continuum attester key (EIP-191), publishes a compact reference to the HCS topic and
 * stores the full document. Verification recomputes everything independently and re-reads
 * the HCS message and every referenced transaction from the mirror node.
 */
import { privateKeyToAccount } from "viem/accounts";
import { createPublicClient, http, recoverMessageAddress, type Hex } from "viem";
import { sepolia } from "viem/chains";
import {
  env,
  hashscanTopicUrl,
  HEDERA_TESTNET,
  store,
  nowIso,
  type AttestationVerification,
  type RecoveryAttestation,
  type TxRef,
} from "@continuum/shared";
import type { AttestationService } from "@continuum/shared";
import {
  addressesEqual,
  compareAnchoredTxs,
  hederaEvidenceRefs,
  predatesRefusedCallField,
  REFUSED_CALL_SKIP_DETAIL,
  skippedCheck,
  withLegacyOutcome,
  txIdOf,
  type NamedCheck,
} from "./boundaries.ts";
import { evidenceDigest } from "./digest.ts";
import { publishTopicMessage } from "./hcs.ts";
import { getContractResult, getHederaTransaction, getTopicMessage, vaultFromRotationTx, type MirrorContractResult } from "./mirror.ts";

/** Mirror reads the paid verifier uses. Tests pass fakes; the service uses the public mirror. */
export interface AttestReads {
  contractResult(txHashOrId: string): Promise<MirrorContractResult>;
  hederaTransaction(txId: string): Promise<{ result: string }>;
  topicMessage(topicId: string, sequence: number): Promise<{ message: string; sequence_number: number; consensus_timestamp: string }>;
  vaultFromRotation(txHashOrId: string): Promise<string | undefined>;
  sepoliaReceipt?(hash: string): Promise<{ status: string }>;
}

const liveReads: AttestReads = {
  contractResult: (id) => getContractResult(id),
  hederaTransaction: (id) => getHederaTransaction(id),
  topicMessage: (topicId, sequence) => getTopicMessage(topicId, sequence),
  vaultFromRotation: (id) => vaultFromRotationTx(id),
};

const REQUIRED_LIMITATIONS = [
  "Controlled testnet exercise of a single compromise scenario, not a general security certification.",
  "Reflects the vault and identity configuration as of issuance; later changes are not covered.",
  "The response decision was LLM-assisted but bounded by a deterministic policy layer; the LLM never held keys.",
  "All evidence references are Hedera testnet and Sepolia transactions; nothing here attests mainnet behavior.",
];

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

type Draft = Omit<RecoveryAttestation, "evidenceHash" | "signature" | "hcsReference" | "issuer">;

function attesterAccount() {
  const pk = env.req("CONTINUUM_ATTESTER_PK") as Hex;
  return privateKeyToAccount(pk.startsWith("0x") ? pk : `0x${pk}`);
}

/** Canonical payload that is hashed and signed: everything except the hash itself, the signature and the HCS reference. */
/**
 * The attester address verify() trusts. Pinned from configuration (CONTINUUM_ATTESTER_ADDRESS, or
 * the address of CONTINUUM_ATTESTER_PK), never from the attestation document itself. The same
 * address is published on ENS as continuum.attestation-signer for outside verifiers.
 */
export function pinnedAttester(): string {
  const fixed = env.opt("CONTINUUM_ATTESTER_ADDRESS");
  return (fixed && /^0x[0-9a-fA-F]{40}$/.test(fixed) ? fixed : attesterAccount().address).toLowerCase();
}

/** Signature check: the recovered key must be the pinned attester, and the document must name it. */
export function signerCheck(recovered: string, claimed: string, pinned: string): { passed: boolean; detail: string } {
  const r = recovered.toLowerCase();
  const passed = r === pinned.toLowerCase() && claimed.toLowerCase() === pinned.toLowerCase();
  return {
    passed,
    detail: passed
      ? `recovered signer ${recovered} is the pinned attester`
      : `recovered signer ${recovered}, document names ${claimed}, pinned attester is ${pinned}`,
  };
}

/** Topic check: the HCS reference must point at Continuum's own attestation topic. */
export function topicCheck(topicId: string | undefined, pinned: string): { passed: boolean; detail: string } {
  const passed = !!topicId && topicId === pinned;
  return { passed, detail: passed ? `topic ${topicId} is the pinned attestation topic` : `topic ${topicId ?? "(none)"} is not the pinned topic ${pinned}` };
}

// hashablePayload lives in digest.ts so a browser verifier hashes the same bytes.

function compactHcsMessage(att: RecoveryAttestation, signature: string, evidenceHash: string): string {
  const msg = {
    v: 1,
    type: "continuum.recovery-attestation",
    attestationId: att.attestationId,
    agent: att.agentId,
    scenario: att.testScenario,
    result: att.testResult,
    evidenceHash,
    signature,
    txs: {
      rev: att.revocationTransaction.id,
      rot: att.replacementTransaction.id,
      pay: att.verificationTransaction.id,
      ...(att.rejectedOldAuthorityTransaction ? { rej: att.rejectedOldAuthorityTransaction.id } : {}),
      ...(att.ensUpdateTransaction ? { ens: att.ensUpdateTransaction.id } : {}),
      ...(att.attackTransaction ? { atk: att.attackTransaction.id } : {}),
    },
  };
  const json = JSON.stringify(msg);
  if (json.length > 1024) throw new Error(`compact attestation message is ${json.length} bytes, over the 1024 HCS limit`);
  return json;
}

async function checkTxRef(ref: TxRef, reads: AttestReads): Promise<{ passed: boolean; detail: string }> {
  try {
    const idOrHash = ref.evmHash ?? ref.id;
    if (ref.network === "sepolia") {
      if (!idOrHash.startsWith("0x")) return { passed: false, detail: `sepolia tx ${ref.id} has no evm hash` };
      const receipt = reads.sepoliaReceipt
        ? await reads.sepoliaReceipt(idOrHash)
        : await createPublicClient({ chain: sepolia, transport: http(env.sepoliaRpcUrl()) }).getTransactionReceipt({ hash: idOrHash as Hex });
      const result = receipt.status === "success" ? "SUCCESS" : "reverted";
      const ok = ref.status === "success" ? result === "SUCCESS" : ref.status === "reverted" ? result !== "SUCCESS" : true;
      return { passed: ok, detail: `sepolia receipt status=${receipt.status} for ${idOrHash} (claimed ${ref.status})` };
    }
    const result = idOrHash.startsWith("0x")
      ? (await reads.contractResult(idOrHash)).result
      : (await reads.hederaTransaction(idOrHash)).result;
    const expected = ref.status === "success" ? "SUCCESS" : ref.status === "reverted" ? "failure" : "any";
    const ok = expected === "SUCCESS" ? result === "SUCCESS" : expected === "failure" ? result !== "SUCCESS" : true;
    return {
      passed: ok,
      detail: `mirror node reports result=${result} for ${idOrHash} (claimed ${ref.status})`,
    };
  } catch (err) {
    return { passed: false, detail: `could not confirm ${ref.id} on its network: ${(err as Error).message}` };
  }
}

let attestReads: AttestReads = liveReads;

/** Tests pass fakes here. The service method itself keeps the shared one-argument signature. */
export function useAttestReads(reads: AttestReads | undefined): void {
  attestReads = reads ?? liveReads;
}

export const attestationService: AttestationService = {
  async issue(draft: Draft): Promise<RecoveryAttestation> {
    const signer = attesterAccount();
    const issuedAt = nowIso();
    const issuer = {
      ensName: env.opt("CONTINUUM_ENS_NAME") ?? "continuum (ens name pending)",
      signer: signer.address,
      hederaAccount: env.opt("CONTINUUM_ACCOUNT_ID"),
    };

    const limitations = [...new Set([...REQUIRED_LIMITATIONS, ...draft.limitations])];
    const base: RecoveryAttestation = {
      ...draft,
      issuer,
      issuedAt,
      expiresAt: new Date(Date.parse(issuedAt) + THIRTY_DAYS_MS).toISOString(),
      limitations,
      evidenceHash: "",
    };
    const evidenceHash = await evidenceDigest(base);
    const withHash: RecoveryAttestation = { ...base, evidenceHash };

    const signature = await signer.signMessage({ message: { raw: evidenceHash as Hex } });

    const topicId = env.req("CONTINUUM_HCS_TOPIC_ID");
    const message = compactHcsMessage(withHash, signature, evidenceHash);
    const publish = await publishTopicMessage(topicId, message);

    const attestation: RecoveryAttestation = {
      ...withHash,
      signature,
      hcsReference: {
        topicId,
        sequenceNumber: publish.sequenceNumber,
        consensusTimestamp: publish.consensusTimestamp,
        url: hashscanTopicUrl(topicId),
      },
    };
    store.put("attestation", attestation.attestationId, attestation, attestation.agentId);
    return attestation;
  },

  async verify(attestation: RecoveryAttestation): Promise<AttestationVerification & { outcome?: string }> {
    const reads = attestReads;
    const checks: NamedCheck[] = [];
    const push = (name: string, passed: boolean, detail: string) => checks.push({ name, passed, status: passed ? "pass" : "fail", detail });
    const skip = (name: string, detail: string) => checks.push(skippedCheck(name, detail));

    // 1. evidence hash recomputation
    const recomputed = await evidenceDigest(attestation);
    push("evidence_hash", recomputed === attestation.evidenceHash, recomputed === attestation.evidenceHash
      ? `recomputed hash matches ${attestation.evidenceHash}`
      : `recomputed ${recomputed} != claimed ${attestation.evidenceHash}`);

    // 2. signature recovery
    try {
      if (!attestation.signature) throw new Error("attestation has no signature");
      const recovered = await recoverMessageAddress({
        message: { raw: attestation.evidenceHash as Hex },
        signature: attestation.signature as Hex,
      });
      const sc = signerCheck(recovered, attestation.issuer.signer, pinnedAttester());
      push("signature", sc.passed, sc.detail);
    } catch (err) {
      push("signature", false, `signature recovery failed: ${(err as Error).message}`);
    }

    // 3. HCS message read-back and comparison, only from the pinned topic
    const tc = topicCheck(attestation.hcsReference?.topicId, env.req("CONTINUUM_HCS_TOPIC_ID"));
    push("hcs_topic", tc.passed, tc.detail);
    try {
      if (!attestation.hcsReference) throw new Error("attestation has no hcsReference");
      if (!tc.passed) throw new Error("not read: topic is not the pinned attestation topic");
      const msg = await reads.topicMessage(attestation.hcsReference.topicId, attestation.hcsReference.sequenceNumber);
      const decoded = JSON.parse(Buffer.from(msg.message, "base64").toString("utf8")) as Record<string, unknown>;
      const hashOk = decoded.evidenceHash === attestation.evidenceHash;
      const sigOk = decoded.signature === attestation.signature;
      const idOk = decoded.attestationId === attestation.attestationId;
      const txs = compareAnchoredTxs(decoded.txs, attestation);
      push(
        "hcs_message",
        hashOk && sigOk && idOk && txs.passed,
        `topic ${attestation.hcsReference.topicId} seq ${msg.sequence_number} consensus ${msg.consensus_timestamp}: ` +
          `id=${idOk ? "match" : "MISMATCH"}, hash=${hashOk ? "match" : "MISMATCH"}, ` +
          `signature=${sigOk ? "match" : "MISMATCH"}, txs=${txs.passed ? "match" : "MISMATCH"} (${txs.detail})`,
      );
    } catch (err) {
      const detail = `HCS read-back failed: ${(err as Error).message}`;
      if (!attestation.hcsReference) skip("hcs_message", detail);
      else push("hcs_message", false, detail);
    }

    // 4. every referenced transaction confirmed on the mirror node as claimed
    const refs: [string, TxRef][] = [
      ["revocation_tx", attestation.revocationTransaction],
      ["replacement_tx", attestation.replacementTransaction],
      ["verification_tx", attestation.verificationTransaction],
    ];
    if (attestation.rejectedOldAuthorityTransaction) refs.push(["rejected_old_authority_tx", attestation.rejectedOldAuthorityTransaction]);
    if (attestation.attackTransaction) refs.push(["attack_tx", attestation.attackTransaction]);
    if (attestation.ensUpdateTransaction) refs.push(["ens_update_tx", attestation.ensUpdateTransaction]);
    const erc8004Tx = (attestation as RecoveryAttestation & { erc8004FeedbackTx?: TxRef }).erc8004FeedbackTx;
    if (erc8004Tx) refs.push(["erc8004_feedback_tx", erc8004Tx]);
    for (const [name, ref] of refs) {
      const r = await checkTxRef(ref, reads);
      push(name, r.passed, r.detail);
    }

    // 4b. The refused call must be present and recorded as reverted. A document issued
    // before that field skips the check; the skip is not a pass and not a failure.
    if (predatesRefusedCallField(attestation)) {
      skip("attack_reverted", REFUSED_CALL_SKIP_DETAIL);
    } else if (!attestation.attackTransaction) {
      push("attack_reverted", false, "no refused-call transaction, although the document was issued after that field existed");
    } else {
      const atk = attestation.attackTransaction;
      const reverted = atk.status === "reverted";
      const confirmed = checks.find((c) => c.name === "attack_tx");
      push(
        "attack_reverted",
        reverted && confirmed?.passed === true,
        reverted
          ? `refused-call tx ${txIdOf(atk)} is recorded as reverted${confirmed?.passed ? " and the mirror node agrees" : "; mirror read did not confirm it"}`
          : `refused-call tx ${txIdOf(atk)} is recorded as ${atk.status}, not reverted`,
      );
    }

    // 4c. Every Hedera evidence transaction must have been sent to the vault. A document
    // that does not name one takes the vault from the rotation transaction's `to`.
    let vault = attestation.vault;
    if (!vault) {
      const rotation = attestation.replacementTransaction ?? attestation.revocationTransaction;
      try {
        vault = rotation ? await reads.vaultFromRotation(txIdOf(rotation)) : undefined;
      } catch (err) {
        vault = undefined;
        push("evidence_sent_to_vault", false, `rotation transaction could not be read for its vault: ${(err as Error).message}`);
      }
    }
    if (vault && !checks.some((c) => c.name === "evidence_sent_to_vault")) {
      const evidence = hederaEvidenceRefs({ ...attestation, vault });
      const mismatches: string[] = [];
      for (const { name, ref } of evidence) {
        try {
          const id = txIdOf(ref);
          const res = await reads.contractResult(id);
          if (!addressesEqual(res.to ?? "", vault)) {
            mismatches.push(`${name} to=${res.to ?? "(none)"}`);
          }
        } catch (err) {
          mismatches.push(`${name} unreadable (${(err as Error).message})`);
        }
      }
      const fromRotation = !attestation.vault;
      push(
        "evidence_sent_to_vault",
        mismatches.length === 0 && evidence.length > 0,
        mismatches.length === 0
          ? `${evidence.length} Hedera evidence transaction(s) were sent to vault ${vault}${fromRotation ? " (taken from the rotation transaction)" : ""}`
          : `not sent to vault ${vault}: ${mismatches.join("; ")}`,
      );
    } else if (!vault && !checks.some((c) => c.name === "evidence_sent_to_vault")) {
      push("evidence_sent_to_vault", false, "no vault on the document and none on the rotation transaction");
    }

    // 5. expiry
    const expired = Date.parse(attestation.expiresAt) <= Date.now();
    push("expiry", !expired, expired ? `expired at ${attestation.expiresAt}` : `valid until ${attestation.expiresAt}`);

    const settled = withLegacyOutcome(checks, predatesRefusedCallField(attestation));
    return {
      attestationId: attestation.attestationId,
      verifiedAt: nowIso(),
      valid: settled.passed,
      checks: settled.checks,
      ...(settled.outcome ? { outcome: settled.outcome } : {}),
    };
  },
};
