/**
 * Minimal read-only vault queries needed for policy checks, independent of the
 * contracts workstream's client (so policy never depends on integration order).
 */
import { createPublicClient, http } from "viem";
import { hederaTestnet } from "viem/chains";
import { env, type EvmAddress } from "@continuum/shared";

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
  return client.readContract({
    address: vault as `0x${string}`,
    abi: IS_REVOKED_ABI,
    functionName: "isRevoked",
    args: [account as `0x${string}`],
  });
}
