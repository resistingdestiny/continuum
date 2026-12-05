/**
 * Deploy the FINAL ContinuumVaultDefi demo vault to Hedera testnet (chainId 296).
 *
 * Roles: DEFI_VAULT_RECOVERY_ADDRESS is the owner's recovery authority, given as an
 * ADDRESS only: the owner's key never reaches this machine, and the script refuses an
 * address that matches any key it can see. CONTINUUM_GUARDIAN_KEY gives the guardian,
 * ATLAS_EXECUTOR_KEY (or DEFI_VAULT_EXECUTOR_ADDRESS, see below) the executor;
 * DEPLOYER_KEY pays. The vault allowlists ATLAS_PAYEE_ADDRESS for payments, the
 * SaucerSwap V1 router, and WHBAR + USDC for swaps. Limits: 2 HBAR per tx, 10 HBAR per
 * day, plus a USDC daily limit for token->hbar swaps, set in the constructor. The vault
 * is funded with DEFI_VAULT_FUNDING_HBAR (default 30) and associated with USDC by the
 * executor (topped up from the deployer when it cannot cover the call), so the owner
 * signs nothing at deploy.
 *
 * Usage:
 *   pnpm --filter @continuum/contracts exec tsx script-ts/deploy-defi.ts [--out <path>]
 * Default output: packages/contracts/deployments/hedera-testnet-defi.json
 * (never overwrites hedera-testnet.json).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, getAddress, http, keccak256, parseAbi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";
import { env, hashscanContractUrl, hashscanTxUrl, HEDERA_TESTNET } from "@continuum/shared";

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TINY = HEDERA_TESTNET.tinybarsPerHbar;
const WEI_PER_TINY = 10_000_000_000n;

const ABI = parseAbi([
  "constructor(address recoveryAuthority, address guardian, address executor, uint256 perTxLimit, uint256 dailyLimit, address[] allowed, address[] routers, address[] tokens, uint256[] tokenLimits)",
  "function associateToken(address token)",
  "function executor() view returns (address)",
  "function guardian() view returns (address)",
  "function recoveryAuthority() view returns (address)",
  "function allowedRouters() view returns (address[])",
  "function allowedTokens() view returns (address[])",
  "function tokenDailyLimit(address token) view returns (uint256)",
]);

const SAUCERSWAP_V1_ROUTER = "0x0000000000000000000000000000000000004b40" as Address;
const WHBAR_TOKEN = "0x0000000000000000000000000000000000003aD2" as Address;
const USDC_TOKEN = "0x0000000000000000000000000000000000068cDa" as Address;

const PER_TX_LIMIT = 2n * TINY; // 2 HBAR
const DAILY_LIMIT = 10n * TINY; // 10 HBAR
/** USDC (6dp) per-day budget for token->hbar swaps; about 11 HBAR of value */
const USDC_DAILY_LIMIT = 500_000n;
/** HTS association used ~736k gas (~1.45 HBAR at testnet prices); limit kept close to use. */
const ASSOCIATE_GAS = 800_000n;
/** Executor HBAR wanted before associating: the association plus a 2 HBAR operating float. */
const EXECUTOR_TARGET_TINYBARS = 36n * TINY / 10n;

function hexKey(v: string): Hex {
  return (v.startsWith("0x") ? v : `0x${v}`) as Hex;
}

/** Every address this machine can sign for: env keys and the Atlas keystore. */
function addressesWeHold(): Set<string> {
  const held = new Set<string>();
  for (const [name, value] of Object.entries(process.env)) {
    if (!value || !/(_KEY|_PK)$/.test(name)) continue;
    try {
      held.add(privateKeyToAccount(hexKey(value.trim())).address.toLowerCase());
    } catch {
      // not an EVM private key (API keys, Hedera DER keys)
    }
  }
  const ks = resolve(PACKAGE_DIR, "../../data/keystore/atlas.json");
  if (existsSync(ks)) {
    const data = JSON.parse(readFileSync(ks, "utf8")) as { keys: Record<string, unknown> };
    for (const a of Object.keys(data.keys ?? {})) held.add(a.toLowerCase());
  }
  return held;
}

