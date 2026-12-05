/**
 * Deploy ContinuumVault to Hedera testnet (chainId 296) using the compiled
 * forge artifact. Roles come from env keys; limits are 2 HBAR per tx,
 * 10 HBAR per day, allowlist [ATLAS_PAYEE_ADDRESS].
 *
 * Run: pnpm --filter @continuum/contracts exec tsx script-ts/deploy.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";
import { env, hashscanContractUrl, hashscanTxUrl } from "@continuum/shared";
import { GAS, vaultAbi, vaultAbiHash, type VaultDeployment } from "../ts/index.ts";

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TINY = 100_000_000n; // tinybars per HBAR

function addressFromKey(name: string): Address {
  const hex = env.req(name);
  return privateKeyToAccount((hex.startsWith("0x") ? hex : `0x${hex}`) as Hex).address;
}

async function main() {
  const artifactPath = resolve(PACKAGE_DIR, "out/ContinuumVault.sol/ContinuumVault.json");
  const artifact = JSON.parse(readFileSync(artifactPath, "utf8")) as { bytecode: { object: Hex } };

  const recoveryAuthority = addressFromKey("ATLAS_RECOVERY_KEY");
  const guardian = addressFromKey("CONTINUUM_GUARDIAN_KEY");
  const executor = addressFromKey("ATLAS_EXECUTOR_KEY");
  const perTxLimit = 2n * TINY;
  const dailyLimit = 10n * TINY;
  const allowedRecipients = [env.req("ATLAS_PAYEE_ADDRESS") as Address];

  const deployer = privateKeyToAccount(
    (env.req("DEPLOYER_KEY").startsWith("0x") ? env.req("DEPLOYER_KEY") : `0x${env.req("DEPLOYER_KEY")}`) as Hex,
  );
  const transport = http(env.hederaRpcUrl());
  const publicClient = createPublicClient({ chain: hederaTestnet, transport });
  const wallet = createWalletClient({ account: deployer, chain: hederaTestnet, transport });

  console.log(`deployer:           ${deployer.address}`);
  console.log(`recovery authority: ${recoveryAuthority}`);
  console.log(`guardian:           ${guardian}`);
  console.log(`executor:           ${executor}`);
  console.log(`allowlist:          ${allowedRecipients.join(", ")}`);

  const hash = await wallet.deployContract({
    abi: vaultAbi,
    bytecode: artifact.bytecode.object,
    args: [recoveryAuthority, guardian, executor, perTxLimit, dailyLimit, allowedRecipients],
    gas: GAS.deploy,
  });
  console.log(`deploy tx: ${hash}`);
  console.log(`  ${hashscanTxUrl(hash)}`);

  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success" || !receipt.contractAddress) {
    throw new Error(`deployment failed: status=${receipt.status}`);
  }
  const vault = receipt.contractAddress;
  console.log(`vault: ${vault}`);
  console.log(`  ${hashscanContractUrl(vault)}`);

  const deployment: VaultDeployment = {
    vault,
    deployTx: hash,
    deployedAt: new Date().toISOString(),
    constructorArgs: {
      recoveryAuthority,
      guardian,
      executor,
      perTxLimit: perTxLimit.toString(),
      dailyLimit: dailyLimit.toString(),
      allowedRecipients,
    },
    abiHash: vaultAbiHash,
  };
  const outDir = resolve(PACKAGE_DIR, "deployments");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(outDir, "hedera-testnet.json"), JSON.stringify(deployment, null, 2) + "\n");
  console.log(`wrote deployments/hedera-testnet.json`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
