/**
 * Executor-side client: signs vault calls with Atlas's current executor key and
 * confirms every action via the transaction receipt before reporting success.
 * The key comes from Atlas's keystore (@continuum/customer-agent), so a key that
 * Continuum rotated is picked up automatically; ATLAS_EXECUTOR_KEY is only a
 * fallback. The LLM never sees the key.
 */
import { createWalletClient, http, parseEventLogs, type PublicClient } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";
import { Keystore } from "@continuum/customer-agent";
import { env, hashscanTxUrl, type EvmAddress, type TxRef } from "@continuum/shared";
import { DEFI_VAULT_ABI } from "./abi.ts";
import { asAddress } from "./evm.ts";
import { GAS } from "./constants.ts";
import type { SwapExecution } from "./guard.ts";

function executorAccount(): PrivateKeyAccount {
  try {
    const keystore = new Keystore();
    return privateKeyToAccount(keystore.privateKeyOf(keystore.current()));
  } catch {
    const raw = env.req("ATLAS_EXECUTOR_KEY");
    const hex = raw.startsWith("0x") ? raw : `0x${raw}`;
    return privateKeyToAccount(hex as `0x${string}`);
  }
}

function walletClient() {
  const account = executorAccount();
  return {
    account,
    client: createWalletClient({ account, chain: hederaTestnet, transport: http(env.hederaRpcUrl()) }),
  };
}

async function toTxRef(publicClient: PublicClient, hash: `0x${string}`, description: string): Promise<{ ref: TxRef; amountOut?: bigint }> {
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
  const status = receipt.status === "success" ? "success" : receipt.status === "reverted" ? "reverted" : "unknown";
  let amountOut: bigint | undefined;
  if (status === "success") {
    const events = parseEventLogs({ abi: DEFI_VAULT_ABI, logs: receipt.logs, eventName: "DefiAction" });
    const last = events[events.length - 1];
    if (last) amountOut = last.args.amountOut;
  }
  return {
    ref: {
      network: "hedera-testnet",
      id: hash,
      evmHash: hash,
      url: hashscanTxUrl(hash),
      status,
      description,
    },
    amountOut,
  };
}

/** One-time HTS association of the vault with a token (idempotent on chain). */
export async function associateToken(publicClient: PublicClient, vault: EvmAddress, token: EvmAddress): Promise<TxRef> {
  const { account, client } = walletClient();
  const hash = await client.writeContract({
    account,
    address: asAddress(vault),
    abi: DEFI_VAULT_ABI,
    functionName: "associateToken",
    args: [asAddress(token)],
    gas: GAS.associate,
  });
  return (await toTxRef(publicClient, hash, `associate vault with token ${token}`)).ref;
}

/** Execute a guard-approved swap through the vault. Returns the confirmed TxRef. */
export async function executeSwap(
  publicClient: PublicClient,
  vault: EvmAddress,
  swap: SwapExecution,
): Promise<{ ref: TxRef; amountOut?: bigint }> {
  const { account, client } = walletClient();
  const args = [asAddress(swap.router), swap.amountIn, swap.minOut, swap.path.map(asAddress), swap.deadline] as const;
  const hash = await client.writeContract({
    account,
    address: asAddress(vault),
    abi: DEFI_VAULT_ABI,
    functionName: swap.kind === "swap_hbar_to_token" ? "swapExactHbarForTokens" : "swapExactTokensForHbar",
    args,
    gas: swap.kind === "swap_hbar_to_token" ? GAS.swapHbarForTokens : GAS.swapTokensForHbar,
  });
  return toTxRef(publicClient, hash, `${swap.kind} ${swap.amountIn} via ${swap.router}`);
}
