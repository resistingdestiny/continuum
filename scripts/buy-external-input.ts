/**
 * Continuum autonomously buys a genuine operating input: it discovers
 * third-party x402 resources on hedera:testnet via the facilitators' bazaar
 * discovery endpoints, picks a useful market-data feed, pays for it in HBAR
 * from the Continuum business account, and records an expense.
 *
 * Run: pnpm exec tsx scripts/buy-external-input.ts
 */
import { hashscanTxUrl } from "../packages/shared/src/index.ts";
import { createExternalInput } from "../packages/payments/src/index.ts";

async function main(): Promise<void> {
  const input = createExternalInput();
  const discovered = await input.discover();
  console.log(`Discovered ${discovered.length} x402 resources on hedera:testnet:`);
  for (const d of discovered) {
    const a = d.accepts[0];
    console.log(`  ${d.resource}  ${a.amount} of ${a.asset} -> ${a.payTo}  (${d.description ?? "no description"})`);
  }
  const { output, payment } = await input.buy("market price snapshot for the security assessment path", {});
  console.log(`\nBought input for ${payment.amount} tinybars from ${payment.serviceProviderAccount}`);
  console.log(`externalCounterparty: ${payment.externalCounterparty} (${payment.counterpartyLabel})`);
  console.log(`tx: ${payment.transactionId}`);
  console.log(`HashScan: ${hashscanTxUrl(payment.transactionId)}`);
  console.log(`\nOutput:`, JSON.stringify(output).slice(0, 600));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
