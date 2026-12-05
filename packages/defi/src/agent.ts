/**
 * One full DeFi cycle: read live market + treasury, let the LLM propose an action,
 * validate it with the deterministic guard, execute it through the vault with the
 * current executor key, and record everything in the shared store.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { env, store, type EvmAddress, type TxRef } from "@continuum/shared";
import { publishTopicMessage } from "@continuum/recovery";

type HcsPublishResult = Awaited<ReturnType<typeof publishTopicMessage>>;
import { publicClient, readMarket, tokenBalance, hbarUsd, type HbarUsdPrice } from "./market.ts";
import { readDefiVault, type DefiVaultState } from "./vault.ts";
import { decide, type DecisionContext, type DefiDecision, type PostureContext } from "./decision.ts";
import { guardProposal, DEFAULT_GUARD_CONFIG, type GuardConfig, type GuardResult } from "./guard.ts";
import { associateToken, executeSwap } from "./executor.ts";
import { SAUCE_TOKEN, USDC_TOKEN, WHBAR_TOKEN } from "./constants.ts";

export interface DefiCycleOptions {
  vault?: EvmAddress;
  posture?: PostureContext;
  guard?: Partial<GuardConfig>;
  /** tokens to quote markets for (must be allowlisted to be actionable) */
  candidateTokens?: EvmAddress[];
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

function defaultVault(): EvmAddress {
  const explicit = env.opt("DEFI_VAULT_ADDRESS");
  if (explicit) return explicit as EvmAddress;
  // the deployments record wins over ATLAS_VAULT_ADDRESS, which points at the base
  // (non-DeFi) vault deployed by the contracts workstream
  try {
    const record = JSON.parse(
      readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../deployments/defi-vault.json"), "utf8"),
    ) as { vault: EvmAddress };
    return record.vault;
  } catch {
    const fallback = env.opt("ATLAS_VAULT_ADDRESS");
    if (fallback) return fallback as EvmAddress;
    throw new Error("Set DEFI_VAULT_ADDRESS (or ATLAS_VAULT_ADDRESS) to the deployed DeFi vault");
  }
}

export async function runDefiCycle(opts: DefiCycleOptions = {}): Promise<DefiCycleResult> {
  const client = publicClient();
  const vaultAddress = opts.vault ?? defaultVault();
  const guardCfg: GuardConfig = { ...DEFAULT_GUARD_CONFIG, ...opts.guard };
  const posture = opts.posture ?? DEFAULT_POSTURE;
  const candidates = opts.candidateTokens ?? [SAUCE_TOKEN, USDC_TOKEN];

  const vault = await readDefiVault(client, vaultAddress);
  const [usd, ...markets] = await Promise.all([
    hbarUsd(client),
    ...candidates.map((t) => readMarket(client, t, guardCfg.maxSwapTinybars)),
  ]);
  const holdingsEntries = await Promise.all(
    candidates.map(async (t) => [t.toLowerCase(), (await tokenBalance(client, t, vaultAddress)).toString()] as const),
  );
  const tokenHoldings = Object.fromEntries(holdingsEntries);

  const ctx: DecisionContext = {
    vault,
    posture,
    markets,
    tokenHoldings,
    hbarUsd: usd,
    bounds: { minSwapTinybars: guardCfg.minSwapTinybars, maxSwapTinybars: guardCfg.maxSwapTinybars },
  };
  const decision = await decide(ctx);
  const guard = await guardProposal(client, vault, decision.proposal, guardCfg);

  const decisionId = `defi-${randomUUID()}`;
  let tx: TxRef | undefined;
  let amountOut: bigint | undefined;
  let hcs: HcsPublishResult | undefined;
  let hcsError: string | undefined;

  if (guard.ok && guard.execution && !opts.dryRun) {
    const token = guard.execution.path[guard.execution.path.length - 1];
    if (guard.execution.kind === "swap_hbar_to_token") {
      // one-time association; the vault accepts "already associated" so this is safe to retry
      await associateToken(client, vaultAddress, token);
    }
    const out = await executeSwap(client, vaultAddress, guard.execution);
    tx = out.ref;
    amountOut = out.amountOut;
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
    "atlas",
  );

  return { decisionId, vault, hbarUsd: usd, decision, guard, tx, amountOut, hcs, hcsError };
}

export { WHBAR_TOKEN };
