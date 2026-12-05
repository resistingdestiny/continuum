/** Minimal mirror-node reads for Atlas: account resolution and funder balance checks. */
import { env } from "@continuum/shared";

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export interface MirrorAccountInfo {
  /** Hedera account id, e.g. 0.0.12345 (also for hollow accounts resolved via EVM alias). */
  account: string;
  /** Balance in tinybars. */
  balanceTinybars: bigint;
}

async function fetchAccount(idOrEvm: string): Promise<MirrorAccountInfo> {
  const res = await fetch(`${env.mirrorNodeUrl()}/api/v1/accounts/${encodeURIComponent(idOrEvm)}`);
  if (!res.ok) throw new Error(`mirror node ${res.status} for account ${idOrEvm}`);
  const data = (await res.json()) as { account: string; balance: { balance: number | string } };
  return { account: data.account, balanceTinybars: BigInt(data.balance.balance) };
}

/** Resolve an EVM address (alias) or account id to its Hedera account id and balance. */
export function getAccountInfo(idOrEvm: string): Promise<MirrorAccountInfo> {
  return fetchAccount(idOrEvm);
}

/** Wait until the mirror node shows an account (hollow accounts appear after the funding tx). */
export async function waitForAccountOnMirror(idOrEvm: string, timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await fetchAccount(idOrEvm);
      return;
    } catch {
      await sleep(3_000);
    }
  }
  throw new Error(`mirror node did not show account ${idOrEvm} within ${timeoutMs}ms`);
}
