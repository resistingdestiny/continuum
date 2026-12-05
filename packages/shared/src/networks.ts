/** Network constants. Only these networks are supported; anything else must be rejected. */
export const HEDERA_TESTNET = {
  key: "hedera-testnet",
  caip2: "hedera:testnet",
  evmChainId: 296,
  rpcUrl: "https://testnet.hashio.io/api",
  mirrorNodeUrl: "https://testnet.mirrornode.hedera.com",
  explorer: "https://hashscan.io/testnet",
  /** 1 HBAR = 100,000,000 tinybars. Contracts see msg.value and balances in tinybars. */
  tinybarsPerHbar: 100_000_000n,
} as const;

export const SEPOLIA = {
  key: "sepolia",
  caip2: "eip155:11155111",
  evmChainId: 11155111,
  rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
  explorer: "https://sepolia.etherscan.io",
} as const;

export type NetworkKey = typeof HEDERA_TESTNET.key | typeof SEPOLIA.key;
export const SUPPORTED_NETWORKS: readonly NetworkKey[] = [HEDERA_TESTNET.key, SEPOLIA.key];

/** ENSIP-11 coin type for an EVM chain: 0x80000000 | chainId. Hedera testnet (296) => 2147483944. */
export const evmCoinType = (chainId: number): number => (0x80000000 | chainId) >>> 0;

export function hashscanTxUrl(txIdOrHash: string): string {
  return `${HEDERA_TESTNET.explorer}/transaction/${txIdOrHash}`;
}
export function hashscanAccountUrl(idOrEvm: string): string {
  return `${HEDERA_TESTNET.explorer}/account/${idOrEvm}`;
}
export function hashscanContractUrl(idOrEvm: string): string {
  return `${HEDERA_TESTNET.explorer}/contract/${idOrEvm}`;
}
export function hashscanTopicUrl(topicId: string): string {
  return `${HEDERA_TESTNET.explorer}/topic/${topicId}`;
}
export function sepoliaTxUrl(hash: string): string {
  return `${SEPOLIA.explorer}/tx/${hash}`;
}
