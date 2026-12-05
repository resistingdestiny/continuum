/**
 * One full DeFi cycle: read live market + treasury, let the LLM propose an action,
 * validate it with the deterministic guard, execute it through the vault with the
 * current executor key, and record everything in the shared store.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { env, store, type EmitFn, type EvmAddress, type TxRef } from "@continuum/shared";
import { publishTopicMessage } from "@continuum/recovery";

type HcsPublishResult = Awaited<ReturnType<typeof publishTopicMessage>>;
import { publicClient, readMarket, tokenBalance, hbarUsd, type HbarUsdPrice } from "./market.ts";
import { readDefiVault, type DefiVaultState } from "./vault.ts";
import { decide, type DecisionContext, type DefiDecision, type PostureContext } from "./decision.ts";
import { guardProposal, DEFAULT_GUARD_CONFIG, type GuardConfig, type GuardResult } from "./guard.ts";
import { associateToken, executeSwap } from "./executor.ts";
import { WHBAR_TOKEN } from "./constants.ts";

export interface DefiCycleOptions {
  vault?: EvmAddress;
  agentId?: string;
  posture?: PostureContext;
  guard?: Partial<GuardConfig>;
  /** tokens to quote markets for; defaults to the vault's allowlisted tokens (minus WHBAR) */
  candidateTokens?: EvmAddress[];
  /** timeline emitter for the calling job runner */
  emit?: EmitFn;
  /** skip execution (decision + guard only) */
  dryRun?: boolean;
}

export interface DefiCycleResult {
  decisionId: string;
  vault: DefiVaultState;
  hbarUsd: HbarUsdPrice;
  decision: DefiDecision;
  guard: GuardResult;
  tx?: TxRef;
  amountOut?: bigint;
  hcs?: HcsPublishResult;
  hcsError?: string;
}

const DEFAULT_POSTURE: PostureContext = {
  status: "protected",
  summary: "No active incident; normal treasury management.",
};

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));

function readDeployment(path: string): EvmAddress | undefined {
  try {
    return (JSON.parse(readFileSync(path, "utf8")) as { vault: EvmAddress }).vault;
  } catch {
    return undefined;
  }
}

/** True when the mirror node lists `token` among the vault's token relationships. Fails open to "not associated". */
async function isAssociated(vault: EvmAddress, token: EvmAddress): Promise<boolean> {
  try {
    const tokenId = `0.0.${BigInt(token).toString()}`;
    const r = await fetch(`${env.mirrorNodeUrl()}/api/v1/accounts/${vault}/tokens?token.id=${tokenId}`);
    if (!r.ok) return false;
    const d = (await r.json()) as { tokens?: { token_id: string }[] };
    return (d.tokens ?? []).some((t) => t.token_id === tokenId);
  } catch {
    return false;
  }
}

function defaultVault(): EvmAddress {
  const explicit = env.opt("DEFI_VAULT_ADDRESS");
  if (explicit) return explicit as EvmAddress;
  // deployment records win over ATLAS_VAULT_ADDRESS, which points at the base
  // (non-DeFi) vault deployed by the contracts workstream
  const fromContracts = readDeployment(resolve(MODULE_DIR, "../../contracts/deployments/hedera-testnet-defi.json"));
  if (fromContracts) return fromContracts;
  const local = readDeployment(resolve(MODULE_DIR, "../deployments/defi-vault.json"));
  if (local) return local;
  const fallback = env.opt("ATLAS_VAULT_ADDRESS");
  if (fallback) return fallback as EvmAddress;
  throw new Error("Set DEFI_VAULT_ADDRESS (or ATLAS_VAULT_ADDRESS) to the deployed DeFi vault");
}

