/**
 * Deploy ContinuumVaultDefi to Hedera testnet, wire the allowlists, fund the vault,
 * and associate it with SAUCE + USDC so it can receive swap output.
 *
 * Usage: pnpm --filter @continuum/contracts exec tsx script-ts/deploy-defi.ts
 * Reads keys only via @continuum/shared env; never prints them.
 * Writes the deployment record to packages/defi/deployments/defi-vault.json.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";
import {
  env,
  hashscanContractUrl,
  hashscanTxUrl,
  HEDERA_TESTNET,
  type EvmAddress,
} from "@continuum/shared";

const HERE = dirname(fileURLToPath(import.meta.url));

const DEPLOY_ABI = parseAbi([
  "constructor(address recoveryAuthority, address guardian, address executor, uint256 perTxLimit, uint256 dailyLimit, address[] allowed, address[] routers, address[] tokens)",
  "function associateToken(address token)",
  "function executor() view returns (address)",
  "function guardian() view returns (address)",
  "function recoveryAuthority() view returns (address)",
  "function allowedRouters() view returns (address[])",
  "function allowedTokens() view returns (address[])",
]);

const SAUCERSWAP_V1_ROUTER = "0x0000000000000000000000000000000000004b40";
const WHBAR_TOKEN = "0x0000000000000000000000000000000000003aD2";
const SAUCE_TOKEN = "0x0000000000000000000000000000000000120f46";
const USDC_TOKEN = "0x0000000000000000000000000000000000068cDa";

const PER_TX_LIMIT = 10n * HEDERA_TESTNET.tinybarsPerHbar; // 10 HBAR
const DAILY_LIMIT = 25n * HEDERA_TESTNET.tinybarsPerHbar; // 25 HBAR
const VAULT_FUNDING = 30n * HEDERA_TESTNET.tinybarsPerHbar; // 30 HBAR treasury float

const key = (name: string) => {
  const raw = env.req(name);
  return (raw.startsWith("0x") ? raw : `0x${raw}`) as `0x${string}`;
};

async function main() {
  const artifact = JSON.parse(
    readFileSync(resolve(HERE, "../out/ContinuumVaultDefi.sol/ContinuumVaultDefi.json"), "utf8"),
  ) as { bytecode: { object: `0x${string}` } };

  const deployer = privateKeyToAccount(key("DEPLOYER_KEY"));
  const recovery = privateKeyToAccount(key("ATLAS_RECOVERY_KEY"));
  const guardian = privateKeyToAccount(key("CONTINUUM_GUARDIAN_KEY"));
  const executor = privateKeyToAccount(key("ATLAS_EXECUTOR_KEY"));
  const payee = env.req("ATLAS_PAYEE_ADDRESS") as EvmAddress;

  const transport = http(env.hederaRpcUrl());
  const publicClient = createPublicClient({ chain: hederaTestnet, transport });
  const deployerWallet = createWalletClient({ account: deployer, chain: hederaTestnet, transport });

  const deployerBalance = await publicClient.getBalance({ address: deployer.address });
  console.log(`deployer ${deployer.address} balance: ${Number(deployerBalance) / 1e18} HBAR`);
  if (deployerBalance < (VAULT_FUNDING * 10_000_000_000n * 11n) / 10n) {
    throw new Error("deployer balance too low to fund the vault plus gas");
  }

  console.log("deploying ContinuumVaultDefi...");
  const hash = await deployerWallet.deployContract({
    abi: DEPLOY_ABI,
    bytecode: artifact.bytecode.object,
    args: [
      recovery.address,
      guardian.address,
      executor.address,
      PER_TX_LIMIT,
      DAILY_LIMIT,
      [payee as `0x${string}`],
      [SAUCERSWAP_V1_ROUTER],
      [WHBAR_TOKEN, SAUCE_TOKEN, USDC_TOKEN],
    ],
    gas: 4_000_000n,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
  const vault = receipt.contractAddress;
  if (!vault || receipt.status !== "success") throw new Error(`deploy failed: ${hash}`);
  console.log(`vault: ${vault}`);
  console.log(`deploy tx: ${hashscanTxUrl(hash)}`);
  console.log(`contract: ${hashscanContractUrl(vault)}`);

  // read back the wiring (confirm on-chain state, not assumptions)
  const [onchainExecutor, onchainGuardian, onchainRecovery, routers, tokens] = await Promise.all([
    publicClient.readContract({ address: vault, abi: DEPLOY_ABI, functionName: "executor" }),
    publicClient.readContract({ address: vault, abi: DEPLOY_ABI, functionName: "guardian" }),
    publicClient.readContract({ address: vault, abi: DEPLOY_ABI, functionName: "recoveryAuthority" }),
    publicClient.readContract({ address: vault, abi: DEPLOY_ABI, functionName: "allowedRouters" }),
    publicClient.readContract({ address: vault, abi: DEPLOY_ABI, functionName: "allowedTokens" }),
  ]);
  console.log(`confirmed executor=${onchainExecutor} guardian=${onchainGuardian} recovery=${onchainRecovery}`);
  console.log(`confirmed routers=${routers} tokens=${tokens}`);

  console.log(`funding vault with 30 HBAR...`);
  const fundHash = await deployerWallet.sendTransaction({
    to: vault,
    value: VAULT_FUNDING * 10_000_000_000n, // JSON-RPC value is weibars (18dp)
    gas: 100_000n,
  });
  const fundReceipt = await publicClient.waitForTransactionReceipt({ hash: fundHash, timeout: 120_000 });
  if (fundReceipt.status !== "success") throw new Error(`funding failed: ${fundHash}`);
  console.log(`fund tx: ${hashscanTxUrl(fundHash)}`);

  // associate SAUCE + USDC with the vault via the recovery authority
  const recoveryWallet = createWalletClient({ account: recovery, chain: hederaTestnet, transport });
  const assocTxs: string[] = [];
  for (const token of [SAUCE_TOKEN, USDC_TOKEN]) {
    console.log(`associating ${token}...`);
    const h = await recoveryWallet.writeContract({
      address: vault,
      abi: DEPLOY_ABI,
      functionName: "associateToken",
      args: [token as `0x${string}`],
      gas: 1_000_000n,
    });
    const r = await publicClient.waitForTransactionReceipt({ hash: h, timeout: 120_000 });
    if (r.status !== "success") throw new Error(`associate ${token} failed: ${h}`);
    assocTxs.push(h);
    console.log(`associate tx: ${hashscanTxUrl(h)}`);
  }

  const balance = await publicClient.getBalance({ address: vault });
  const record = {
    network: "hedera-testnet",
    vault,
    deployedAt: new Date().toISOString(),
    deployTx: hash,
    fundTx: fundHash,
    associateTxs: assocTxs,
    recoveryAuthority: recovery.address,
    guardian: guardian.address,
    executor: executor.address,
    perTxLimitTinybars: PER_TX_LIMIT.toString(),
    dailyLimitTinybars: DAILY_LIMIT.toString(),
    routers: [SAUCERSWAP_V1_ROUTER],
    tokens: [WHBAR_TOKEN, SAUCE_TOKEN, USDC_TOKEN],
    fundedTinybars: (balance / 10_000_000_000n).toString(),
    urls: { contract: hashscanContractUrl(vault), deploy: hashscanTxUrl(hash) },
  };
  const outDir = resolve(HERE, "../../defi/deployments");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(outDir, "defi-vault.json"), JSON.stringify(record, null, 2) + "\n");
  console.log(`vault balance: ${Number(balance) / 1e18} HBAR`);
  console.log(`wrote packages/defi/deployments/defi-vault.json`);
  console.log(`\nSet DEFI_VAULT_ADDRESS=${vault} to point the agent at this vault.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
