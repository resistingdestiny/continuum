/**
 * Minimal read-only vault queries needed for policy checks, independent of the
 * contracts workstream's client (so policy never depends on integration order).
 */
import { createPublicClient, http, type PublicClient } from "viem";
import { hederaTestnet } from "viem/chains";
import { env, HEDERA_TESTNET, type EvmAddress } from "@continuum/shared";

const EXPECTED_CHAIN_ID = HEDERA_TESTNET.evmChainId; // 296

let chainAsserted = false;

/** Assert the configured RPC is Hedera testnet (chainId 296) once per process. */
export async function assertHederaTestnet(client: PublicClient): Promise<void> {
  if (chainAsserted) return;
  const chainId = await client.getChainId();
  if (chainId !== EXPECTED_CHAIN_ID) {
    throw new Error(`Refusing RPC: chainId ${chainId} is not Hedera testnet (${EXPECTED_CHAIN_ID}).`);
  }
  chainAsserted = true;
}

/** Test hook: forget the process-wide chain assertion. */
export function resetChainAssertion(): void {
  chainAsserted = false;
}

const EXECUTOR_ABI = [
  {
    type: "function",
    name: "executor",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
] as const;

export interface ExerciseChainProbe {
  chainId: number;
  executor: EvmAddress;
}

/** Test hook: supply chain id and vault executor without a live RPC. */
let probeForTests: ((vault: EvmAddress) => Promise<ExerciseChainProbe>) | undefined;

export function setExerciseChainProbeForTests(fn?: (vault: EvmAddress) => Promise<ExerciseChainProbe>): void {
  probeForTests = fn;
}

/**
 * Read eth_chainId and the vault executor. chainId must be 296. VaultState.network
 * is a constant and is not a substitute for this read.
 */
export async function readExerciseChain(vault: EvmAddress): Promise<ExerciseChainProbe> {
  const probed = probeForTests ? await probeForTests(vault) : await readExerciseChainLive(vault);
  if (probed.chainId !== EXPECTED_CHAIN_ID) {
    throw new Error(`Refusing RPC: chainId ${probed.chainId} is not Hedera testnet (${EXPECTED_CHAIN_ID}).`);
  }
  return probed;
}

async function readExerciseChainLive(vault: EvmAddress): Promise<ExerciseChainProbe> {
  const client = createPublicClient({ chain: hederaTestnet, transport: http(env.hederaRpcUrl()) });
  const chainId = await client.getChainId();
  if (chainId !== EXPECTED_CHAIN_ID) {
    return { chainId, executor: "0x0000000000000000000000000000000000000000" };
  }
  chainAsserted = true;
  const executor = await client.readContract({
    address: vault as `0x${string}`,
    abi: EXECUTOR_ABI,
    functionName: "executor",
  });
  return { chainId, executor: executor as EvmAddress };
}

/** Refuse unless the RPC is chain 296 and the vault executor is the registered one. */
export async function assertExerciseReady(vault: EvmAddress, registeredExecutor: EvmAddress): Promise<void> {
  const { executor } = await readExerciseChain(vault);
  if (executor.toLowerCase() !== registeredExecutor.toLowerCase()) {
    throw new Error(
      `vault executor is ${executor}, not the registered executor ${registeredExecutor}; not starting (sync the agent from the vault first)`,
    );
  }
}

const IS_REVOKED_ABI = [
  {
    type: "function",
    name: "isRevoked",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

export async function isRevokedOnChain(vault: EvmAddress, account: EvmAddress): Promise<boolean> {
  const client = createPublicClient({ chain: hederaTestnet, transport: http(env.hederaRpcUrl()) });
  await assertHederaTestnet(client);
  return client.readContract({
    address: vault as `0x${string}`,
    abi: IS_REVOKED_ABI,
    functionName: "isRevoked",
    args: [account as `0x${string}`],
  });
}
