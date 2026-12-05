/**
 * Central env loading. Every package reads configuration through here so names stay
 * consistent. Secrets live only in the git-ignored root .env (see .env.example).
 * Never log values from this object.
 */
import { existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
let loaded = false;

export function loadEnv(): void {
  if (loaded) return;
  loaded = true;
  const p = resolve(ROOT, ".env");
  if (existsSync(p)) process.loadEnvFile(p);
}

function opt(name: string): string | undefined {
  loadEnv();
  const v = process.env[name];
  return v && v.trim() !== "" ? v.trim() : undefined;
}
export function req(name: string): string {
  const v = opt(name);
  if (!v) throw new Error(`Missing required env var ${name} (see .env.example)`);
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
