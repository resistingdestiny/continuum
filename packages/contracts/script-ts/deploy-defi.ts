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
 *   CONTINUUM_OWNER_ENV=1 pnpm --filter @continuum/contracts exec tsx script-ts/deploy-defi.ts --check-only
 *   CONTINUUM_OWNER_ENV=1 pnpm --filter @continuum/contracts exec tsx script-ts/deploy-defi.ts --out deployments/<name>.json
 * CONTINUUM_OWNER_ENV=1 loads .env.owner, so the held-key check also sees the deploy and ENS keys.
 * Needs forge (on PATH or in ~/.foundry/bin): the script builds the contract itself.
 * --check-only runs every check (owner address, executor, artifact, balance) and stops before
 * any transaction. A deploy needs --out: a new file inside deployments/, never an existing one.
 * The script runs `forge build` and refuses an artifact whose sources differ from src/, and
 * funds the vault only after its on-chain code and roles match what was intended.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  formatUnits,
  getAddress,
  getContractAddress,
  http,
  keccak256,
  parseAbi,
  toHex,
  type Address,
  type Hex,
} from "viem";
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
  "function perTxLimit() view returns (uint256)",
  "function dailyLimit() view returns (uint256)",
  "function allowedRecipients() view returns (address[])",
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

/** Every vault this project has deployed on testnet. A new owner must hold no role on any of them. */
const KNOWN_VAULTS: Address[] = [
  "0xaa371836a5af0f049e32be72ddeb81a865610b4a",
  "0x8eea840badea6049e5161079515c22669c5356a9",
  "0xfb5995f10ba5e4307e9a6b381cdd710573b9d439",
  "0x077128e0f8ac3c09e3a54352f9c86ab0446870c8",
  "0xd2ae0c51bd7643e1f362aacda1bbb90e07cfbefb",
  "0x9da0326f5c0daa304145a1ade110941b1365d64b",
];
/** Keys being retired: never acceptable as a new owner, whether or not this machine still holds them. */
const RETIRED_KEYS = ["0x317b775c4f851445fe5eef5d0c2da3b6753be555"];

function hexKey(v: string): Hex {
  return (v.startsWith("0x") ? v : `0x${v}`) as Hex;
}

/** Hedera DER prefix of an ECDSA secp256k1 private key; the raw key is the 32 bytes after it. */
const DER_ECDSA_PREFIX = "3030020100300706052b8104000a04220420";
const KEYSTORE = resolve(PACKAGE_DIR, "../../data/keystore/atlas.json");
const fmt = (wei: bigint) => `${formatUnits(wei, 18)} HBAR`;

/**
 * The held-key check is only as good as the environment it sees. Deploy and ENS keys live in
 * .env.owner; require that every key named there is loaded, so none of them can be missed.
 */
function requireOwnerEnv(): void {
  if (process.env.CONTINUUM_OWNER_ENV !== "1") {
    throw new Error("run with CONTINUUM_OWNER_ENV=1 from the main checkout (it loads .env.owner); not deploying");
  }
  const ownerFile = resolve(PACKAGE_DIR, "../../.env.owner");
  if (!existsSync(ownerFile)) throw new Error(`${ownerFile} not found; the deploy keys live there. Not deploying`);
  const names = readFileSync(ownerFile, "utf8")
    .split("\n")
    .map((l) => l.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*\S/)?.[1])
    .filter((n): n is string => !!n);
  const missing = names.filter((n) => !process.env[n]);
  if (missing.length > 0) {
    throw new Error(`keys named in .env.owner are not loaded (${missing.join(", ")}); run from the main checkout with CONTINUUM_OWNER_ENV=1. Not deploying`);
  }
}

