/**
 * Fund the deployed vault with 40 HBAR from the Atlas recovery authority.
 *
 * Run: pnpm --filter @continuum/contracts exec tsx script-ts/fund.ts
 */
import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";
import { env, hashscanTxUrl } from "@continuum/shared";
import { GAS, loadDeployment, readVaultState, tinybarsToWeibars } from "../ts/index.ts";

const FUND_TINYBARS = 4_000_000_000n; // 40 HBAR

async function main() {
  const { vault } = loadDeployment();
  const keyHex = env.req("ATLAS_RECOVERY_KEY");
  const account = privateKeyToAccount((keyHex.startsWith("0x") ? keyHex : `0x${keyHex}`) as Hex);
  const transport = http(env.hederaRpcUrl());
  const publicClient = createPublicClient({ chain: hederaTestnet, transport });
  const wallet = createWalletClient({ account, chain: hederaTestnet, transport });

  const before = await readVaultState(vault);
  console.log(`vault ${vault} balance before: ${before.balance} tinybars`);

  const hash = await wallet.sendTransaction({
    account,
    chain: hederaTestnet,
    to: vault as Address,
    value: tinybarsToWeibars(FUND_TINYBARS),
    gas: GAS.transfer,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`funding tx reverted: ${hash}`);
  console.log(`funded 40 HBAR: ${hashscanTxUrl(hash)}`);

  const after = await readVaultState(vault);
  console.log(`vault balance after: ${after.balance} tinybars`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
