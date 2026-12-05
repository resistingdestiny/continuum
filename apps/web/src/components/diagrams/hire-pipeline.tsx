"use client";

import { useState } from "react";
import { useDraw } from "./use-draw";

const STEPS = [
  { n: "01", title: "Find it on ENS", body: "continuum-security.eth" },
  { n: "02", title: "Read the manifest", body: "endpoint from ENS, prices from the manifest" },
  { n: "03", title: "Pay over x402", body: "in HBAR on Hedera" },
  { n: "04", title: "Get the result", body: "a posture report, a signed attestation anchored on HCS, or a verification of one" },
];

export function HirePipeline() {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const { drawn, reduce } = useDraw(node, 0);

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
          {STEPS.map((step) => (
            <li key={step.n} className="relative">
              <div className="mono text-xs text-accent">{step.n}</div>
              <h3 className="mt-2 text-sm font-semibold text-ink">{step.title}</h3>
              <p className="mt-1 text-xs leading-relaxed text-ink-3">{step.body}</p>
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

