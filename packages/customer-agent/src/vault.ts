/**
 * Vault access adapter for Atlas. This is the ONLY file that talks to the vault contract;
 * when the typed client from @continuum/contracts (createExecutorClient) lands on main,
 * swap the implementation here and leave the rest of the package untouched.
 * TODO(contracts): replace local ABI + raw viem calls with @continuum/contracts client.
 */
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  parseEventLogs,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";
import { env, hashscanTxUrl, HEDERA_TESTNET, type EvmAddress, type ExecutorVaultClient, type TxRef } from "@continuum/shared";

const VAULT_ABI = [
  {
    type: "function",
    name: "pay",
    stateMutability: "nonpayable",
    inputs: [
      { name: "recipient", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "memo", type: "string" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "rotateExecutor",
    stateMutability: "nonpayable",
    inputs: [
      { name: "replacement", type: "address" },
      { name: "reason", type: "string" },
    ],
    outputs: [],
  },
  {
    type: "event",
    name: "ExecutorRotated",
    inputs: [
      { name: "previous", type: "address", indexed: true },
      { name: "replacement", type: "address", indexed: true },
      { name: "credentialVersion", type: "uint64", indexed: false },
      { name: "by", type: "address", indexed: true },
      { name: "reason", type: "string", indexed: false },
    ],
  },
] as const;

// Hedera charges ~80% of the gas limit; pay() is a cheap transfer so a modest explicit
// limit keeps cost predictable even when the call is expected to revert (forceSend).
const PAY_GAS_LIMIT = 300_000n;

function publicClient() {
  return createPublicClient({ chain: hederaTestnet, transport: http(env.hederaRpcUrl()) });
}

async function sendAndConfirm(account: ReturnType<typeof privateKeyToAccount>, to: EvmAddress, data: Hex): Promise<TxRef> {
  const pub = publicClient();
  const wallet = createWalletClient({ account, chain: hederaTestnet, transport: http(env.hederaRpcUrl()) });
  const hash = await wallet.sendTransaction({ to: to as Hex, data, gas: PAY_GAS_LIMIT });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  return {
    network: HEDERA_TESTNET.key,
    id: hash,
    evmHash: hash,
    url: hashscanTxUrl(hash),
    status: receipt.status === "success" ? "success" : "reverted",
    consensusTimestamp: undefined,
  };
}

export function createAtlasExecutorClient(privateKey: Hex): ExecutorVaultClient {
  const account = privateKeyToAccount(privateKey);
  return {
    address: account.address,
    async pay(vault: EvmAddress, recipient: EvmAddress, amountTinybars: bigint, memo: string): Promise<TxRef> {
      // forceSend: never simulate, never estimate gas. A reverted call still lands on chain,
      // which is exactly what the compromise exercise needs (a real failed tx).
      const data = encodeFunctionData({
        abi: VAULT_ABI,
        functionName: "pay",
        args: [recipient as Hex, amountTinybars, memo],
      });
      const ref = await sendAndConfirm(account, vault, data);
      ref.description = `vault pay ${amountTinybars} tinybars to ${recipient} (${memo})`;
      return ref;
    },
  };
}

/** Guardian-side rotation used by the standalone exercise script. */
export async function guardianRotate(
  guardianKey: Hex,
  vault: EvmAddress,
  replacement: EvmAddress,
  reason: string,
): Promise<TxRef> {
  const account = privateKeyToAccount(guardianKey);
  const data = encodeFunctionData({ abi: VAULT_ABI, functionName: "rotateExecutor", args: [replacement as Hex, reason] });
  const ref = await sendAndConfirm(account, vault, data);
  if (ref.status !== "success") throw new Error(`rotateExecutor reverted: ${ref.url}`);
  const pub = publicClient();
  const receipt = await pub.getTransactionReceipt({ hash: ref.id as Hex });
  const events = parseEventLogs({ abi: VAULT_ABI, logs: receipt.logs, eventName: "ExecutorRotated" });
  if (!events.length) throw new Error(`rotateExecutor tx ${ref.id} emitted no ExecutorRotated event`);
  ref.description = `guardian rotateExecutor -> ${replacement}`;
  return ref;
}
