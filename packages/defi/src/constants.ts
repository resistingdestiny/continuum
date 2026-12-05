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

/** Gas limits: Hedera charges ~80% of the limit, so keep them realistic. */
export const GAS = {
  swap: 300_000n,
  associate: 1_000_000n,
  deploy: 4_000_000n,
  admin: 200_000n,
} as const;
