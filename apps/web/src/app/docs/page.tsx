"use client";

import { api } from "@/lib/api";
import { usePoll } from "@/lib/usePoll";
import { HashValue } from "@/components/primitives";
import { Panel, StateBox } from "@/components/panel";
import { formatBaseUnits } from "@/lib/format";

function CodeBlock({ children }: { children: string }) {
  return (
    <pre className="mono overflow-x-auto rounded-lg bg-ink p-4 text-xs leading-relaxed text-paper">
      {children}
    </pre>
  );
}

export default function DocsPage() {
  const manifest = usePoll(api.services, 5000);

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold text-ink">Integration guide</h1>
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
                    <th className="py-2 pr-3 font-medium">Service</th>
                    <th className="py-2 pr-3 font-medium">Endpoint</th>
                    <th className="py-2 pr-3 font-medium">Price</th>
                    <th className="py-2 font-medium">Description</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {manifest.data.services.map((s) => (
                    <tr key={s.id}>
                      <td className="py-2 pr-3 font-medium text-ink">{s.id.replace(/_/g, " ")}</td>
                      <td className="mono py-2 pr-3 text-xs text-ink-2">{s.method} {s.path}</td>
                      <td className="py-2 pr-3 tabular-nums text-ink">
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

      <Panel title="3. The 402 flow" subtitle="call the endpoint, pay on Hedera testnet, retry with the payment header">
        <div className="space-y-3 text-sm text-ink-2">
          <p>
            A first request returns HTTP 402 with a payment challenge. Pay the stated amount
            to the payee on Hedera testnet through your x402 payer client, then retry the same
            request with the payment proof header. The API settles and returns the result.
          </p>
          <CodeBlock>{`const res = await fetch(\`\${API_BASE}/api/recovery-exercises\`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ agentId: "your-agent-id" }),
});
if (res.status === 402) {
  const challenge = await res.json();   // price, payTo, network
  const payment = await x402Payer.pay(challenge); // pays on Hedera testnet
  const paid = await fetch(\`\${API_BASE}/api/recovery-exercises\`, {
    method: "POST",
    headers: { "content-type": "application/json", ...payment.proofHeader },
    body: JSON.stringify({ agentId: "your-agent-id" }),
  });
  const { jobId } = await paid.json(); // poll GET /api/jobs/:jobId
}`}</CodeBlock>
          <p className="text-ink-3">
            The full integration notes live in docs/INTEGRATION.md in the repository,
            maintained alongside the payments package.
          </p>
        </div>
      </Panel>
    </div>
  );
}
