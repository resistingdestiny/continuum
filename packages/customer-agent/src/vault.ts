/**
 * Vault access adapter for Atlas. This is the ONLY file that talks to the vault contract.
 * Uses the typed client from @continuum/contracts (createExecutorClient /
 * createGuardianClient) so the rest of the package works against interfaces only.
 */
import {
  createExecutorClient,
  createGuardianClient,
  type ContinuumExecutorVaultClient,
} from "@continuum/contracts";
import type { EvmAddress, TxRef } from "@continuum/shared";
import type { Hex } from "viem";

export type { ContinuumExecutorVaultClient };

export function createAtlasExecutorClient(privateKey: Hex): ContinuumExecutorVaultClient {
  return createExecutorClient(privateKey);
}

/** Guardian-side rotation used by the standalone exercise script. */
export async function guardianRotate(
  guardianKey: Hex,
  vault: EvmAddress,
  replacement: EvmAddress,
  reason: string,
): Promise<TxRef> {
  const guardian = createGuardianClient(guardianKey);
  const ref = await guardian.rotateExecutor(vault, replacement, reason);
  if (ref.status !== "success") throw new Error(`rotateExecutor reverted: ${ref.url}`);
  ref.description = ref.description ?? `guardian rotateExecutor -> ${replacement}`;
  return ref;
}
