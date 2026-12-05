/**
 * x402 / Hedera payment configuration, read once from the environment.
 * Secrets come only from the root .env via @continuum/shared env helpers.
 */
import { env, loadEnv, HEDERA_TESTNET, type ServiceType } from "@continuum/shared";

export const X402_VERSION = 2;
export const EXACT_SCHEME = "exact";
/** HBAR as an x402 asset id; amounts are tinybars (1e8 = 1 HBAR). */
export const HBAR_ASSET = "0.0.0";
export const HBAR_DECIMALS = 8;
export const HEDERA_NETWORK = HEDERA_TESTNET.caip2; // "hedera:testnet"

export const DEFAULT_FACILITATOR_URL = "https://api.testnet.blocky402.com";
export const FALLBACK_FACILITATOR_URL = "https://x402.org/facilitator";

export interface GateConfig {
  network: typeof HEDERA_NETWORK;
  /** Hedera account that receives payments (Continuum business account). */
  payTo: string;
  /** remote = HTTP facilitator (Blocky402 default); local = in-process, we pay the network fees. */
  facilitatorMode: "remote" | "local";
  facilitatorUrl: string;
  /** Facilitator HTTP call timeout; a hanging settle must not hang the API. */
  facilitatorTimeoutMs: number;
  /** How long to poll the mirror node for settlement confirmation. */
  confirmTimeoutMs: number;
  /** Price per gated service, tinybars as decimal strings. */
  prices: Record<Exclude<ServiceType, "external_input">, string>;
  maxTimeoutSeconds: number;
}

export function loadGateConfig(): GateConfig {
  const price = (name: string, def: string): string => {
    const v = env.opt(name) ?? def;
    if (!/^\d+$/.test(v) || BigInt(v) <= 0n) throw new Error(`${name} must be a positive integer of tinybars`);
    return v;
  };
  const mode = (env.opt("X402_FACILITATOR") ?? "remote").toLowerCase();
  return {
    network: HEDERA_NETWORK,
    payTo: env.req("CONTINUUM_ACCOUNT_ID"),
    facilitatorMode: mode === "local" ? "local" : "remote",
    facilitatorUrl: (env.opt("X402_FACILITATOR_URL") ?? DEFAULT_FACILITATOR_URL).replace(/\/+$/, ""),
    facilitatorTimeoutMs: Number(env.opt("X402_FACILITATOR_TIMEOUT_MS") ?? 45_000),
    confirmTimeoutMs: Number(env.opt("X402_CONFIRM_TIMEOUT_MS") ?? 20_000),
    prices: {
      security_assessment: price("PRICE_ASSESSMENT", "100000000"),
      recovery_exercise: price("PRICE_RECOVERY", "500000000"),
      attestation_verification: price("PRICE_VERIFY", "10000000"),
    },
    maxTimeoutSeconds: 120,
  };
}

/**
 * All builder-controlled Hedera account ids: every *_ACCOUNT_ID in .env, the
 * BUILDER_ACCOUNT_IDS comma list, and KNOWN_BUILDER_ACCOUNTS (accounts that
 * funded the builder accounts; revenue from them or their descendants is demo,
 * never external).
 */
export const KNOWN_BUILDER_ACCOUNTS: readonly string[] = ["0.0.10348741"];

/**
 * Input sellers known without a local ledger row. The first is the testnet
 * market-data seller Continuum buys from; env can add more.
 */
export const KNOWN_INPUT_SELLERS: readonly string[] = ["0.0.11716440"];

/**
 * Extra x402 input sellers, beyond the payTo accounts already stored on
 * recorded paid-input entries. Comma-separated Hedera account ids.
 */
export function configuredInputSellers(): Set<string> {
  loadEnv();
  const ids = new Set<string>(KNOWN_INPUT_SELLERS);
  for (const id of (process.env.X402_INPUT_SELLERS ?? "").split(",")) {
    const v = id.trim();
    if (/^\d+\.\d+\.\d+$/.test(v)) ids.add(v);
  }
  return ids;
}

export function builderAccountIds(): Set<string> {
  loadEnv();
  const ids = new Set<string>(KNOWN_BUILDER_ACCOUNTS);
  for (const id of (process.env.BUILDER_ACCOUNT_IDS ?? "").split(",")) {
    const v = id.trim();
    if (/^\d+\.\d+\.\d+$/.test(v)) ids.add(v);
  }
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.endsWith("_ACCOUNT_ID") || !v) continue;
    const id = v.trim().split(/\s+/)[0];
    if (/^\d+\.\d+\.\d+$/.test(id)) ids.add(id);
  }
  return ids;
}
