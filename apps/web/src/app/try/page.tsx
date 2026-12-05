"use client";

import Link from "next/link";
import { api } from "@/lib/api";
import { usePoll } from "@/lib/usePoll";
import { Panel, StateBox } from "@/components/panel";
import { formatBaseUnits } from "@/lib/format";
import { assessmentFlowSnippet } from "@/lib/flow-snippet";

function CodeBlock({ children }: { children: string }) {
  return (
    <pre className="mono overflow-x-auto rounded-lg border border-line bg-bg p-4 text-xs leading-relaxed text-ink-2">
      {children}
    </pre>
  );
}

export default function TryPage() {
  const manifest = usePoll(api.services, 5000);
  const assessment = manifest.state === "ready"
    ? manifest.data.services.find((s) => s.id === "security_assessment")
    : undefined;

  return (
    <div className="space-y-6">
      <div>
        <div className="label">Be a customer</div>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-ink">Pay Continuum from your own wallet</h1>
        <p className="mt-2 max-w-2xl text-sm text-ink-3">
          This buys a security assessment of any Hedera testnet account. Use your own account if you have one.
          Your key stays on your machine. Continuum never asks for it and the snippet never sends it.
        </p>
      </div>

      <Panel title="1. Get test HBAR" subtitle="Hedera testnet only. This spends nothing on mainnet.">
        <p className="text-sm text-ink-2">
          Create a free Hedera testnet account at the portal. The faucet funds it with test HBAR.
        </p>
        <a
          href="https://portal.hedera.com"
          target="_blank"
          rel="noopener noreferrer"
          className="mt-3 inline-block rounded-md bg-ink px-3 py-1.5 text-sm font-semibold text-bg hover:bg-white"
        >
          Open the Hedera portal faucet
        </a>
      </Panel>

      <Panel title="2. Prices, live from /api/services" subtitle="the snippet uses the assessment price as its spend cap">
        <StateBox result={manifest}>
          {manifest.state === "ready" && (
            <table className="w-full text-left text-sm">
              <tbody className="divide-y divide-line">
                {manifest.data.services.map((s) => (
                  <tr key={s.id}>
                    <td className="py-2 pr-3 font-medium text-ink">{s.id.replace(/_/g, " ")}</td>
                    <td className="mono py-2 pr-3 text-xs text-ink-3">{s.method} {s.path}</td>
                    <td className="py-2 tabular-nums text-ink">
                      {s.price.display || formatBaseUnits(s.price.amount, s.price.decimals, s.price.asset)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </StateBox>
      </Panel>

      <Panel title="3. Run the paying client" subtitle="on your own machine, with your account id and key in environment variables">
        <div className="space-y-3 text-sm text-ink-2">
          <p>
            Put <span className="mono text-xs">HEDERA_ACCOUNT_ID</span> and{" "}
            <span className="mono text-xs">HEDERA_PRIVATE_KEY</span> in your environment. Then replace{" "}
            <span className="mono text-xs">0.0.12345</span> with the account you want assessed. Your own account is a good choice.
          </p>
          <p className="font-medium text-ink">
            Your key stays on your machine. Continuum never asks for it and the snippet never sends it.
          </p>
          {manifest.state === "ready" && assessment ? (
            <CodeBlock>{assessmentFlowSnippet(manifest.data.apiBase, assessment.price.amount)}</CodeBlock>
          ) : (
            <p className="text-ink-3">The snippet appears once /api/services loads, so the spend cap matches the live price.</p>
          )}
        </div>
      </Panel>

      <Panel title="4. What happens next" subtitle="the payment shows up on the Economics page">
        <div className="space-y-2 text-sm text-ink-2">
          <p>
            Continuum classifies a payer as external only when its funding history shows no link to the team's
            accounts, and counts everything else as demo.
          </p>
          <p>
            <Link href="/economics" className="text-accent hover:underline">
              Open Economics
            </Link>{" "}
            to see the payment, its label, and whether it counted as external or demo.
          </p>
        </div>
      </Panel>
    </div>
  );
}
