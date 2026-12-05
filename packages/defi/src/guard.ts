/**
 * Deterministic guard between the LLM proposal and the executor key. The LLM
 * proposes; this module disposes. Every check here mirrors (and stays strictly
 * tighter than) what the vault enforces on chain, so a rejected proposal never
 * reaches a signer and an approved one should not revert on policy grounds.
 */
import type { PublicClient } from "viem";
import type { EvmAddress } from "@continuum/shared";
import type { DefiProposal } from "./decision.ts";
import { readTokenLimit, type DefiVaultState } from "./vault.ts";
import { getPairReserves, priceImpactBps, quote, tokenBalance, tinybarsToHbar } from "./market.ts";
import { SAUCERSWAP_V1_ROUTER, WHBAR_TOKEN } from "./constants.ts";

export interface GuardConfig {
  minSwapTinybars: bigint;
  maxSwapTinybars: bigint;
  maxSlippageBps: number;
  maxPriceImpactBps: number;
  swapDeadlineSeconds: number;
}

export const DEFAULT_GUARD_CONFIG: GuardConfig = {
  minSwapTinybars: 50_000_000n, // 0.5 HBAR: below this a swap is dust
  maxSwapTinybars: 200_000_000n, // 2 HBAR: keep demo swaps tiny
  maxSlippageBps: 300,
  maxPriceImpactBps: 500,
  swapDeadlineSeconds: 300,
};

export interface SwapExecution {
  kind: "swap_hbar_to_token" | "swap_token_to_hbar";
  router: EvmAddress;
  path: EvmAddress[];
  amountIn: bigint;
  minOut: bigint;
  deadline: bigint;
}

export interface GuardResult {
  ok: boolean;
  checks: { name: string; passed: boolean; detail: string }[];
  execution?: SwapExecution;
  rejectedReason?: string;
}

const inList = (list: EvmAddress[], a: string) => list.some((x) => x.toLowerCase() === a.toLowerCase());

export async function guardProposal(
  client: PublicClient,
  vault: DefiVaultState,
  proposal: DefiProposal,
  cfg: GuardConfig = DEFAULT_GUARD_CONFIG,
): Promise<GuardResult> {
  const checks: GuardResult["checks"] = [];
  const check = (name: string, passed: boolean, detail = "") => checks.push({ name, passed, detail });

  if (proposal.action === "hold") {
    return { ok: true, checks: [{ name: "hold", passed: true, detail: proposal.rationale }] };
  }

  const token = proposal.token;
  const amountIn = proposal.amount ? BigInt(proposal.amount) : undefined;
  check("proposal.shape", !!token && amountIn !== undefined && amountIn > 0n, token ? `token=${token} amount=${amountIn}` : "missing token or amount");
  if (!token || amountIn === undefined || amountIn <= 0n) {
    return { ok: false, checks, rejectedReason: "malformed swap proposal" };
  }

  check("vault.not_frozen", !vault.frozen, vault.frozen ? "vault is frozen" : "ok");
  check("router.allowlisted", inList(vault.allowedRouters, SAUCERSWAP_V1_ROUTER), `router ${SAUCERSWAP_V1_ROUTER}`);
  check("token.allowlisted", inList(vault.allowedTokens, token), `token ${token}`);
  check("whbar.allowlisted", inList(vault.allowedTokens, WHBAR_TOKEN), "WHBAR must be allowlisted for paths");

  const isHbarIn = proposal.action === "swap_hbar_to_token";
  const path: EvmAddress[] = isHbarIn ? [WHBAR_TOKEN, token] : [token, WHBAR_TOKEN];

  // Value bounds in HBAR terms. For token->hbar the HBAR value comes from a fresh quote.
  let quoteOut: bigint;
  try {
    quoteOut = await quote(client, amountIn, path);
  } catch (err) {
    check("quote.fresh", false, err instanceof Error ? err.message.slice(0, 120) : "quote failed");
    return { ok: false, checks, rejectedReason: "could not fetch a fresh router quote" };
  }
  check("quote.fresh", quoteOut > 0n, `quoted out ${quoteOut}`);
  const hbarValue = isHbarIn ? amountIn : quoteOut;
  check(
    "amount.bounds",
    hbarValue >= cfg.minSwapTinybars && hbarValue <= cfg.maxSwapTinybars,
    `~${tinybarsToHbar(hbarValue)} HBAR, allowed ${tinybarsToHbar(cfg.minSwapTinybars)}..${tinybarsToHbar(cfg.maxSwapTinybars)}`,
  );

  // Mirror the on-chain limit accounting exactly: tinybar limits for hbar->token,
  // the per-token daily limit (token units) for token->hbar.
  if (isHbarIn) {
    check("limits.per_tx", amountIn <= vault.perTxLimit, `${amountIn} <= ${vault.perTxLimit}`);
    check("limits.daily", vault.spentToday + amountIn <= vault.dailyLimit, `${vault.spentToday + amountIn} <= ${vault.dailyLimit}`);
    check("balance.hbar", vault.balance >= amountIn, `vault holds ${tinybarsToHbar(vault.balance)} HBAR`);
  } else {
    const tokenLimit = await readTokenLimit(client, vault.address, token);
    check("limits.token_set", tokenLimit.limit > 0n, `daily token limit is ${tokenLimit.limit}`);
    check(
      "limits.token_daily",
      tokenLimit.spentToday + amountIn <= tokenLimit.limit,
      `${tokenLimit.spentToday + amountIn} <= ${tokenLimit.limit} token units`,
    );
    const held = await tokenBalance(client, token, vault.address);
    check("balance.token", held >= amountIn, `vault holds ${held} token units`);
  }

  const reserves = await getPairReserves(client, path[0], path[1]);
  const impact = priceImpactBps(amountIn, quoteOut, reserves);
  check("market.price_impact", impact <= cfg.maxPriceImpactBps, `${impact} bps <= ${cfg.maxPriceImpactBps} bps`);

  const minOut = (quoteOut * BigInt(10_000 - cfg.maxSlippageBps)) / 10_000n;
  check("slippage.min_out", minOut > 0n, `minOut ${minOut} at ${cfg.maxSlippageBps} bps slippage`);

  const failed = checks.filter((c) => !c.passed);
  if (failed.length > 0) {
    return { ok: false, checks, rejectedReason: failed.map((c) => `${c.name}: ${c.detail}`).join("; ") };
  }
  return {
    ok: true,
    checks,
    execution: {
      kind: proposal.action,
      router: SAUCERSWAP_V1_ROUTER,
      path,
      amountIn,
      minOut,
      deadline: BigInt(Math.floor(Date.now() / 1000) + cfg.swapDeadlineSeconds),
    },
  };
}
