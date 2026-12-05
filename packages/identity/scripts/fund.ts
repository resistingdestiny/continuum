/**
 * Distribute small amounts of Sepolia ETH from ENS_FUNDER_PK to the ENS key holders.
 * Idempotent: tops up each key to TARGET wei. Polls for funder balance with --wait.
 * Usage: pnpm exec tsx packages/identity/scripts/fund.ts [--wait]
 */
import { formatEther, parseEther } from "viem";
import { env, sepoliaTxUrl } from "@continuum/shared";
import { ensKeys, sepoliaPublicClient } from "../src/index.ts";

const TARGET = parseEther("0.02");
const TOP_UP = parseEther("0.03");

async function main() {
  const wait = process.argv.includes("--wait");
  const client = sepoliaPublicClient();
  const funder = ensKeys.funder();
  const recipients = [
    ["CONTINUUM_ENS_CONTROLLER", ensKeys.continuumController().account.address],
    ["CONTINUUM_ENS_OPERATOR", ensKeys.continuumOperator().account.address],
    ["ATLAS_ENS_CONTROLLER", ensKeys.atlasController().account.address],
  ] as const;

  for (;;) {
    const funderBal = await client.getBalance({ address: funder.account.address });
    console.log(`funder ${funder.account.address}: ${formatEther(funderBal)} ETH`);
    if (funderBal === 0n) {
      if (!wait) {
        console.log("Funder has no Sepolia ETH yet. Re-run later or with --wait to poll.");
        return;
      }
      await new Promise((r) => setTimeout(r, 60_000));
      continue;
    }
    for (const [name, address] of recipients) {
      const bal = await client.getBalance({ address });
      if (bal >= TARGET) {
        console.log(`${name} ${address}: ${formatEther(bal)} ETH (ok)`);
        continue;
      }
      const hash = await funder.client.sendTransaction({
        account: funder.account as never,
        chain: undefined,
        to: address,
        value: TOP_UP,
      });
      const receipt = await client.waitForTransactionReceipt({ hash });
      console.log(`${name} ${address}: topped up ${formatEther(TOP_UP)} ETH -> ${sepoliaTxUrl(hash)} (${receipt.status})`);
    }
    return;
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