/** Every address this machine can sign for: env keys and the Atlas keystore. */
function addressesWeHold(): Set<string> {
  const held = new Set<string>();
  for (const [name, value] of Object.entries(process.env)) {
    if (!value || !/(_KEY|_PK)$/.test(name)) continue;
    let raw = value.trim().replace(/^0x/i, "").toLowerCase();
    if (raw.startsWith(DER_ECDSA_PREFIX)) raw = raw.slice(DER_ECDSA_PREFIX.length);
    else if (/^30(54|2e)0201010420/.test(raw)) raw = raw.slice(14, 14 + 64); // SEC1 ECPrivateKey
    if (!/^[0-9a-f]{64}$/.test(raw)) continue; // not a secp256k1 key (API keys, ED25519 DER keys)
    try {
      held.add(privateKeyToAccount(`0x${raw}`).address.toLowerCase());
    } catch {
      // out-of-range scalar: cannot be an EVM key
    }
  }
  // Atlas's keystore holds every executor key ever issued; without it this check is blind.
  if (!existsSync(KEYSTORE)) throw new Error(`Atlas keystore ${KEYSTORE} not found; cannot check the owner against held keys. Not deploying`);
  const data = JSON.parse(readFileSync(KEYSTORE, "utf8")) as { keys: Record<string, unknown> };
  for (const a of Object.keys(data.keys ?? {})) held.add(a.toLowerCase());
  return held;
}

/** The executor's key: from the Atlas keystore for a carried-over executor, else ATLAS_EXECUTOR_KEY. */
function executorKey(executor: Address, carriedOver: boolean): Hex {
  if (!carriedOver) return hexKey(env.req("ATLAS_EXECUTOR_KEY"));
  const data = JSON.parse(readFileSync(KEYSTORE, "utf8")) as { keys: Record<string, { key: string }> };
  const entry = Object.entries(data.keys).find(([a]) => a.toLowerCase() === executor.toLowerCase());
  if (!entry) throw new Error(`executor ${executor} is not in the Atlas keystore`);
  return hexKey(entry[1].key);
}

function sourceCommit(): { commit: string; dirty: boolean } {
  const git = (args: string[]) => execFileSync("git", args, { cwd: PACKAGE_DIR, encoding: "utf8" }).trim();
  return { commit: git(["rev-parse", "HEAD"]), dirty: git(["status", "--porcelain", "--", "src", "lib", "foundry.toml"]).length > 0 };
}

/** Vault addresses named in deployments/*.json, plus ATLAS_VAULT_ADDRESS and the known list. */
function vaultsToCheck(): Address[] {
  const found = new Set<string>(KNOWN_VAULTS.map((a) => a.toLowerCase()));
  const packagesDir = resolve(PACKAGE_DIR, "..");
  for (const pkg of readdirSync(packagesDir)) {
    const dir = resolve(packagesDir, pkg, "deployments");
    for (const f of existsSync(dir) ? readdirSync(dir) : []) {
      if (!f.endsWith(".json")) continue;
      const d = JSON.parse(readFileSync(resolve(dir, f), "utf8")) as Record<string, unknown>;
      for (const k of ["vault", "address", "ContinuumVault"]) {
        const v = d[k];
        if (typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v)) found.add(v.toLowerCase());
      }
    }
  }
  const live = env.opt("ATLAS_VAULT_ADDRESS");
  if (live) found.add(live.toLowerCase());
  return [...found].map((a) => getAddress(a));
}

/**
 * The owner address must be a fresh EOA nobody on this team holds: not a key this machine can
 * sign for, not a retiring key, not a role holder on any vault we deployed, not a long-zero
 * (0.0.x) address, and, if a Hedera account already exists for it, that account's EVM address.
 * Any read error aborts.
 */
