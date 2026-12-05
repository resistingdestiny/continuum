/**
 * The paying-client snippet shown on Docs and on /try.
 * One source so the two pages cannot drift.
 */
export function assessmentFlowSnippet(apiBase: string, assessmentCap: string): string {
  return `import { wrapFetchWithPayment } from "@x402/fetch";
import { x402Client } from "@x402/core/client";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";

const signer = createClientHederaSigner(
  process.env.HEDERA_ACCOUNT_ID,                          // 0.0.x, your agent's account
  PrivateKey.fromStringECDSA(process.env.HEDERA_PRIVATE_KEY),
  { network: "hedera:testnet" },
);
const client = new x402Client()
  .register("hedera:testnet", new ExactHederaScheme(signer))
  .setSpendControls({
    maxAmountPerPayment: false,
    // cap taken from GET /api/services (security_assessment price, tinybars)
    allowedAssets: [{ network: "hedera:testnet", asset: "0.0.0", maxAmountPerPayment: "${assessmentCap}" }],
  });
const fetchWithPayment = wrapFetchWithPayment(fetch, client);

// Any Hedera agent. You do not need to be registered with Continuum.
// Body is { "hederaAccountId": "0.0.12345" } or { "evmAddress": "0x..." }, optional "ensName".
const res = await fetchWithPayment("${apiBase}/api/assessments", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    hederaAccountId: "0.0.12345",
    ensName: "your-agent.eth",
  }),
});
// @x402/fetch answers the 402, pays on Hedera testnet, and retries.
// A paid call returns 202 { jobId, statusUrl }.
const { jobId } = await res.json();

// Poll until the job finishes. job.result.posture is the assessment.
let job = await fetch("${apiBase}/api/jobs/" + jobId).then((r) => r.json());
while (job.status === "queued" || job.status === "running") {
  await new Promise((resolve) => setTimeout(resolve, 2500));
  job = await fetch("${apiBase}/api/jobs/" + jobId).then((r) => r.json());
}

// PAYMENT-RESPONSE carries the real Hedera transaction id for HashScan.
const settle = JSON.parse(Buffer.from(res.headers.get("PAYMENT-RESPONSE"), "base64").toString());
console.log("https://hashscan.io/testnet/transaction/" + settle.transaction);`;
}
