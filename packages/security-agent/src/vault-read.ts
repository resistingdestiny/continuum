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