async function checkOwnerAddress(publicClient: ReturnType<typeof createPublicClient>, owner: Address): Promise<void> {
  const lower = owner.toLowerCase();
  if (BigInt(owner) < 1n << 64n) throw new Error(`${owner} is a long-zero account address; give the owner's EVM (ECDSA) address. Not deploying`);
  if (RETIRED_KEYS.includes(lower)) throw new Error(`${owner} is a retiring key. Not deploying`);
  if (addressesWeHold().has(lower)) {
    throw new Error(`DEFI_VAULT_RECOVERY_ADDRESS ${owner} matches a key on this machine; the owner key must stay off it. Not deploying`);
  }
  if (await publicClient.getBytecode({ address: owner })) throw new Error(`${owner} has contract code; the owner must be an EOA. Not deploying`);
  const roleAbi = parseAbi([
    "function recoveryAuthority() view returns (address)",
    "function guardian() view returns (address)",
    "function executor() view returns (address)",
    "function isRevoked(address) view returns (bool)",
  ]);
  for (const vault of vaultsToCheck()) {
    for (const fn of ["recoveryAuthority", "guardian", "executor"] as const) {
      let holder: Address;
      try {
        holder = await publicClient.readContract({ address: vault, abi: roleAbi, functionName: fn });
      } catch (e) {
        throw new Error(`cannot read ${fn}() on ${vault} (${(e as Error).message.slice(0, 120)}); not deploying`);
      }
      if (holder.toLowerCase() === lower) throw new Error(`${owner} is ${fn} of ${vault}; use a fresh owner key. Not deploying`);
    }
    // A former executor of any vault was an agent's hot key: never an owner.
    let revoked: boolean;
    try {
      revoked = await publicClient.readContract({ address: vault, abi: roleAbi, functionName: "isRevoked", args: [owner] });
    } catch (e) {
      throw new Error(`cannot read isRevoked() on ${vault} (${(e as Error).message.slice(0, 120)}); not deploying`);
    }
    if (revoked) throw new Error(`${owner} is a revoked executor of ${vault}; use a fresh owner key. Not deploying`);
  }
  const res = await fetch(`${HEDERA_TESTNET.mirrorNodeUrl}/api/v1/accounts/${owner}`);
  if (res.status === 404) {
    console.log(`owner ${owner} has no Hedera account yet: it needs ~2 HBAR before it can recover tokens`);
  } else if (res.ok) {
    const acct = (await res.json()) as { account?: string; evm_address?: string; deleted?: boolean };
    if (acct.deleted) throw new Error(`mirror account ${acct.account} for ${owner} is deleted; not deploying`);
    if (acct.evm_address && acct.evm_address.toLowerCase() !== lower) {
      throw new Error(`mirror account ${acct.account} for ${owner} has EVM address ${acct.evm_address}; not deploying`);
    }
    console.log(`owner ${owner} is Hedera account ${acct.account}`);
  } else {
    throw new Error(`mirror node lookup for ${owner} failed (${res.status}); not deploying`);
  }
}

function addressFromKey(name: string): Address {
  const hex = env.req(name);
  return privateKeyToAccount((hex.startsWith("0x") ? hex : `0x${hex}`) as Hex).address;
}

/** Parse argv strictly: a mistyped flag must never fall through to a real deploy. */
function parseArgs(): { checkOnly: boolean; out?: string } {
  const args = process.argv.slice(2);
  let checkOnly = false;
  let out: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--check-only") checkOnly = true;
    else if (args[i] === "--out" && args[i + 1] && !args[i + 1].startsWith("--")) out = args[++i];
    else throw new Error(`unknown argument ${args[i]}; usage: --out deployments/<name>.json | --check-only`);
  }
  if (checkOnly) return { checkOnly };
  if (!out) throw new Error("--out deployments/<name>.json is required for a deploy");
  const path = resolve(process.cwd(), out);
  if (dirname(path) !== resolve(PACKAGE_DIR, "deployments") || !path.endsWith(".json")) {
    throw new Error(`--out must be a .json file directly inside ${resolve(PACKAGE_DIR, "deployments")}, so later runs check this vault too`);
  }
  if (existsSync(path)) throw new Error(`${path} already exists; move the old record first (never overwrite a deployment). Not deploying`);
  return { checkOnly, out: path };
}

/** The owner address exactly as given, in its EIP-55 checksummed form, so a typo cannot pass. */
function checksummedOwner(raw: string): Address {
  const given = raw.trim();
  const sum = getAddress(given);
  if (given !== sum) {
    throw new Error(`DEFI_VAULT_RECOVERY_ADDRESS must be given in its checksummed form (${sum}), confirmed with the owner. Not deploying`);
  }
  return sum;
}

