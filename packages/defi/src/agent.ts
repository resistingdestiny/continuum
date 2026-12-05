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
      dryRun: opts.dryRun ?? false,
    },
    "atlas",
  );

  // TODO: publish a one-line audit record to the Continuum HCS topic once
  // @continuum/recovery exposes its HCS publisher (not yet implemented there).

  return { decisionId, vault, hbarUsd: usd, decision, guard, tx, amountOut };
}

export { WHBAR_TOKEN };
