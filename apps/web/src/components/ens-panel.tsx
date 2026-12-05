"use client";

import { useCallback, useEffect, useState } from "react";
import { ensAppUrl, recordOf, resolveEnsLive, type EnsResolution } from "@/lib/ens";
import { HashValue, StatusBadge } from "@/components/primitives";

export type EnsPanelState =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; data: EnsResolution };

function useEnsResolution(name: string | undefined, agentIds: string[]): EnsPanelState & { refresh: () => void } {
  const [state, setState] = useState<EnsPanelState>({ state: "loading" });

  const run = useCallback(() => {
    if (!name || name === "unset") {
      setState({ state: "error", message: "no ENS name configured" });
      return;
    }
    resolveEnsLive(name, agentIds)
      .then((data) => setState({ state: "ready", data }))
      .catch((e) => setState({ state: "error", message: e instanceof Error ? e.message : String(e) }));
  }, [name, agentIds.join(",")]);

  useEffect(() => {
    run();
  }, [run]);

  return { ...state, refresh: run } as EnsPanelState & { refresh: () => void };
}

function timeHms(d: Date): string {
  return d.toLocaleTimeString("en-GB", { hour12: false });
}

/** Full ENS record table, resolved live from Sepolia in the browser. */
export function EnsRecordsTable({
  resolution,
  expectedExecutor,
}: {
  resolution: EnsResolution;
  /** If set, the continuum.execution record is checked against this address. */
  expectedExecutor?: string;
}) {
  const exec = recordOf(resolution, "continuum.execution");
  const execCheck =
    expectedExecutor === undefined
      ? null
      : exec && expectedExecutor && exec.toLowerCase() === expectedExecutor.toLowerCase();

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 text-xs text-ink-3">
        <span>
          resolved live at {timeHms(resolution.resolvedAt)} from Sepolia block{" "}
          <span className="mono">{resolution.blockNumber.toString()}</span>
        </span>
        <a href={ensAppUrl(resolution.name)} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
          app.ens.domains ↗
        </a>
      </div>

      <dl className="mt-3 divide-y divide-line text-sm">
        <Row label="default address" value={resolution.address} />
        <Row label="Hedera coinType address" value={resolution.hederaAddress} />
        {resolution.records.map((r) => (
          <div key={r.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <dt className="text-ink-3">{r.label}</dt>
            <dd className="flex items-center gap-2">
              {r.key === "continuum.execution" && execCheck !== null && (
                <StatusBadge
                  value={execCheck ? "passed" : "failed"}
                  label={execCheck ? "matches vault executor" : "mismatch with vault executor"}
                />
              )}
              {r.value ? (
                r.key.startsWith("continuum.") || r.key === "payment" ? (
                  <HashValue value={r.value} />
                ) : (
                  <span className="mono text-xs text-ink-2">{r.value}</span>
                )
              ) : (
                <span className="text-xs text-ink-3">not set</span>
              )}
              <span className="mono text-[10px] text-ink-3">{r.key}</span>
            </dd>
          </div>
        ))}
      </dl>

      {resolution.agentRegistrations.length > 0 && (
        <div className="mt-3 border-t border-line pt-3">
          <div className="mb-1 text-sm font-medium text-ink-2">ENSIP-25 agent registrations</div>
          {resolution.agentRegistrations.map((r) => (
            <div key={r.key} className="flex flex-wrap items-center gap-2 py-1 text-sm">
              <span className="mono break-all text-xs text-ink-2">{r.key}</span>
              <span className="mono text-xs text-ink-3">= {r.value}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 py-2">
      <dt className="text-ink-3">{label}</dt>
      <dd>{value ? <HashValue value={value} /> : <span className="text-xs text-ink-3">not set</span>}</dd>
    </div>
  );
}

/** Panel that resolves one ENS name live in the browser and renders the result. */
export function EnsLivePanel({
  ensName,
  agentIds = [],
  expectedExecutor,
}: {
  ensName: string | undefined;
  agentIds?: string[];
  expectedExecutor?: string;
}) {
  const res = useEnsResolution(ensName, agentIds);

  if (res.state === "loading") {
    return (
      <div className="flex h-24 items-center justify-center text-sm text-ink-3" role="status">
        <span className="animate-pulse">Resolving live from Sepolia…</span>
      </div>
    );
  }
  if (res.state === "error") {
    return (
      <div className="rounded-lg border border-line bg-wash p-4 text-sm">
        <p className="font-medium text-ink-2">ENS resolution not available yet</p>
        <p className="mt-1 text-ink-3">The name is not configured, or the Sepolia RPC is unreachable from this browser.</p>
        <p className="mono mt-2 text-xs text-ink-3">{res.message}</p>
      </div>
    );
  }
  return (
    <div>
      <EnsRecordsTable resolution={res.data} expectedExecutor={expectedExecutor} />
      <button
        type="button"
        onClick={res.refresh}
        className="mt-2 rounded-md border border-line px-3 py-1 text-xs font-medium text-ink-2 hover:bg-wash"
      >
        Re-resolve
      </button>
    </div>
  );
}

/** Compact identity summary for cards: the key records plus the live block stamp. */
export function EnsCompact({
  ensName,
  agentIds = [],
  expectedExecutor,
  keys = ["continuum.execution", "continuum.credential-version", "continuum.status"],
}: {
  ensName: string | undefined;
  agentIds?: string[];
  expectedExecutor?: string;
  keys?: string[];
}) {
  const res = useEnsResolution(ensName, agentIds);

  if (res.state === "loading") {
    return <p className="mt-2 text-sm text-ink-3">Resolving live from Sepolia…</p>;
  }
  if (res.state === "error") {
    return <p className="mt-2 text-sm text-ink-3">ENS resolution not available yet ({res.message}).</p>;
  }

  const exec = recordOf(res.data, "continuum.execution");
  const execMatch =
    expectedExecutor !== undefined &&
    !!exec &&
    exec.toLowerCase() === expectedExecutor.toLowerCase();

  return (
    <div className="mt-2 space-y-1.5 text-sm">
      <div className="text-xs text-ink-3">
        resolved live at {res.data.resolvedAt.toLocaleTimeString("en-GB", { hour12: false })} from Sepolia block{" "}
        <span className="mono">{res.data.blockNumber.toString()}</span>
      </div>
      {keys.map((key) => {
        const value = recordOf(res.data, key);
        return (
          <div key={key} className="flex flex-wrap items-center gap-2">
            <span className="mono w-56 shrink-0 text-xs text-ink-3">{key}</span>
            {key === "continuum.execution" && execMatch && (
              <StatusBadge value="passed" label="matches vault executor" />
            )}
            {value ? <HashValue value={value} /> : <span className="text-xs text-ink-3">not set</span>}
          </div>
        );
      })}
    </div>
  );
}
