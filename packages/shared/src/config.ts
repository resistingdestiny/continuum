/**
 * Central env loading. Every package reads configuration through here so names stay
 * consistent. Service secrets live in the git-ignored root .env (see .env.example).
 * Keys that only setup and deploy scripts use live in a separate git-ignored .env.owner
 * (see .env.owner.example), loaded only when a script runs with CONTINUUM_OWNER_ENV=1,
 * and the API refuses to start if any of them is in its environment.
 * Never log values from this object.
 */
import { existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
let loaded = false;

/** Keys used only by setup and deploy scripts. Never in .env, never in a service's environment. */
export const OWNER_SCRIPT_KEYS = [
  "DEPLOYER_KEY",
  "ATLAS_RECOVERY_KEY",
  "CONTINUUM_ENS_CONTROLLER_PK",
  "ATLAS_ENS_CONTROLLER_PK",
  "ENS_FUNDER_PK",
] as const;

export function loadEnv(): void {
  if (loaded) return;
  loaded = true;
  const p = resolve(ROOT, ".env");
  if (existsSync(p)) process.loadEnvFile(p);
  if (process.env.CONTINUUM_OWNER_ENV === "1") {
    const o = resolve(ROOT, ".env.owner");
    if (existsSync(o)) process.loadEnvFile(o);
  }
}

/** Long-lived services call this first: refuse to run with owner or script keys present. */
export function assertNoOwnerKeys(service: string): void {
  loadEnv();
  const present = OWNER_SCRIPT_KEYS.filter((k) => (process.env[k] ?? "").trim() !== "");
  if (present.length > 0) {
    throw new Error(
      `${service} will not start with ${present.join(", ")} in its environment. ` +
        "These keys belong in .env.owner and are loaded only by scripts (CONTINUUM_OWNER_ENV=1).",
    );
  }
}

function opt(name: string): string | undefined {
  loadEnv();
  const v = process.env[name];
  return v && v.trim() !== "" ? v.trim() : undefined;
}
export function req(name: string): string {
  const v = opt(name);
  if (!v) {
    if ((OWNER_SCRIPT_KEYS as readonly string[]).includes(name)) {
      throw new Error(`Missing ${name}: it lives in .env.owner; run this script with CONTINUUM_OWNER_ENV=1 (see .env.owner.example)`);
    }
    throw new Error(`Missing required env var ${name} (see .env.example)`);
  }
  return v;
}

export const env = {
  opt,
  req,
  repoRoot: ROOT,
  // Hedera
  hederaRpcUrl: () => opt("HEDERA_RPC_URL") ?? "https://testnet.hashio.io/api",
  mirrorNodeUrl: () => opt("HEDERA_MIRROR_URL") ?? "https://testnet.mirrornode.hedera.com",
  // Sepolia
  sepoliaRpcUrl: () => opt("SEPOLIA_RPC_URL") ?? "https://ethereum-sepolia-rpc.publicnode.com",
  // API
  apiPort: () => Number(opt("API_PORT") ?? 8790),
  publicApiBase: () => opt("PUBLIC_API_BASE") ?? `http://127.0.0.1:${Number(opt("API_PORT") ?? 8790)}`,
  // LLM (OpenAI-compatible)
  llm: () => ({
    baseUrl: opt("LLM_BASE_URL") ?? "https://api.x.ai/v1",
    apiKey: opt("LLM_API_KEY"),
    model: opt("LLM_MODEL") ?? "grok-4.5",
  }),
};
