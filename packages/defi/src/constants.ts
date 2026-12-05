/**
 * Hedera testnet DeFi constants. Addresses verified live on 2026-12-05, see
 * docs/research/x402-defi.md. Long-zero EVM addresses of Hedera entity ids.
 */
import type { EvmAddress } from "@continuum/shared";

/** SaucerSwapV1RouterV3, 0.0.19264 */
export const SAUCERSWAP_V1_ROUTER = "0x0000000000000000000000000000000000004b40" as EvmAddress;
/** SaucerSwapV1Factory, 0.0.9959 */
export const SAUCERSWAP_V1_FACTORY = "0x00000000000000000000000000000000000026E7" as EvmAddress;
/** WHBAR token, 0.0.15058 (the address that goes in swap paths) */
export const WHBAR_TOKEN = "0x0000000000000000000000000000000000003aD2" as EvmAddress;
/** SAUCE token, 0.0.1183558, 6 decimals */
export const SAUCE_TOKEN = "0x0000000000000000000000000000000000120f46" as EvmAddress;
/** USDC token, 0.0.429274, 6 decimals */
export const USDC_TOKEN = "0x0000000000000000000000000000000000068cDa" as EvmAddress;
/** Chainlink HBAR/USD testnet feed, 8 decimals */
export const CHAINLINK_HBAR_USD = "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a" as EvmAddress;
/** Hedera Token Service precompile */
export const HTS_PRECOMPILE = "0x0000000000000000000000000000000000000167" as EvmAddress;

export const HBAR_DECIMALS = 8;
/** weibars per tinybar: JSON-RPC value is 18dp, in-contract value is 8dp */
export const WEIBARS_PER_TINYBAR = 10_000_000_000n;

export const TOKEN_DECIMALS: Record<string, number> = {
  [WHBAR_TOKEN.toLowerCase()]: 8,
  [SAUCE_TOKEN.toLowerCase()]: 6,
  [USDC_TOKEN.toLowerCase()]: 6,
};

export function tokenDecimals(token: string): number {
  return TOKEN_DECIMALS[token.toLowerCase()] ?? 18;
}

export const TOKEN_SYMBOLS: Record<string, string> = {
  [WHBAR_TOKEN.toLowerCase()]: "WHBAR",
  [SAUCE_TOKEN.toLowerCase()]: "SAUCE",
  [USDC_TOKEN.toLowerCase()]: "USDC",
};

export function tokenSymbol(token: string): string {
  return TOKEN_SYMBOLS[token.toLowerCase()] ?? token;
}

/** Format integer base units as a trimmed decimal string (display only, never for math). */
export function formatUnits(units: bigint, decimals: number): string {
  const s = units.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

/** Gas limits: Hedera charges ~80% of the limit, so keep them realistic. */
export const GAS = {
  /** verified on testnet: a HBAR->token V1 swap through the vault used 200,926 */
  swapHbarForTokens: 300_000n,
  /** token->hbar adds consensus-priced HTS approve + transferFrom; mirror simulation needs ~2.4M */
  swapTokensForHbar: 2_500_000n,
  associate: 1_000_000n,
  deploy: 4_000_000n,
  admin: 200_000n,
} as const;
