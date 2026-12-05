/** Wires GET /api/attestations/:id/verify to @continuum/recovery (Kimi 5). */
import { store, type RecoveryAttestation } from "@continuum/shared";
export async function verifyAttestationById(id: string) {
  const att = store.get<RecoveryAttestation>("attestation", id);
  if (!att) throw new Error("unknown attestation");
  const rec = (await import("@continuum/recovery")) as Record<string, unknown>;
  const svc = rec.attestationService as { verify: (a: RecoveryAttestation) => Promise<unknown> } | undefined;
  if (!svc) throw new Error("attestation verifier not wired yet");
  return svc.verify(att);
}
