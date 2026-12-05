/**
 * Live chain helpers for the old-key demo. Kept out of the unit-test compile:
 * the tests inject fakes and never import this file.
 *
 * Account balance and contract-result reads come from the customer-agent and
 * recovery packages' own mirror helpers. Those files are not on the package
 * export maps, so this file reaches them through the workspace symlink.
 */
import { env } from "@continuum/shared";
import type { Address, Hex } from "./old-key.ts";

interface PublicClient {
  getChainId(): Promise<number>;
  getGasPrice(): Promise<bigint>;
  readContract(args: {
    address: Address;
    abi: readonly unknown[];
    functionName: string;
    args: readonly unknown[];
  }): Promise<boolean>;
  call(args: { account: Address; to: Address; data: Hex; gas?: bigint }): Promise<unknown>;
  waitForTransactionReceipt(args: { hash: Hex }): Promise<{ status: string }>;
}

interface Wallet {
  sendTransaction(args: {
    account: unknown;
    chain: unknown;
    to: Address;
    data: Hex;
    gas: bigint;
  }): Promise<Hex>;
}

interface Viem {
  encodeFunctionData(args: {
    abi: readonly unknown[];
    functionName: string;
    args: readonly unknown[];
  }): Hex;
  createPublicClient(args: { chain: unknown; transport: unknown }): PublicClient;
  createWalletClient(args: { account: unknown; chain: unknown; transport: unknown }): Wallet;
  privateKeyToAccount(key: Hex): unknown;
  http(url: string): unknown;
}

interface ViemChains {
  hederaTestnet: unknown;
}

/**
 * viem is not an API dependency. Load the copy the contracts package already
 * installed, by absolute path, so this package adds nothing to the lockfile.
 */
function viemFile(sub: string): string {
  return `${env.repoRoot}/packages/contracts/node_modules/viem/_esm/${sub}`;
}

async function viem(): Promise<Viem> {
  return import(viemFile("index.js")) as Promise<Viem>;
}

async function viemChains(): Promise<ViemChains> {
  return import(viemFile("chains/index.js")) as Promise<ViemChains>;
}

/** Calldata for pay(to, amount, memo). The simulation and the send both use this. */
export async function payCalldata(to: Address, amountTinybars: bigint): Promise<Hex> {
  const { encodeFunctionData } = await viem();
  const { VAULT_ABI } = await import("@continuum/recovery");
  return encodeFunctionData({
    abi: VAULT_ABI,
    functionName: "pay",
    args: [to, amountTinybars, "try the old key (expected revert)"],
  });
}

export async function hederaClient() {
  const { createPublicClient, http } = await viem();
  const { hederaTestnet } = await viemChains();
  const { env, HEDERA_TESTNET } = await import("@continuum/shared");
  const client = createPublicClient({ chain: hederaTestnet, transport: http(env.hederaRpcUrl()) });
  const chainId = await client.getChainId();
  if (chainId !== HEDERA_TESTNET.evmChainId) throw new Error(`refusing RPC chainId ${chainId}`);
  return client;
}

function rpcUrl(): string {
  return env.hederaRpcUrl();
}

function packageSrc(pkg: string, file: string): string {
  return `${env.repoRoot}/packages/${pkg}/src/${file}`;
}

export async function getAccountInfo(idOrEvm: string): Promise<{ account: string; balanceTinybars: bigint }> {
  const mod = (await import(packageSrc("customer-agent", "mirror.ts"))) as {
    getAccountInfo: (id: string) => Promise<{ account: string; balanceTinybars: bigint }>;
  };
  return mod.getAccountInfo(idOrEvm);
}

/**
 * Send pay() with an explicit gas limit. The shared executor client always
 * uses its own limit, which is far above what a revert needs, so this route
 * sends the transaction itself.
 */
export async function sendPay(opts: {
  privateKey: Hex;
  vault: Address;
  to: Address;
  amountTinybars: bigint;
  gas: bigint;
}): Promise<Hex> {
  const v = await viem();
  const { hederaTestnet } = await viemChains();
  const { VAULT_ABI } = await import("@continuum/recovery");
  const { privateKeyToAccount } = (await import(viemFile("accounts/index.js"))) as Pick<Viem, "privateKeyToAccount">;
  const account = privateKeyToAccount(opts.privateKey);
  const wallet = v.createWalletClient({ account, chain: hederaTestnet, transport: v.http(rpcUrl()) });
  const hash = await wallet.sendTransaction({
    account,
    chain: hederaTestnet,
    to: opts.vault,
    data: await payCalldata(opts.to, opts.amountTinybars),
    gas: opts.gas,
  });
  // Returns on submit. The caller waits (waitForReceipt) inside its fee accounting, so a
  // failed wait can never make a sent transaction look unsent.
  return hash;
}

/** Wait until the transaction is mined. viem returns reverted receipts rather than throwing. */
export async function waitForReceipt(hash: Hex): Promise<void> {
  const pub = await hederaClient();
  await pub.waitForTransactionReceipt({ hash });
}

export async function getContractResult(txHash: string): Promise<{
  result: string;
  error_message?: string | null;
  timestamp: string;
}> {
  const mod = (await import(packageSrc("recovery", "mirror.ts"))) as {
    getContractResult: (id: string) => Promise<{ result: string; error_message?: string | null; timestamp: string }>;
  };
  return mod.getContractResult(txHash);
}

/** Charged fee of a contract call, in tinybars, from the mirror node. */
export async function chargedFeeOf(txHash: string): Promise<bigint> {
  const { env } = await import("@continuum/shared");
  const base = env.mirrorNodeUrl().replace(/\/$/, "");
  const res = await fetch(`${base}/api/v1/contracts/results/${txHash}`);
  if (!res.ok) throw new Error(`mirror node ${res.status} for ${txHash}`);
  const body = (await res.json()) as { timestamp?: string };
  if (!body.timestamp) throw new Error(`mirror node has no timestamp for ${txHash}`);
  const txs = await fetch(`${base}/api/v1/transactions?timestamp=${body.timestamp}`);
  if (!txs.ok) throw new Error(`mirror node ${txs.status} for timestamp ${body.timestamp}`);
  const list = (await txs.json()) as { transactions?: { charged_tx_fee?: number }[] };
  const fee = list.transactions?.[0]?.charged_tx_fee;
  if (typeof fee !== "number") throw new Error(`mirror node has no charged fee for ${txHash}`);
  return BigInt(fee);
}
