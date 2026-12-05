/**
 * The exact bytes Continuum signs. Shared by the attester and by any verifier that
 * recomputes the digest. No environment, no network, no Node APIs.
 *
 * The signed message is the evidence hash as raw bytes (EIP-191, viem
 * `signMessage({ message: { raw } })`). The hash is sha256 of the canonical JSON of
 * the attestation with evidenceHash, signature, hcsReference and erc8004FeedbackTx removed.
 */
import type { RecoveryAttestation } from "@continuum/shared/schemas";

/** Canonical JSON: object keys sorted recursively. Amounts are already decimal strings. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(v: unknown): unknown {
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = sortKeys(x);
    }
    return out;
  }
  return v;
}

/** Async sha256 so the same function runs under Node and in a browser. */
export async function sha256Hex(data: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
  return "0x" + [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Payload that is hashed and signed: everything except the hash itself, the signature,
 * the HCS reference, and post-hoc ERC-8004 feedback metadata.
 */
export function hashablePayload(att: Partial<RecoveryAttestation>): string {
  const clone: Record<string, unknown> = { ...att };
  delete clone.evidenceHash;
  delete clone.signature;
  delete clone.hcsReference;
  delete clone.erc8004FeedbackTx;
  return canonicalJson(clone);
}

/** Recompute the evidence hash the attester signed. */
export async function evidenceDigest(att: Partial<RecoveryAttestation>): Promise<string> {
  return sha256Hex(hashablePayload(att));
}