/**
 * Build with forge, then make sure the artifact was compiled from exactly the sources on disk,
 * so the vault deployed (and the commit recorded) is the code reviewed.
 */
function freshArtifact(): { bytecode: Hex; deployedBytecode: Hex } {
  const forge = existsSync(`${process.env.HOME}/.foundry/bin/forge`) ? `${process.env.HOME}/.foundry/bin/forge` : "forge";
  execFileSync(forge, ["build"], { cwd: PACKAGE_DIR, stdio: ["ignore", "ignore", "inherit"] });
  const artifact = JSON.parse(readFileSync(resolve(PACKAGE_DIR, "out/ContinuumVaultDefi.sol/ContinuumVaultDefi.json"), "utf8")) as {
    bytecode: { object: Hex };
    deployedBytecode: { object: Hex };
    metadata: { sources: Record<string, { keccak256: Hex }> };
  };
  const sources = Object.entries(artifact.metadata?.sources ?? {});
  if (sources.length === 0) throw new Error("artifact has no source metadata; not deploying");
  for (const [file, meta] of sources) {
    const onDisk = keccak256(toHex(readFileSync(resolve(PACKAGE_DIR, file))));
    if (onDisk !== meta.keccak256) throw new Error(`artifact was not built from ${file} as it is on disk; not deploying`);
  }
  return { bytecode: artifact.bytecode.object, deployedBytecode: artifact.deployedBytecode.object };
}

