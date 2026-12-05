/**
 * Live market reader for SaucerSwap V1 on Hedera testnet.
 * Reserves from the pair contract, quotes from the router, HBAR/USD from Chainlink.
 * All amounts are integer base units (tinybars for HBAR/WHBAR, smallest unit for tokens).
 */
import { createPublicClient, http, parseAbi, type PublicClient } from "viem";
import { hederaTestnet } from "viem/chains";
import { env, HEDERA_TESTNET, type EvmAddress } from "@continuum/shared";
import { CHAINLINK_HBAR_USD, SAUCERSWAP_V1_FACTORY, SAUCERSWAP_V1_ROUTER, WHBAR_TOKEN } from "./constants.ts";
import { asAddress } from "./evm.ts";

const PAIR_ABI = parseAbi([
  "function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
]);
const FACTORY_ABI = parseAbi(["function getPair(address tokenA, address tokenB) view returns (address pair)"]);
const ROUTER_ABI = parseAbi([
  "function getAmountsOut(uint amountIn, address[] path) view returns (uint[] amounts)",
]);
const FEED_ABI = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function decimals() view returns (uint8)",
]);
const ERC20_ABI = parseAbi(["function balanceOf(address account) view returns (uint256)"]);

export function publicClient(): PublicClient {
  return createPublicClient({ chain: hederaTestnet, transport: http(env.hederaRpcUrl()) });
}

export interface PairReserves {
  pair: EvmAddress;
  tokenIn: EvmAddress;
  tokenOut: EvmAddress;
  reserveIn: bigint;
  reserveOut: bigint;
  lastSyncAt: string; // ISO
}

const ZERO = "0x0000000000000000000000000000000000000000";

/** Reserves for a WHBAR-paired pool, oriented so `tokenIn` maps to reserveIn. */
export async function getPairReserves(
  client: PublicClient,
  tokenIn: EvmAddress,
  tokenOut: EvmAddress,
  factory: EvmAddress = SAUCERSWAP_V1_FACTORY,
): Promise<PairReserves> {
  const pair = (await client.readContract({
    address: asAddress(factory),
    abi: FACTORY_ABI,
    functionName: "getPair",
    args: [asAddress(tokenIn), asAddress(tokenOut)],
  })) as EvmAddress;
  if (pair === ZERO) throw new Error(`No SaucerSwap V1 pair for ${tokenIn}/${tokenOut}`);
  const [token0, reserves] = await Promise.all([
    client.readContract({ address: asAddress(pair), abi: PAIR_ABI, functionName: "token0" }) as Promise<EvmAddress>,
    client.readContract({ address: asAddress(pair), abi: PAIR_ABI, functionName: "getReserves" }),
  ]);
  const [r0, r1, ts] = reserves as [bigint, bigint, number];
  const inIs0 = token0.toLowerCase() === tokenIn.toLowerCase();
  return {
    pair,
    tokenIn,
    tokenOut,
    reserveIn: inIs0 ? r0 : r1,
    reserveOut: inIs0 ? r1 : r0,
    lastSyncAt: new Date(Number(ts) * 1000).toISOString(),
  };
}

/** Router quote: how much of the last path token `amountIn` of the first buys. */
export async function quote(
  client: PublicClient,
  amountIn: bigint,
  path: EvmAddress[],
  router: EvmAddress = SAUCERSWAP_V1_ROUTER,
): Promise<bigint> {
  const amounts = (await client.readContract({
    address: asAddress(router),
    abi: ROUTER_ABI,
    functionName: "getAmountsOut",
    args: [amountIn, path.map(asAddress)],
  })) as bigint[];
  return amounts[amounts.length - 1];
}

/**
 * Price impact in basis points: how much worse the execution rate is than the
 * spot rate implied by reserves. Computed at 1e6x precision to stay in integers.
 */
export function priceImpactBps(amountIn: bigint, amountOut: bigint, reserves: PairReserves): number {
  if (amountIn === 0n || reserves.reserveIn === 0n || reserves.reserveOut === 0n) return 10_000;
  const P = 1_000_000n;
  // spotOut = amountIn * reserveOut / reserveIn (rate before the trade)
  const spotOut = (amountIn * reserves.reserveOut * P) / reserves.reserveIn;
  if (spotOut === 0n) return 10_000;
  const actualScaled = amountOut * P;
  if (actualScaled >= spotOut) return 0;
  // impact bps = (1 - actual/spot) * 10000
  return Number(((spotOut - actualScaled) * 10_000n) / spotOut);
}

export interface HbarUsdPrice {
  /** USD per HBAR, 8 decimals (Chainlink feed precision) */
  priceE8: bigint;
  updatedAt: string;
  ageSeconds: number;
  stale: boolean;
}

/** Chainlink HBAR/USD with a staleness flag (feed updates only hours apart on testnet). */
export async function hbarUsd(
  client: PublicClient,
  maxAgeSeconds = 24 * 3600,
): Promise<HbarUsdPrice> {
  const [, answer, , updatedAt] = (await client.readContract({
    address: asAddress(CHAINLINK_HBAR_USD),
    abi: FEED_ABI,
    functionName: "latestRoundData",
  })) as [bigint, bigint, bigint, bigint, bigint];
  const ageSeconds = Math.max(0, Math.floor(Date.now() / 1000) - Number(updatedAt));
  return {
    priceE8: answer,
    updatedAt: new Date(Number(updatedAt) * 1000).toISOString(),
    ageSeconds,
    stale: ageSeconds > maxAgeSeconds,
  };
}

/** ERC20 facade balance of an HTS token held by `holder` (works over JSON-RPC). */
export async function tokenBalance(client: PublicClient, token: EvmAddress, holder: EvmAddress): Promise<bigint> {
  return (await client.readContract({
    address: asAddress(token),
    abi: ERC20_ABI,
    functionName: "balanceOf",
    args: [asAddress(holder)],
  })) as bigint;
}

export interface TokenMarket {
  token: EvmAddress;
  pair: EvmAddress;
  hbarReserve: bigint; // tinybars of WHBAR in the pool
  tokenReserve: bigint;
  poolLastSyncAt: string;
  /** tokens out for the probe amount of HBAR in */
  probeAmountIn: bigint;
  probeAmountOut: bigint;
  probePriceImpactBps: number;
}

/** Full market picture for one output token paired with WHBAR. */
export async function readMarket(
  client: PublicClient,
  token: EvmAddress,
  probeAmountIn: bigint,
): Promise<TokenMarket> {
  const reserves = await getPairReserves(client, WHBAR_TOKEN, token);
  const out = await quote(client, probeAmountIn, [WHBAR_TOKEN, token]);
  return {
    token,
    pair: reserves.pair,
    hbarReserve: reserves.reserveIn,
    tokenReserve: reserves.reserveOut,
    poolLastSyncAt: reserves.lastSyncAt,
    probeAmountIn,
    probeAmountOut: out,
    probePriceImpactBps: priceImpactBps(probeAmountIn, out, reserves),
  };
}

export function tinybarsToHbar(tinybars: bigint): string {
  const whole = tinybars / HEDERA_TESTNET.tinybarsPerHbar;
  const frac = (tinybars % HEDERA_TESTNET.tinybarsPerHbar).toString().padStart(8, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}
