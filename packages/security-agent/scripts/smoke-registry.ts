/**
 * Smoke: register Atlas from env, read the real vault on Hedera testnet, and
 * run the full posture assessment (mirror node + ENS when available).
 * Read-only; costs nothing.
 *
 *   pnpm exec tsx packages/security-agent/scripts/smoke-registry.ts
 */
import { registerAtlasFromEnv } from "../src/registry.ts";
import { assessAgent } from "../src/assess.ts";

const agent = await registerAtlasFromEnv();
if (!agent) {
  console.log("ATLAS_VAULT_ADDRESS not set; nothing to register yet.");
  process.exit(0);
}
console.log("Registered:", JSON.stringify({ ...agent, policy: agent.policy }, null, 2));

const posture = await assessAgent(agent.agentId, (e) => console.log(`[${e.status}] ${e.step}: ${e.title}`));
console.log(JSON.stringify(posture, null, 2));
