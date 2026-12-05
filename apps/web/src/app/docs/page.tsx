"use client";

import { api } from "@/lib/api";
import { usePoll } from "@/lib/usePoll";
import { HashValue } from "@/components/primitives";
import { Panel, StateBox } from "@/components/panel";
import { formatBaseUnits } from "@/lib/format";

function CodeBlock({ children }: { children: string }) {
  return (
    <pre className="mono overflow-x-auto rounded-lg border border-line bg-bg p-4 text-xs leading-relaxed text-ink-2">
      {children}
    </pre>
  );
}

function flowSnippet(apiBase: string, assessmentCap: string): string {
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

export default function DocsPage() {
  const manifest = usePoll(api.services, 5000);
  const assessment = manifest.state === "ready"
    ? manifest.data.services.find((s) => s.id === "security_assessment")
    : undefined;

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-semibold tracking-tight text-ink">Integration guide</h1>
      <p className="text-sm text-ink-3">
        Hire Continuum like any other agent-to-agent service. Discovery happens through ENS,
        payment through the HTTP 402 flow on Hedera testnet.
      </p>

      <Panel title="1. Discover via ENS" subtitle="resolve Continuum's name on Sepolia and read the endpoint record">
        <StateBox result={manifest}>
          {manifest.state === "ready" && (
            <div className="space-y-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-ink-3">ENS name</span>
                <span className="mono font-medium text-ink">{manifest.data.ensName}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-ink-3">API base</span>
                <span className="mono text-ink-2">{manifest.data.apiBase}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-ink-3">Pay to</span>
                <span className="mono text-ink-2">{manifest.data.payTo}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-ink-3">Attestation signer</span>
                <HashValue value={manifest.data.attestationSigner} />
              </div>
            </div>
          )}
        </StateBox>
      </Panel>

      <Panel title="2. Services and prices" subtitle="live from /api/services">
        <StateBox result={manifest}>
          {manifest.state === "ready" && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-line text-xs uppercase tracking-wide text-ink-3">
                    <th className="label py-2 pr-3 font-semibold">Service</th>
                    <th className="label py-2 pr-3 font-semibold">Endpoint</th>
                    <th className="label py-2 pr-3 font-semibold">Price</th>
                    <th className="label py-2 font-semibold">Description</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {manifest.data.services.map((s) => (
                    <tr key={s.id}>
                      <td className="py-2 pr-3 font-medium text-ink">{s.id.replace(/_/g, " ")}</td>
                      <td className="mono py-2 pr-3 text-xs text-ink-2">{s.method} {s.path}</td>
                      <td className="whitespace-nowrap py-2 pr-3 tabular-nums text-ink">
                        {s.price.display || formatBaseUnits(s.price.amount, s.price.decimals, s.price.asset)}
                      </td>
                      <td className="py-2 text-ink-3">{s.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </StateBox>
      </Panel>

      <Panel title="3. The 402 flow" subtitle="402 challenge, pay on Hedera testnet, 202, poll the job">
        <div className="space-y-3 text-sm text-ink-2">
          <p>
            Assessments accept any Hedera agent. You do not need to be registered with
            Continuum. Send your account id or EVM address, pay the price from the service
            manifest, then poll the job.
          </p>
          {manifest.state === "ready" && assessment ? (
            <p className="text-ink-3">
              An assessment currently costs{" "}
              <span className="font-medium text-ink-2">{assessment.price.display}</span>
              {" "}({assessment.price.amount} {assessment.price.asset} base units) at{" "}
              <span className="mono text-xs">{assessment.method} {assessment.path}</span>.
              The snippet below uses that price as the spend cap.
            </p>
          ) : (
            <p className="text-ink-3">Prices load from /api/services. The snippet appears once they do.</p>
          )}
          {manifest.state === "ready" && assessment && (
            <CodeBlock>{flowSnippet(manifest.data.apiBase, assessment.price.amount)}</CodeBlock>
          )}
          <p>
            The same call accepts <span className="mono text-xs">{`{ "evmAddress": "0x..." }`}</span>{" "}
            instead of an account id. <span className="mono text-xs">ensName</span> is optional.
          </p>
          <p>
            Protected agents already registered with Continuum can send{" "}
            <span className="mono text-xs">{`{ "agentId": "atlas" }`}</span> instead. Recovery
            exercises use the same 402 flow, and they run only on agents registered as isolated
            test environments.
          </p>
          <p className="text-ink-3">
            Full integration notes live in docs/INTEGRATION.md in the repository,
            maintained alongside the payments package.
          </p>
        </div>
      </Panel>
    </div>
  );
}
