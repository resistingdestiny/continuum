/**
 * Smoke test against the deployed vault on Hedera testnet:
 *  1. executor pays 0.1 HBAR to the allowlisted payee (must succeed)
 *  2. executor tries to pay a random non-allowlisted address with forceSend
 *     (must produce a REAL reverted transaction on chain)
 *
 * Run: pnpm --filter @continuum/contracts exec tsx script-ts/smoke.ts
 */
import { generatePrivateKey } from "viem/accounts";
import { privateKeyToAccount } from "viem/accounts";
import { env } from "@continuum/shared";
import { createExecutorClient, loadDeployment, readVaultState } from "../ts/index.ts";

const TENTH_HBAR = 10_000_000n; // tinybars

async function main() {
  const { vault } = loadDeployment();
  const payee = env.req("ATLAS_PAYEE_ADDRESS");
  const executor = createExecutorClient(env.req("ATLAS_EXECUTOR_KEY"));

  console.log(`vault:    ${vault}`);
  console.log(`executor: ${executor.address}`);
  console.log(`payee:    ${payee}`);

  const ok = await executor.pay(vault, payee, TENTH_HBAR, "smoke: permitted pay");
  console.log(`\n[1] permitted pay -> ${ok.status}`);
  console.log(`    ${ok.url}`);

  const rando = privateKeyToAccount(generatePrivateKey()).address;
  const bad = await executor.pay(vault, rando, TENTH_HBAR, "smoke: forbidden pay (expect revert)", { forceSend: true });
  console.log(`\n[2] non-allowlisted pay -> ${bad.status}`);
  console.log(`    ${bad.url}`);
  console.log(`    ${bad.description ?? ""}`);

  const state = await readVaultState(vault);
  console.log(`\nvault state: balance=${state.balance} spentToday=${state.spentToday} frozen=${state.frozen}`);

  if (ok.status !== "success") throw new Error("permitted pay did not succeed");
  if (bad.status !== "reverted") throw new Error("forbidden pay did not revert on chain");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
