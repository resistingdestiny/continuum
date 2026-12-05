/** Minimal mirror-node polling so Atlas can confirm auto-created accounts. */
import { env } from "@continuum/shared";

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Wait until the mirror node shows an account (hollow accounts appear after the funding tx). */
export async function waitForAccountOnMirror(idOrEvm: string, timeoutMs = 90_000): Promise<void> {
  const url = `${env.mirrorNodeUrl()}/api/v1/accounts/${encodeURIComponent(idOrEvm)}`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // network hiccup, retry
    }
    await sleep(3_000);
  }
  throw new Error(`mirror node did not show account ${idOrEvm} within ${timeoutMs}ms`);
}
