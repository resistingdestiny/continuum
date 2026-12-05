/**
 * Demo customer: an agent buying a Continuum security assessment over x402.
 *
 * Flow: GET /api/services (discover prices) -> POST /api/assessments unpaid
 * (402 challenge) -> pay on Hedera testnet -> 202 + job id. Then it replays
 * the same payment payload once to show the gate rejecting the reuse.
 *
 * Run:
 *   pnpm --filter @continuum/api start   # in another shell
 *   pnpm exec tsx scripts/demo-customer-pay.ts
 */
import { env, formatHbar, hashscanTxUrl } from "../packages/shared/src/index.ts";
import { createPaidFetch } from "../packages/payments/src/index.ts";

const base = (env.opt("DEMO_API_BASE") ?? env.publicApiBase()).replace(/\/+$/, "");

async function main(): Promise<void> {
  const accountId = env.req("DEMO_CUSTOMER_ACCOUNT_ID");
  console.log(`Continuum API: ${base}`);
  console.log(`Demo customer payer account: ${accountId}`);

  // 1. Discover services and prices.
  const manifest = (await (await fetch(`${base}/api/services`)).json()) as {
    payTo: string;
    services: { id: string; method: string; path: string; price: { display: string } }[];
  };
  console.log(`\n/services manifest (payTo ${manifest.payTo}):`);
  for (const s of manifest.services) console.log(`  ${s.method} ${s.path}  ${s.price.display}  [${s.id}]`);

  // 2. Unpaid call: expect a 402 challenge.
  const unpaid = await fetch(`${base}/api/assessments`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agentId: "atlas" }),
  });
  console.log(`\nUnpaid POST /api/assessments -> HTTP ${unpaid.status}`);
  if (unpaid.status !== 402) throw new Error(`expected 402, got ${unpaid.status}: ${await unpaid.text()}`);
  const challenge = (await unpaid.json()) as { price?: { display: string } };
  console.log(`402 challenge price: ${challenge.price?.display}`);

  // 3. Pay with x402 on Hedera testnet. Capture the payment header so the
  //    replay check below can present the exact same payload again.
  let capturedSignature: string | undefined;
  const paidFetch = createPaidFetch({
    accountId,
    privateKey: env.req("DEMO_CUSTOMER_KEY"),
    maxPerRequest: 200_000_000n, // 2 HBAR local cap
    fetchImpl: (input, init) => {
      const h = new Headers(init?.headers).get("PAYMENT-SIGNATURE");
      if (h) capturedSignature = h;
      return globalThis.fetch(input, init);
    },
  });
  console.log("\nPaying...");
  const { response, payment } = await paidFetch(`${base}/api/assessments`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agentId: "atlas" }),
  });
  const body = (await response.json()) as { jobId?: string; statusUrl?: string; error?: string };
  console.log(`Paid POST /api/assessments -> HTTP ${response.status}`, body);
  if (response.status !== 202 || !payment) throw new Error(`expected 202 with a settled payment, got ${response.status}`);
  console.log(`\nSettled payment: ${payment.transactionId} (${formatHbar(payment.amount)})`);
  console.log(`HashScan: ${hashscanTxUrl(payment.transactionId)}`);
  console.log(`Job: ${body.jobId}  status: ${base}${body.statusUrl}`);

  // 4. Replay: present the same payment payload again; the gate must refuse.
  if (capturedSignature) {
    const replay = await fetch(`${base}/api/assessments`, {
      method: "POST",
      headers: { "content-type": "application/json", "PAYMENT-SIGNATURE": capturedSignature },
      body: JSON.stringify({ agentId: "atlas" }),
    });
    const replayBody = (await replay.json()) as { error?: string };
    console.log(`\nReplay with the same payment payload -> HTTP ${replay.status}`, replayBody.error ?? replayBody);
    if (replay.status === 202) throw new Error("REPLAY WAS FULFILLED - this must never happen");
  }
  console.log("\nDone: 402 challenge, real testnet payment, fulfilment after confirmation, replay rejected.");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
