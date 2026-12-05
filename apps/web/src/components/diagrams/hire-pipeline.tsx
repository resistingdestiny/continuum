"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { usePoll } from "@/lib/usePoll";
import { ENS_KEYS, resolveEnsLive } from "@/lib/ens";
import { truncMiddle } from "@/lib/format";
import { useDraw } from "./use-draw";

const STEPS = [
  { n: "01", title: "Resolve the name", body: "The customer resolves continuum-security.eth on Sepolia." },
  { n: "02", title: "Read the manifest", body: "Prices, payTo and the endpoint come from the name, not from a hard-coded URL." },
  { n: "03", title: "Pay over x402", body: "The first call is refused. The retry carries the Hedera payment." },
  { n: "04", title: "Get the result", body: "A posture report, or a signed attestation a counterparty can re-check." },
];

export function HirePipeline() {
  const services = usePoll(api.services, 10000);
  const [node, setNode] = useState<HTMLElement | null>(null);
  const { drawn, reduce } = useDraw(node, 0);
  const ensName = services.state === "ready" && services.data.ensName !== "unset" ? services.data.ensName : undefined;
  const records = useEnsReadout(ensName);
  const assessment = services.state === "ready" ? services.data.services.find((s) => s.id === "security_assessment") : undefined;

  return (
    <section ref={setNode} className="overflow-hidden rounded-lg border border-line bg-paper">
      <div className="border-b border-line px-5 py-4">
        <div className="label">Hiring</div>
        <h2 className="mt-1 text-lg font-semibold tracking-tight text-ink">How an agent hires Continuum</h2>
      </div>
      <div className="relative px-5 py-6">
        <div className="pointer-events-none absolute left-[12%] right-[12%] top-[3.35rem] hidden md:block" aria-hidden>
          <div className="h-px bg-line" />
          {!reduce && drawn && <span className="hire-pulse absolute -top-[3px] h-1.5 w-1.5 rounded-full bg-accent" />}
        </div>
        <ol className="grid grid-cols-1 gap-6 md:grid-cols-4">
          {STEPS.map((step, i) => (
            <li key={step.n} className="relative">
              <div className="mono text-xs text-accent">{step.n}</div>
              <h3 className="mt-2 text-sm font-semibold text-ink">{step.title}</h3>
              <p className="mt-1 text-xs leading-relaxed text-ink-3">{step.body}</p>
              {i === 0 && (
                <pre className="mono mt-3 overflow-hidden rounded border border-line bg-bg p-2 text-[10px] leading-relaxed text-ink-2">
                  {ensName ? ensName : "name loading"}
                  {"\n"}
                  {ENS_KEYS.agentEndpointWeb}{"\n"}
                  {records?.endpoint ? truncMiddle(records.endpoint, 18, 10) : "reading"}
                  {"\n"}
                  {ENS_KEYS.attestationSigner}{"\n"}
                  {records?.signer ? truncMiddle(records.signer, 8, 6) : "reading"}
                  {"\n"}
                  {ENS_KEYS.attestationTopic}{"\n"}
                  {records?.topic ? truncMiddle(records.topic, 12, 8) : "reading"}
                </pre>
              )}
              {i === 2 && (
                <pre className="mono mt-3 overflow-hidden rounded border border-line bg-bg p-2 text-[10px] leading-relaxed text-ink-2">
                  POST /api/assessments{"\n"}
                  HTTP/1.1 402 Payment Required{"\n"}
                  price {assessment ? assessment.price.display : "from /api/services"}
                  {"\n"}
                  retry with PAYMENT-SIGNATURE{"\n"}
                  HTTP/1.1 202 Accepted
                </pre>
              )}
            </li>
          ))}
        </ol>
      </div>
      <style>{`
        @keyframes hire-pulse {
          0% { left: 0%; }
          100% { left: 100%; }
        }
        .hire-pulse { animation: hire-pulse 3.2s linear infinite; }
        @media (prefers-reduced-motion: reduce) {
          .hire-pulse { animation: none; }
        }
      `}</style>
    </section>
  );
}

function useEnsReadout(name: string | undefined): { endpoint: string | null; signer: string | null; topic: string | null } | undefined {
  const [data, setData] = useState<{ endpoint: string | null; signer: string | null; topic: string | null }>();
  useEffect(() => {
    if (!name) return;
    let cancelled = false;
    resolveEnsLive(name, {
      textKeys: [ENS_KEYS.agentEndpointWeb, ENS_KEYS.attestationSigner, ENS_KEYS.attestationTopic],
    })
      .then((res) => {
        if (cancelled) return;
        const value = (key: string) => res.records.find((r) => r.key === key)?.value ?? null;
        setData({
          endpoint: value(ENS_KEYS.agentEndpointWeb),
          signer: value(ENS_KEYS.attestationSigner),
          topic: value(ENS_KEYS.attestationTopic),
        });
      })
      .catch(() => {
        if (!cancelled) setData({ endpoint: null, signer: null, topic: null });
      });
    return () => {
      cancelled = true;
    };
  }, [name]);
  return data;
}
