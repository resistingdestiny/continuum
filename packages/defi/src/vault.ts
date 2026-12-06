/** Live reads of a ContinuumVaultDefi instance on Hedera testnet. */
import type { PublicClient } from "viem";
import type { EvmAddress } from "@continuum/shared";
import { DEFI_VAULT_ABI } from "./abi.ts";
import { WEIBARS_PER_TINYBAR } from "./constants.ts";
import { asAddress } from "./evm.ts";

export interface DefiVaultState {
  address: EvmAddress;
  /** tinybars */
  balance: bigint;
  executor: EvmAddress;
  guardian: EvmAddress;
  recoveryAuthority: EvmAddress;
  credentialVersion: number;
  frozen: boolean;
  perTxLimit: bigint;
  dailyLimit: bigint;
  spentToday: bigint;
  allowedRecipients: EvmAddress[];
  allowedRouters: EvmAddress[];
  allowedTokens: EvmAddress[];
  readAt: string;
}

export async function readDefiVault(client: PublicClient, vault: EvmAddress): Promise<DefiVaultState> {
  const read = <T>(functionName: "executor" | "guardian" | "recoveryAuthority" | "credentialVersion" | "frozen" | "perTxLimit" | "dailyLimit" | "spentToday" | "allowedRecipients" | "allowedRouters" | "allowedTokens") =>
    client.readContract({ address: asAddress(vault), abi: DEFI_VAULT_ABI, functionName }) as Promise<T>;
  const [balance, executor, guardian, recoveryAuthority, credentialVersion, frozen, perTxLimit, dailyLimit, spentToday, allowedRecipients, allowedRouters, allowedTokens] =
    await Promise.all([
      client.getBalance({ address: asAddress(vault) }),
      read<EvmAddress>("executor"),
      read<EvmAddress>("guardian"),
      read<EvmAddress>("recoveryAuthority"),
      read<bigint>("credentialVersion"),
      read<boolean>("frozen"),
      read<bigint>("perTxLimit"),
      read<bigint>("dailyLimit"),
      read<bigint>("spentToday"),
      read<EvmAddress[]>("allowedRecipients"),
      read<EvmAddress[]>("allowedRouters"),
      read<EvmAddress[]>("allowedTokens"),
    ]);
  return {
    address: vault,
    // JSON-RPC balances are weibars (18dp); the contract and the rest of the agent use tinybars
    balance: balance / WEIBARS_PER_TINYBAR,
    executor,
    guardian,
    recoveryAuthority,
    credentialVersion: Number(credentialVersion),
    frozen,
    perTxLimit,
    dailyLimit,
    spentToday,
    allowedRecipients,
    allowedRouters,
    allowedTokens,
    readAt: new Date().toISOString(),
  };
}

/** Per-token swap-out budget state (token smallest units, rolling 24 hour window). */
export async function readTokenLimit(
  client: PublicClient,
  vault: EvmAddress,
  token: EvmAddress,
): Promise<{ limit: bigint; spentToday: bigint }> {
  const [limit, spentToday] = await Promise.all([
    client.readContract({ address: asAddress(vault), abi: DEFI_VAULT_ABI, functionName: "tokenDailyLimit", args: [asAddress(token)] }) as Promise<bigint>,
    client.readContract({ address: asAddress(vault), abi: DEFI_VAULT_ABI, functionName: "currentTokenSpent", args: [asAddress(token)] }) as Promise<bigint>,
  ]);
  return { limit, spentToday };
}
