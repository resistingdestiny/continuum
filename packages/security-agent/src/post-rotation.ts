/**
 * Optional post-rotation steps: a post-quantum credential statement for the new
 * executor (hashes published to HCS) and a DeFi treasury cycle. Both are
 * non-fatal: any failure emits a skipped timeline step and the exercise
 * continues. Each is gated by an env flag that defaults to on.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPublicClient, http } from "viem";
import { hederaTestnet } from "viem/chains";
import { env, store, type EvmAddress, type EmitFn, type TxRef } from "@continuum/shared";

const flagOn = (name: string): boolean => {
  const v = env.opt(name)?.toLowerCase();
  return v !== "0" && v !== "false" && v !== "no";
};

export interface PqStatementResult {
  statementHash?: string;
  publicKeyHash?: string;
  publishTxRef?: TxRef;
  /** ML-DSA-65 signature verifies under the statement's own key (the key is not anchored yet) */
  signatureValid?: boolean;
  /** statement names this vault, the new executor and the new credential version */
  matchesRotation?: boolean;
}

/**
 * Issue an ML-DSA-65 credential statement binding the new executor to the vault
 * at the new credential version, and publish its hashes to the Continuum HCS
 * topic. Requires the PQ identity keystore (pq-identity's keygen script).
 */
export async function maybeIssuePqStatement(args: {
  agentId: string;
  ensName: string;
  vault: EvmAddress;
  executionAccount: EvmAddress;
  credentialVersion: number;
  revokes: EvmAddress[];
  emit: EmitFn;
}): Promise<PqStatementResult> {
  const { emit } = args;
  if (!flagOn("CONTINUUM_PQ_STATEMENTS")) {
    emit({ step: "pq.statement", title: "PQ credential statement skipped (CONTINUUM_PQ_STATEMENTS off)", status: "info" });
    return {};
  }
  try {
    const pq = await import("@continuum/pq-identity");
    const keystorePath = resolve(env.repoRoot, "data/keystore/pq-identity.json");
    const keystore = JSON.parse(readFileSync(keystorePath, "utf8")) as { publicKey: string; secretKey: string };
    const secretKey = Uint8Array.from(Buffer.from(keystore.secretKey, "base64"));
    const publicKey = Uint8Array.from(Buffer.from(keystore.publicKey, "base64"));

    const signed = pq.issueCredentialStatement(secretKey, {
      agentId: args.agentId,
      ensName: args.ensName,
      vault: args.vault,
      executionAccount: args.executionAccount,
      credentialVersion: args.credentialVersion,
      revokes: args.revokes,
    });
    const sHash = pq.statementHash(signed.statement);
    const pHash = pq.publicKeyHash(publicKey);
    const published = await pq.publishStatementHashes({
      agentId: args.agentId,
      publicKeyHash: pHash,
      statementHash: sHash,
      credentialVersion: args.credentialVersion,
    });
    // Keep the signed statement so anyone can fetch and re-check it (GET /api/pq/statements/:hash).
    store.put("pq_statement", sHash, signed, args.agentId);
    const check = pq.verify(signed, {
      trustedPublicKey: publicKey,
      expectedVault: args.vault,
      expectedNetwork: "hedera-testnet",
      minCredentialVersion: args.credentialVersion,
    });
    const st = signed.statement;
    const matchesRotation =
      st.vault.toLowerCase() === args.vault.toLowerCase() &&
      st.executionAccount.toLowerCase() === args.executionAccount.toLowerCase() &&
      st.credentialVersion === args.credentialVersion;
    emit({
      step: "pq.statement",
      title: `PQ credential statement issued for the new executor; hashes on HCS (seq ${published.sequenceNumber})`,
      status: "success",
      txRef: published.txRef,
    });
    return { statementHash: sHash, publicKeyHash: pHash, publishTxRef: published.txRef, signatureValid: check.valid, matchesRotation };
  } catch (e) {
    emit({ step: "pq.statement", title: `PQ credential statement skipped: ${(e as Error).message}`, status: "warning" });
    return {};
  }
}

const ALLOWED_ROUTERS_ABI = [
  { type: "function", name: "allowedRouters", stateMutability: "view", inputs: [], outputs: [{ type: "address[]" }] },
] as const;

async function isDefiVault(vault: EvmAddress): Promise<boolean> {
  try {
    const client = createPublicClient({ chain: hederaTestnet, transport: http(env.hederaRpcUrl()) });
    await client.readContract({ address: vault as `0x${string}`, abi: ALLOWED_ROUTERS_ABI, functionName: "allowedRouters" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Run one DeFi treasury cycle with a "recovering" posture so the treasury
 * de-risks right after a credential incident. Skips when the vault has no
 * router allowlist (not a DeFi vault) or when the defi package is absent.
 */
export async function maybeRunTreasuryCycle(args: {
  agentId: string;
  vault: EvmAddress;
  postureSummary: string;
  emit: EmitFn;
}): Promise<void> {
  const { emit } = args;
  if (!flagOn("CONTINUUM_DEFI_AFTER_RECOVERY")) {
    emit({ step: "defi.treasury", title: "Treasury cycle skipped (CONTINUUM_DEFI_AFTER_RECOVERY off)", status: "info" });
    return;
  }
  try {
    if (!(await isDefiVault(args.vault))) {
      emit({ step: "defi.treasury", title: "Treasury cycle skipped: vault has no router allowlist (not a DeFi vault)", status: "info" });
      return;
    }
    const defi = (await import("@continuum/defi")) as Record<string, unknown>;
    const runTreasuryCycle = defi.runTreasuryCycle as
      | ((o: { agentId: string; postureStatus: string; postureSummary: string; emit: EmitFn }) => Promise<{ tx?: TxRef }>)
      | undefined;
    if (runTreasuryCycle) {
      const r = await runTreasuryCycle({
        agentId: args.agentId,
        postureStatus: "recovering",
        postureSummary: args.postureSummary,
        emit,
      });
      emit({ step: "defi.treasury", title: "Treasury cycle completed after recovery", status: "success", txRef: r.tx });
      return;
    }
    const runDefiCycle = defi.runDefiCycle as
      | ((o: { vault: EvmAddress; posture: { status: string; summary: string; recentCredentialIncident?: boolean } }) => Promise<{ tx?: TxRef }>)
      | undefined;
    if (!runDefiCycle) {
      emit({ step: "defi.treasury", title: "Treasury cycle skipped: defi package has no cycle export yet", status: "info" });
      return;
    }
    const r = await runDefiCycle({
      vault: args.vault,
      posture: { status: "recovering", summary: args.postureSummary, recentCredentialIncident: true },
    });
    emit({ step: "defi.treasury", title: "Treasury cycle completed after recovery", status: "success", txRef: r.tx });
  } catch (e) {
    emit({ step: "defi.treasury", title: `Treasury cycle skipped: ${(e as Error).message}`, status: "warning" });
  }
}