/** The executor's key: from the Atlas keystore for a carried-over executor, else ATLAS_EXECUTOR_KEY. */
function executorKey(executor: Address, carriedOver: boolean): Hex {
  if (!carriedOver) return hexKey(env.req("ATLAS_EXECUTOR_KEY"));
  const ks = resolve(PACKAGE_DIR, "../../data/keystore/atlas.json");
  const data = JSON.parse(readFileSync(ks, "utf8")) as { keys: Record<string, { key: string }> };
  const entry = Object.entries(data.keys).find(([a]) => a.toLowerCase() === executor.toLowerCase());
  if (!entry) throw new Error(`executor ${executor} is not in the Atlas keystore`);
  return hexKey(entry[1].key);
}

function sourceCommit(): { commit: string; dirty: boolean } {
  const git = (args: string[]) => execFileSync("git", args, { cwd: PACKAGE_DIR, encoding: "utf8" }).trim();
  return { commit: git(["rev-parse", "HEAD"]), dirty: git(["status", "--porcelain", "--", "src"]).length > 0 };
}

function addressFromKey(name: string): Address {
  const hex = env.req(name);
  return privateKeyToAccount((hex.startsWith("0x") ? hex : `0x${hex}`) as Hex).address;
}

function outPath(): string {
  const i = process.argv.indexOf("--out");
  if (i >= 0 && process.argv[i + 1]) return resolve(process.cwd(), process.argv[i + 1]);
  return resolve(PACKAGE_DIR, "deployments/hedera-testnet-defi.json");
}

