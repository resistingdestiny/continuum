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
  readContract(args: {
    address: Address;
    abi: readonly unknown[];
    functionName: string;
    args: readonly unknown[];
  }): Promise<boolean>;
  call(args: { account: Address; to: Address; data: Hex }): Promise<unknown>;
}

interface Viem {
  encodeFunctionData(args: {
    abi: readonly unknown[];
    functionName: string;
    args: readonly unknown[];
  }): Hex;
  createPublicClient(args: { chain: unknown; transport: unknown }): PublicClient;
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

function packageSrc(pkg: string, file: string): string {
  return `${env.repoRoot}/packages/${pkg}/src/${file}`;
}

export async function getAccountInfo(idOrEvm: string): Promise<{ account: string; balanceTinybars: bigint }> {
  const mod = (await import(packageSrc("customer-agent", "mirror.ts"))) as {
    getAccountInfo: (id: string) => Promise<{ account: string; balanceTinybars: bigint }>;
  };
  return mod.getAccountInfo(idOrEvm);
}

export async function createAtlasExecutorClient(privateKey: Hex) {
  const mod = (await import(packageSrc("customer-agent", "vault.ts"))) as {
    createAtlasExecutorClient: (pk: Hex) => {
      pay: (
        vault: Address,
        recipient: Address,
        amountTinybars: bigint,
        memo: string,
        opts?: { forceSend?: boolean },
      ) => Promise<{ evmHash?: string; id: string }>;
    };
  };
  return mod.createAtlasExecutorClient(privateKey);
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