async function main() {
  const { checkOnly, out } = parseArgs();
  requireOwnerEnv();
  const artifact = freshArtifact();
  const source = sourceCommit();
  if (source.dirty && !checkOnly) throw new Error("src/, lib/ or foundry.toml has uncommitted changes; deploy from a clean commit so the record names the code deployed");

  const deployer = privateKeyToAccount(
    (env.req("DEPLOYER_KEY").startsWith("0x") ? env.req("DEPLOYER_KEY") : `0x${env.req("DEPLOYER_KEY")}`) as Hex,
  );
  // The owner's recovery authority: an address only, never a key we hold.
  const recoveryAuthority = checksummedOwner(env.req("DEFI_VAULT_RECOVERY_ADDRESS"));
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
  await checkOwnerAddress(publicClient, recoveryAuthority);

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

  // Everything the deployer may pay, so a run never stops halfway for lack of HBAR: the
  // funding, the executor top-up, and gas for deploy, funding and a lazy-create top-up,
  // counted at twice the current price (the EIP-1559 reservation).
  const gasPrice = await publicClient.getGasPrice();
  const needed = fundingHbar * TINY * WEI_PER_TINY + EXECUTOR_TARGET_TINYBARS * WEI_PER_TINY + (4_000_000n + 100_000n + 1_000_000n) * gasPrice * 2n;
  const deployerBalance = await publicClient.getBalance({ address: deployer.address });
  if (deployerBalance < needed) {
    throw new Error(`deployer balance ${fmt(deployerBalance)} is below the ${fmt(needed)} this run may need`);
  }
  if (checkOnly || !out) {
    console.log(`owner ${recoveryAuthority}, executor key, artifact and deployer balance: all checks passed; --check-only, not deploying`);
    return;
  }

  console.log("deploying ContinuumVaultDefi...");
  const nonce = await publicClient.getTransactionCount({ address: deployer.address, blockTag: "pending" });
  const hash = await deployerWallet.deployContract({
    abi: ABI,
    bytecode: artifact.bytecode,
    args: [recoveryAuthority, guardian, executor, PER_TX_LIMIT, DAILY_LIMIT, [payee], [SAUCERSWAP_V1_ROUTER], [WHBAR_TOKEN, USDC_TOKEN], [0n, USDC_DAILY_LIMIT]],
    gas: 4_000_000n,
    nonce,
  });
  // Record the sent transaction at once: if the wait below is interrupted, the record shows a
  // deploy is in flight and a re-run refuses instead of deploying a second vault.
  console.log(`deploy tx sent: ${hash}`);
  const predictedVault = getContractAddress({ from: deployer.address, nonce: BigInt(nonce) });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(
    out,
    JSON.stringify({ network: "hedera-testnet", status: "sent", vault: predictedVault, deployTx: hash, deployer: deployer.address, nonce, sentAt: new Date().toISOString() }, null, 2) + "\n",
  );
  console.log(`wrote ${out} (status sent, expected vault ${predictedVault})`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
  const vault = receipt.contractAddress;
  if (!vault || receipt.status !== "success") {
    writeFileSync(out, JSON.stringify({ network: "hedera-testnet", status: "reverted", deployTx: hash, deployer: deployer.address, nonce, note: "deploy reverted: no vault at the predicted address" }, null, 2) + "\n");
    throw new Error(`deployment failed: ${hash}`);
  }
  if (getAddress(vault) !== getAddress(predictedVault)) console.log(`note: receipt vault ${vault} differs from the predicted ${predictedVault}; recording the receipt's`);
  console.log(`vault: ${vault}`);
  console.log(`deploy tx: ${hashscanTxUrl(hash)}`);

  // Record the vault before anything else can fail, and update the record after each step,
  // so a failure later never loses the address or tempts a second deploy.
  const record: Record<string, unknown> = {
    network: "hedera-testnet",
    status: "deployed",
    vault,
    deployedAt: new Date().toISOString(),
    deployTx: hash,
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
    urls: { contract: hashscanContractUrl(vault), deploy: hashscanTxUrl(hash) },
  };
  const save = (extra: Record<string, unknown> = {}) => {
    Object.assign(record, extra);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(record, null, 2) + "\n");
  };
  save();
  console.log(`wrote ${out} (status deployed)`);

  // Confirm the wiring on chain, not from the constructor args we sent. Everything that limits
  // what the vault can do is compared before any HBAR goes in. Reads retry, since the relay can lag.
  const same = (a: readonly Address[], b: readonly Address[]) =>
    a.length === b.length && a.every((x, i) => getAddress(x) === getAddress(b[i]));
  const read = <T,>(functionName: string, args: unknown[] = []) =>
    publicClient.readContract({ address: vault, abi: ABI, functionName, args } as never) as Promise<T>;
  const wiringProblems = async (): Promise<string[]> => {
    const [ex, gu, rec, perTx, daily, recipients, routers, tokens, whbarLimit, usdcLimit, deployedCode] = await Promise.all([
      read<Address>("executor"),
      read<Address>("guardian"),
      read<Address>("recoveryAuthority"),
      read<bigint>("perTxLimit"),
      read<bigint>("dailyLimit"),
      read<readonly Address[]>("allowedRecipients"),
      read<readonly Address[]>("allowedRouters"),
      read<readonly Address[]>("allowedTokens"),
      read<bigint>("tokenDailyLimit", [WHBAR_TOKEN]),
      read<bigint>("tokenDailyLimit", [USDC_TOKEN]),
      publicClient.getBytecode({ address: vault }),
    ]);
    return [
      getAddress(ex) !== executor && `executor ${ex}`,
      getAddress(gu) !== guardian && `guardian ${gu}`,
      getAddress(rec) !== recoveryAuthority && `recovery ${rec}`,
      perTx !== PER_TX_LIMIT && `perTxLimit ${perTx}`,
      daily !== DAILY_LIMIT && `dailyLimit ${daily}`,
      !same(recipients, [getAddress(payee)]) && `recipients ${recipients.join(",")}`,
      !same(routers, [SAUCERSWAP_V1_ROUTER]) && `routers ${routers.join(",")}`,
      !same(tokens, [WHBAR_TOKEN, USDC_TOKEN]) && `tokens ${tokens.join(",")}`,
      whbarLimit !== 0n && `WHBAR token limit ${whbarLimit}`,
      usdcLimit !== USDC_DAILY_LIMIT && `USDC token limit ${usdcLimit}`,
      (!deployedCode || keccak256(deployedCode) !== keccak256(artifact.deployedBytecode)) && "runtime code differs from the artifact",
    ].filter((p): p is string => typeof p === "string");
  };
  let problems: string[] = [];
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      problems = await wiringProblems();
    } catch (e) {
      problems = [`read failed: ${(e as Error).message.slice(0, 120)}`];
    }
    if (problems.length === 0) break;
    if (attempt < 5) await new Promise((r) => setTimeout(r, 4000));
  }
  if (problems.length > 0) {
    save({ status: "mismatch", problems });
    throw new Error(`vault ${vault} does not match what was intended (${problems.join("; ")}); not funding it`);
  }
  console.log("confirmed on chain: roles, limits, recipients, routers, tokens, token limits, runtime code = artifact");

  console.log(`funding vault with ${fundingHbar} HBAR...`);
  const fundHash = await deployerWallet.sendTransaction({
    to: vault,
    value: fundingHbar * TINY * WEI_PER_TINY, // JSON-RPC value is weibars (18dp)
    gas: 100_000n,
  });
  save({ status: "funding", fundTx: fundHash });
  const fundReceipt = await publicClient.waitForTransactionReceipt({ hash: fundHash, timeout: 120_000 });
  if (fundReceipt.status !== "success") throw new Error(`funding failed: ${fundHash}`);
  console.log(`fund tx: ${hashscanTxUrl(fundHash)}`);
  save({ status: "funded", fundTx: fundHash });

  // The executor associates (it may; the owner key is not here). Top it up first if needed.
  let executorTopUpTx: Hex | undefined;
  const executorBalance = (await publicClient.getBalance({ address: executor })) / WEI_PER_TINY;
  if (executorBalance < EXECUTOR_TARGET_TINYBARS) {
    const topUp = EXECUTOR_TARGET_TINYBARS - executorBalance;
    console.log(`topping up executor by ${formatUnits(topUp, 8)} HBAR for the association...`);
    // A transfer to an address with no Hedera account creates one (lazy create), which costs far more gas.
    const exists = (await fetch(`${HEDERA_TESTNET.mirrorNodeUrl}/api/v1/accounts/${executor}`)).ok;
    executorTopUpTx = await deployerWallet.sendTransaction({ to: executor, value: topUp * WEI_PER_TINY, gas: exists ? 100_000n : 1_000_000n });
    save({ executorTopUpTx });
    const r = await publicClient.waitForTransactionReceipt({ hash: executorTopUpTx, timeout: 120_000 });
    if (r.status !== "success") throw new Error(`executor top-up failed: ${executorTopUpTx}`);
    save({ executorTopUpTx });
  }
  console.log("associating USDC (signed by the executor)...");
  const assocHash = await executorWallet.writeContract({
    address: vault,
    abi: ABI,
    functionName: "associateToken",
    args: [USDC_TOKEN],
    gas: ASSOCIATE_GAS,
  });
  save({ status: "associating", associateTx: assocHash });
  const assocReceipt = await publicClient.waitForTransactionReceipt({ hash: assocHash, timeout: 120_000 });
  if (assocReceipt.status !== "success") throw new Error(`associate failed: ${assocHash}`);
  console.log(`associate tx: ${hashscanTxUrl(assocHash)}`);
  save({ status: "associated", associateTx: assocHash });

  const confirmedLimit = await publicClient.readContract({ address: vault, abi: ABI, functionName: "tokenDailyLimit", args: [USDC_TOKEN] });
  if (confirmedLimit !== USDC_DAILY_LIMIT) throw new Error("token daily limit readback mismatch");

  const balance = await publicClient.getBalance({ address: vault });
  const code = await publicClient.getBytecode({ address: vault });
  if (!code) throw new Error("no runtime bytecode at the vault address");
  save({
    status: "ready",
    sourceCommit: source.commit,
    sourceDirty: source.dirty,
    runtimeBytecodeHash: keccak256(code),
    tokenDailyLimits: { [USDC_TOKEN]: USDC_DAILY_LIMIT.toString() },
    fundedTinybars: (balance / WEI_PER_TINY).toString(),
  });
  console.log(`vault balance: ${fmt(balance)}`);
  console.log(`wrote ${out}`);
  console.log(`\nATLAS_VAULT_ADDRESS=${vault}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