async function main() {
  const artifact = JSON.parse(
    readFileSync(resolve(PACKAGE_DIR, "out/ContinuumVaultDefi.sol/ContinuumVaultDefi.json"), "utf8"),
  ) as { bytecode: { object: Hex } };

  const deployer = privateKeyToAccount(
    (env.req("DEPLOYER_KEY").startsWith("0x") ? env.req("DEPLOYER_KEY") : `0x${env.req("DEPLOYER_KEY")}`) as Hex,
  );
  // The owner's recovery authority: an address only, never a key we hold.
  const recoveryAuthority = getAddress(env.req("DEFI_VAULT_RECOVERY_ADDRESS"));
  if (addressesWeHold().has(recoveryAuthority.toLowerCase())) {
    throw new Error(`DEFI_VAULT_RECOVERY_ADDRESS ${recoveryAuthority} matches a key on this machine; the owner key must stay off it. Not deploying`);
  }
  const guardian = addressFromKey("CONTINUUM_GUARDIAN_KEY");
  // DEFI_VAULT_EXECUTOR_ADDRESS starts a replacement vault on the executor Atlas already runs,
  // so the agent's live key carries over; otherwise the original executor key from env.
  const executorOverride = env.opt("DEFI_VAULT_EXECUTOR_ADDRESS");
  const executor = executorOverride ? getAddress(executorOverride) : addressFromKey("ATLAS_EXECUTOR_KEY");
  const payee = env.req("ATLAS_PAYEE_ADDRESS") as Address;
  const fundingHbar = BigInt(env.opt("DEFI_VAULT_FUNDING_HBAR") ?? "30");

  const transport = http(env.hederaRpcUrl());
  const publicClient = createPublicClient({ chain: hederaTestnet, transport });
  const deployerWallet = createWalletClient({ account: deployer, chain: hederaTestnet, transport });

  if (executorOverride) {
    // The override must be the executor the current vault runs right now, not a revoked or foreign key.
    const previousVault = getAddress(env.req("ATLAS_VAULT_ADDRESS"));
    const viewAbi = parseAbi(["function executor() view returns (address)", "function isRevoked(address) view returns (bool)"]);
    const [current, revoked] = await Promise.all([
      publicClient.readContract({ address: previousVault, abi: viewAbi, functionName: "executor" }),
      publicClient.readContract({ address: previousVault, abi: viewAbi, functionName: "isRevoked", args: [executor] }),
    ]);
    if (getAddress(current) !== executor || revoked) {
      throw new Error(`DEFI_VAULT_EXECUTOR_ADDRESS ${executor} is not the active executor of ${previousVault} (active ${current}, revoked ${revoked}); not deploying`);
    }
    console.log(`executor carried over from ${previousVault} (active, not revoked)`);
    const roleAbi = parseAbi(["function recoveryAuthority() view returns (address)", "function guardian() view returns (address)"]);
    const [oldRecovery, oldGuardian] = await Promise.all([
      publicClient.readContract({ address: previousVault, abi: roleAbi, functionName: "recoveryAuthority" }),
      publicClient.readContract({ address: previousVault, abi: roleAbi, functionName: "guardian" }),
    ]);
    if ([oldRecovery, oldGuardian, current].some((a) => getAddress(a) === recoveryAuthority)) {
      throw new Error(`DEFI_VAULT_RECOVERY_ADDRESS ${recoveryAuthority} already holds a role on ${previousVault}; use a fresh owner key. Not deploying`);
    }
  }
  const executorAccount = privateKeyToAccount(executorKey(executor, !!executorOverride));
  if (executorAccount.address !== executor) throw new Error("executor key does not match the executor address");
  const executorWallet = createWalletClient({ account: executorAccount, chain: hederaTestnet, transport });

  console.log(`deployer:           ${deployer.address}`);
  console.log(`recovery authority: ${recoveryAuthority}`);
  console.log(`guardian:           ${guardian}`);
  console.log(`executor:           ${executor}`);
  console.log(`allowlist:          ${payee}`);
  console.log(`routers:            ${SAUCERSWAP_V1_ROUTER}`);
  console.log(`tokens:             ${WHBAR_TOKEN}, ${USDC_TOKEN}`);

  const deployerBalance = await publicClient.getBalance({ address: deployer.address });
  if (deployerBalance < fundingHbar * TINY * WEI_PER_TINY) {
    throw new Error(`deployer balance ${Number(deployerBalance) / 1e18} HBAR cannot fund ${fundingHbar} HBAR`);
  }

  console.log("deploying ContinuumVaultDefi...");
  const hash = await deployerWallet.deployContract({
    abi: ABI,
    bytecode: artifact.bytecode.object,
    args: [recoveryAuthority, guardian, executor, PER_TX_LIMIT, DAILY_LIMIT, [payee], [SAUCERSWAP_V1_ROUTER], [WHBAR_TOKEN, USDC_TOKEN], [0n, USDC_DAILY_LIMIT]],
    gas: 4_000_000n,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
  const vault = receipt.contractAddress;
  if (!vault || receipt.status !== "success") throw new Error(`deployment failed: ${hash}`);
  console.log(`vault: ${vault}`);
  console.log(`deploy tx: ${hashscanTxUrl(hash)}`);

  // confirm wiring on chain, not from the constructor args we sent
  const [onchainExecutor, onchainGuardian, onchainRecovery, routers, tokens] = await Promise.all([
    publicClient.readContract({ address: vault, abi: ABI, functionName: "executor" }),
    publicClient.readContract({ address: vault, abi: ABI, functionName: "guardian" }),
    publicClient.readContract({ address: vault, abi: ABI, functionName: "recoveryAuthority" }),
    publicClient.readContract({ address: vault, abi: ABI, functionName: "allowedRouters" }),
    publicClient.readContract({ address: vault, abi: ABI, functionName: "allowedTokens" }),
  ]);
  console.log(`confirmed executor=${onchainExecutor} guardian=${onchainGuardian} recovery=${onchainRecovery}`);
  console.log(`confirmed routers=${routers.join(",")} tokens=${tokens.join(",")}`);

  console.log(`funding vault with ${fundingHbar} HBAR...`);
  const fundHash = await deployerWallet.sendTransaction({
    to: vault,
    value: fundingHbar * TINY * WEI_PER_TINY, // JSON-RPC value is weibars (18dp)
    gas: 100_000n,
  });
  const fundReceipt = await publicClient.waitForTransactionReceipt({ hash: fundHash, timeout: 120_000 });
  if (fundReceipt.status !== "success") throw new Error(`funding failed: ${fundHash}`);
  console.log(`fund tx: ${hashscanTxUrl(fundHash)}`);

  // The executor associates (it may; the owner key is not here). Top it up first if needed.
  let executorTopUpTx: Hex | undefined;
  const executorBalance = (await publicClient.getBalance({ address: executor })) / WEI_PER_TINY;
  if (executorBalance < EXECUTOR_TARGET_TINYBARS) {
    const topUp = EXECUTOR_TARGET_TINYBARS - executorBalance;
    console.log(`topping up executor by ${Number(topUp) / 1e8} HBAR for the association...`);
    // A transfer to an address with no Hedera account creates one (lazy create), which costs far more gas.
    const exists = (await fetch(`${HEDERA_TESTNET.mirrorNodeUrl}/api/v1/accounts/${executor}`)).ok;
    executorTopUpTx = await deployerWallet.sendTransaction({ to: executor, value: topUp * WEI_PER_TINY, gas: exists ? 100_000n : 1_000_000n });
    const r = await publicClient.waitForTransactionReceipt({ hash: executorTopUpTx, timeout: 120_000 });
    if (r.status !== "success") throw new Error(`executor top-up failed: ${executorTopUpTx}`);
  }
  console.log("associating USDC (signed by the executor)...");
  const assocHash = await executorWallet.writeContract({
    address: vault,
    abi: ABI,
    functionName: "associateToken",
    args: [USDC_TOKEN],
    gas: ASSOCIATE_GAS,
  });
  const assocReceipt = await publicClient.waitForTransactionReceipt({ hash: assocHash, timeout: 120_000 });
  if (assocReceipt.status !== "success") throw new Error(`associate failed: ${assocHash}`);
  console.log(`associate tx: ${hashscanTxUrl(assocHash)}`);

  const confirmedLimit = await publicClient.readContract({ address: vault, abi: ABI, functionName: "tokenDailyLimit", args: [USDC_TOKEN] });
  if (confirmedLimit !== USDC_DAILY_LIMIT) throw new Error("token daily limit readback mismatch");

  const balance = await publicClient.getBalance({ address: vault });
  const code = await publicClient.getBytecode({ address: vault });
  if (!code) throw new Error("no runtime bytecode at the vault address");
  const source = sourceCommit();
  const record = {
    network: "hedera-testnet",
    vault,
    deployedAt: new Date().toISOString(),
    deployTx: hash,
    fundTx: fundHash,
    associateTx: assocHash,
    executorTopUpTx,
    sourceCommit: source.commit,
    sourceDirty: source.dirty,
    runtimeBytecodeHash: keccak256(code),
    constructorArgs: {
      recoveryAuthority,
      guardian,
      executor,
      perTxLimit: PER_TX_LIMIT.toString(),
      dailyLimit: DAILY_LIMIT.toString(),
      allowedRecipients: [payee],
      routers: [SAUCERSWAP_V1_ROUTER],
      tokens: [WHBAR_TOKEN, USDC_TOKEN],
      tokenLimits: ["0", USDC_DAILY_LIMIT.toString()],
    },
    tokenDailyLimits: { [USDC_TOKEN]: USDC_DAILY_LIMIT.toString() },
    fundedTinybars: (balance / WEI_PER_TINY).toString(),
    urls: { contract: hashscanContractUrl(vault), deploy: hashscanTxUrl(hash) },
  };
  const out = outPath();
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(record, null, 2) + "\n");
  console.log(`vault balance: ${Number(balance) / 1e18} HBAR`);
  console.log(`wrote ${out}`);
  console.log(`\nATLAS_VAULT_ADDRESS=${vault}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