export async function runDefiCycle(opts: DefiCycleOptions = {}): Promise<DefiCycleResult> {
  const client = publicClient();
  const vaultAddress = opts.vault ?? defaultVault();
  const agentId = opts.agentId ?? "atlas";
  const guardCfg: GuardConfig = { ...DEFAULT_GUARD_CONFIG, ...opts.guard };
  const posture = opts.posture ?? DEFAULT_POSTURE;
  const emit: EmitFn = opts.emit ?? (() => {});

  const vault = await readDefiVault(client, vaultAddress);
  const candidates = opts.candidateTokens ?? vault.allowedTokens.filter((t) => t.toLowerCase() !== WHBAR_TOKEN.toLowerCase());
  const [usd, ...markets] = await Promise.all([
    hbarUsd(client),
    ...candidates.map((t) => readMarket(client, t, guardCfg.maxSwapTinybars)),
  ]);
  const holdingsEntries = await Promise.all(
    candidates.map(async (t) => [t.toLowerCase(), (await tokenBalance(client, t, vaultAddress)).toString()] as const),
  );
  const tokenHoldings = Object.fromEntries(holdingsEntries);
  emit({
    step: "defi.read-market",
    title: `Read vault, ${candidates.length} pool(s) and the HBAR/USD oracle`,
    status: "success",
    data: { vault: vaultAddress, oracleAgeSeconds: usd.ageSeconds, oracleStale: usd.stale },
  });

  const ctx: DecisionContext = {
    vault,
    posture,
    markets,
    tokenHoldings,
    hbarUsd: usd,
    bounds: { minSwapTinybars: guardCfg.minSwapTinybars, maxSwapTinybars: guardCfg.maxSwapTinybars },
  };
  const decision = await decide(ctx);
  emit({
    step: "defi.decide",
    title: `LLM proposed ${decision.proposal.action} (confidence ${decision.proposal.confidence})`,
    status: "success",
    data: { model: decision.model, rationale: decision.proposal.rationale },
  });

  const guard = await guardProposal(client, vault, decision.proposal, guardCfg);
  emit({
    step: "defi.guard",
    title: guard.ok
      ? guard.execution
        ? "Guard approved the swap"
        : "Guard approved holding"
      : `Guard rejected the proposal: ${guard.rejectedReason}`,
    status: guard.ok ? "success" : "warning",
    data: { checks: guard.checks },
  });

  const decisionId = `defi-${randomUUID()}`;
  let tx: TxRef | undefined;
  let amountOut: bigint | undefined;
  let hcs: HcsPublishResult | undefined;
  let hcsError: string | undefined;

  if (guard.ok && guard.execution && !opts.dryRun) {
    const token = guard.execution.path[guard.execution.path.length - 1];
    if (guard.execution.kind === "swap_hbar_to_token") {
      // one-time association; skipped when the mirror node already shows it (saves ~1.6 HBAR of gas)
      if (!(await isAssociated(vaultAddress, token))) await associateToken(client, vaultAddress, token);
    }
    const out = await executeSwap(client, vaultAddress, guard.execution);
    tx = out.ref;
    amountOut = out.amountOut;
    emit({
      step: "defi.execute",
      title:
        tx.status === "success"
          ? `Swap executed through the vault (${guard.execution.kind})`
          : `Swap transaction ${tx.status}`,
      status: tx.status === "success" ? "success" : "error",
      txRef: tx,
      data: { amountOut: amountOut?.toString() },
    });
  } else {
    emit({ step: "defi.execute", title: "No execution (hold, guard rejection or dry run)", status: "info" });
  }

  // HCS audit trail for an executed swap: one short line, confirmed by the
  // publisher via receipt + mirror read-back. Never blocks the cycle on failure.
  if (tx?.status === "success" && guard.execution) {
    const topicId = env.opt("CONTINUUM_HCS_TOPIC_ID");
    if (topicId) {
      try {
        hcs = await publishTopicMessage(
          topicId,
          JSON.stringify({
            kind: "continuum.defi",
            decisionId,
            agentId,
            vault: vaultAddress,
            action: guard.execution.kind,
            path: guard.execution.path,
            amountIn: guard.execution.amountIn.toString(),
            amountOut: amountOut?.toString(),
            txHash: tx.evmHash,
            model: decision.model,
            inputHash: decision.inputHash.slice(0, 16),
          }),
        );
      } catch (err) {
        hcsError = err instanceof Error ? err.message.slice(0, 200) : "hcs publish failed";
      }
    }
  }

  store.put(
    "decision",
    decisionId,
    {
      defi: true,
      decisionId,
      decidedAt: decision.decidedAt,
      model: decision.model,
      inputHash: decision.inputHash,
      vault: vaultAddress,
      proposal: decision.proposal,
      guard: { ok: guard.ok, checks: guard.checks, rejectedReason: guard.rejectedReason },
      execution: guard.execution
        ? { ...guard.execution, amountIn: guard.execution.amountIn.toString(), minOut: guard.execution.minOut.toString(), deadline: guard.execution.deadline.toString() }
        : undefined,
      tx,
      amountOut: amountOut?.toString(),
      hcs: hcs ? { topicId: env.opt("CONTINUUM_HCS_TOPIC_ID"), sequenceNumber: hcs.sequenceNumber, consensusTimestamp: hcs.consensusTimestamp, txRef: hcs.txRef } : undefined,
      hcsError,
      dryRun: opts.dryRun ?? false,
    },
    agentId,
  );

  return { decisionId, vault, hbarUsd: usd, decision, guard, tx, amountOut, hcs, hcsError };
}

/**
 * Entry point for the recovery flow: called by the security agent right after a
 * credential rotation, with postureStatus "recovering", so the treasury de-risks
 * (or holds) based on live market data. Also usable for routine cycles.
 */
export async function runTreasuryCycle(input: {
  agentId: string;
  postureStatus: string;
  postureSummary: string;
  emit?: EmitFn;
  vault?: EvmAddress;
  dryRun?: boolean;
}): Promise<{ decision: DefiDecision; txRef?: TxRef; hcs?: HcsPublishResult }> {
  const result = await runDefiCycle({
    agentId: input.agentId,
    vault: input.vault,
    posture: {
      status: input.postureStatus,
      summary: input.postureSummary,
      recentCredentialIncident: input.postureStatus !== "protected",
    },
    emit: input.emit,
    dryRun: input.dryRun,
  });
  return { decision: result.decision, txRef: result.tx, hcs: result.hcs };
}
