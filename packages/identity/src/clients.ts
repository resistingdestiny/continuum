/** viem clients and env-derived accounts for Sepolia. Secrets come from the root .env via @continuum/shared. */
import { createPublicClient, createWalletClient, http, type Account, type Chain } from "viem";
import { sepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { env, SEPOLIA } from "@continuum/shared";

export function sepoliaPublicClient() {
  return createPublicClient({ chain: sepolia, transport: http(env.sepoliaRpcUrl()) });
}

function accountFromEnv(name: string): Account {
  const raw = env.req(name);
  const key = raw.startsWith("0x") ? raw : `0x${raw}`;
  return privateKeyToAccount(key as `0x${string}`);
}

export function walletFromEnv(name: string) {
  const account = accountFromEnv(name);
  const client = createWalletClient({ account, chain: sepolia as Chain, transport: http(env.sepoliaRpcUrl()) });
  return { account, client };
}

export const ensKeys = {
  funder: () => walletFromEnv("ENS_FUNDER_PK"),
  continuumController: () => walletFromEnv("CONTINUUM_ENS_CONTROLLER_PK"),
  continuumOperator: () => walletFromEnv("CONTINUUM_ENS_OPERATOR_PK"),
  atlasController: () => walletFromEnv("ATLAS_ENS_CONTROLLER_PK"),
};

export function sepoliaTx(hash: string) {
  return { network: "sepolia" as const, id: hash, url: `${SEPOLIA.explorer}/tx/${hash}` };
}

/** Hedera account id (0.0.x) to its EVM address alias, via the mirror node. */
export async function hederaEvmAddress(accountId: string): Promise<`0x${string}`> {
  const res = await fetch(`${env.mirrorNodeUrl()}/api/v1/accounts/${accountId}`);
  if (!res.ok) throw new Error(`mirror node lookup failed for ${accountId}: HTTP ${res.status}`);
  const body = (await res.json()) as { evm_address?: string };
  if (!body.evm_address) throw new Error(`mirror node returned no evm_address for ${accountId}`);
  return body.evm_address as `0x${string}`;
}
