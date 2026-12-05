/**
 * The DeFi decision agent: asks the LLM (OpenAI-compatible, via env.llm()) for one
 * treasury action given live vault state, market data and the vault's security
 * posture. The LLM only proposes; guard.ts disposes deterministically before any
 * key is touched. The LLM never sees a private key.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { env, EvmAddress } from "@continuum/shared";
import type { DefiVaultState } from "./vault.ts";
import type { HbarUsdPrice, TokenMarket } from "./market.ts";
import { tinybarsToHbar } from "./market.ts";
import { tokenDecimals, tokenSymbol, formatUnits, USDC_TOKEN } from "./constants.ts";

export const DefiProposalSchema = z.object({
  action: z.enum(["swap_hbar_to_token", "swap_token_to_hbar", "hold"]),
  /** the non-HBAR token involved (required for swaps) */
  token: EvmAddress.optional(),
  /** tinybars for swap_hbar_to_token, token smallest units for swap_token_to_hbar */
  amount: z.string().regex(/^\d+$/).optional(),
  rationale: z.string().min(1).max(500),
  confidence: z.number().min(0).max(1),
});
export type DefiProposal = z.infer<typeof DefiProposalSchema>;

/** What the agent knows about the vault's security situation. */
export interface PostureContext {
  /** e.g. "protected", "at_risk", "compromised", "recovering" */
  status: string;
  summary: string;
  /** set right after a credential incident: the agent should de-risk */
  recentCredentialIncident?: boolean;
}

export interface DecisionContext {
  vault: DefiVaultState;
  posture: PostureContext;
  markets: TokenMarket[];
  /** token balances the vault already holds (token -> smallest units) */
  tokenHoldings: Record<string, string>;
  hbarUsd: HbarUsdPrice;
  /** hard bounds the guard will enforce anyway, told to the LLM up front */
  bounds: { minSwapTinybars: bigint; maxSwapTinybars: bigint };
}

export interface DefiDecision {
  proposal: DefiProposal;
  model: string;
  /** sha256 of the exact context JSON the model saw */
  inputHash: string;
  decidedAt: string;
}

function contextJson(ctx: DecisionContext): string {
  const markets = ctx.markets.map((m) => {
    const decimals = tokenDecimals(m.token);
    return {
      token: m.token,
      symbol: tokenSymbol(m.token),
      role: m.token.toLowerCase() === USDC_TOKEN.toLowerCase() ? "stable asset (USD pegged)" : "volatile asset",
      decimals,
      poolHbarReserve: tinybarsToHbar(m.hbarReserve),
      probe: `swap ${tinybarsToHbar(m.probeAmountIn)} HBAR -> ${formatUnits(m.probeAmountOut, decimals)} ${tokenSymbol(m.token)}`,
      probePriceImpactBps: m.probePriceImpactBps,
      poolLastSyncAt: m.poolLastSyncAt,
      vaultHolding: formatUnits(BigInt(ctx.tokenHoldings[m.token.toLowerCase()] ?? "0"), decimals),
    };
  });
  return JSON.stringify({
    vault: {
      balanceHbar: tinybarsToHbar(ctx.vault.balance),
      frozen: ctx.vault.frozen,
      credentialVersion: ctx.vault.credentialVersion,
      perTxLimitHbar: tinybarsToHbar(ctx.vault.perTxLimit),
      dailyLimitHbar: tinybarsToHbar(ctx.vault.dailyLimit),
      spentTodayHbar: tinybarsToHbar(ctx.vault.spentToday),
      allowedRouters: ctx.vault.allowedRouters,
      allowedTokens: ctx.vault.allowedTokens,
    },
    securityPosture: ctx.posture,
    hbarUsd: { priceE8: ctx.hbarUsd.priceE8.toString(), ageSeconds: ctx.hbarUsd.ageSeconds, stale: ctx.hbarUsd.stale },
    markets,
    boundsTinybars: { min: ctx.bounds.minSwapTinybars.toString(), max: ctx.bounds.maxSwapTinybars.toString() },
  });
}

const SYSTEM_PROMPT = `You are the treasury brain of an autonomous agent whose HBAR treasury sits in a policy-enforced vault on Hedera testnet. You decide ONE DeFi action per cycle.

Reply with JSON only, no prose, matching:
{"action":"swap_hbar_to_token"|"swap_token_to_hbar"|"hold","token":"0x...","amount":"<integer>","rationale":"<short>","confidence":0..1}

Rules:
- "amount" is an integer: tinybars (1e8 = 1 HBAR) for swap_hbar_to_token, token smallest units for swap_token_to_hbar. Must be within the given bounds.
- "token" must be one of the allowlisted tokens. Omit it for hold.
- The vault is a treasury, not a trading account. Prefer "hold" unless an action is clearly justified by the context: rebalancing after a security incident (de-risk into the stable asset), rebuilding an operating HBAR float, or diversifying an oversized single-asset treasury.
- If the security posture reports a recent credential incident, favour holding value in the stable asset (USDC) until the posture is back to protected, while keeping an operating HBAR float for fees.
- Never propose swapping more than half the HBAR balance or the full balance of a held token.
- If the Chainlink price is stale or a pool looks thin (high impact), say so in the rationale and size down or hold.`;

/** Ask the LLM for a proposal. Falls back to a conservative hold on any failure. */
export async function decide(ctx: DecisionContext): Promise<DefiDecision> {
  const input = contextJson(ctx);
  const inputHash = createHash("sha256").update(input).digest("hex");
  const decidedAt = new Date().toISOString();
  const { baseUrl, apiKey, model } = env.llm();
  if (!apiKey) {
    return {
      proposal: { action: "hold", rationale: "No LLM API key configured; refusing to act without a decision brain.", confidence: 1 },
      model: "deterministic-fallback",
      inputHash,
      decidedAt,
    };
  }
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: `Current live context:\n${input}` },
        ],
        response_format: { type: "json_object" },
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const content = body.choices?.[0]?.message?.content ?? "";
    const proposal = DefiProposalSchema.parse(JSON.parse(content));
    return { proposal, model, inputHash, decidedAt };
  } catch (err) {
    return {
      proposal: {
        action: "hold",
        rationale: `LLM decision unavailable (${err instanceof Error ? err.message.slice(0, 120) : "error"}); holding as the safe default.`,
        confidence: 1,
      },
      model: "deterministic-fallback",
      inputHash,
      decidedAt,
    };
  }
}
