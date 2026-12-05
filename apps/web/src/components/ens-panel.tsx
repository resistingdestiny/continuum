"use client";

import { useCallback, useEffect, useState } from "react";
import { ensAppUrl, recordOf, resolveEnsLive, ENS_KEYS, type EnsResolution } from "@/lib/ens";
import { HashValue, StatusBadge } from "@/components/primitives";
import { truncMiddle as trunc } from "@/lib/format";

export type EnsPanelState =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; data: EnsResolution };

function useEnsResolution(
  name: string | undefined,
  textKeys: readonly string[],
  dataKeys: readonly string[] = [],
  agentIds: string[] = [],
): EnsPanelState & { refresh: () => void } {
  const [state, setState] = useState<EnsPanelState>({ state: "loading" });

  const run = useCallback(() => {
    if (!name || name === "unset") {
      setState({ state: "error", message: "no ENS name configured" });
      return;
    }
    resolveEnsLive(name, { textKeys, dataKeys, agentIds })
      .then((data) => setState({ state: "ready", data }))
      .catch((e) => setState({ state: "error", message: e instanceof Error ? e.message : String(e) }));
  }, [name, textKeys.join(","), dataKeys.join(","), agentIds.join(",")]);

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
  showOwnership = false,
}: {
  resolution: EnsResolution;
  /** If set, the continuum.execution record is checked against this address. */
  expectedExecutor?: string;
  /** Show the operator-delegation note and badges (protected agents only). */
  showOwnership?: boolean;
}) {
  const exec = recordOf(resolution, ENS_KEYS.executionAccount);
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

      {showOwnership && (
        <p className="mt-2 rounded-lg bg-accent-soft p-2.5 text-xs text-ink-2">
          The operator can update the execution record after a rotation, but can never redirect the treasury.
        </p>
      )}

      <dl className="mt-3 divide-y divide-line text-sm">
        <Row label="default address (coinType 60)" value={resolution.address} />
        <Row label="Hedera coinType address" value={resolution.hederaAddress} />
        {resolution.records.map((r) => (
          <div key={r.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <dt className="text-ink-3">{r.label}</dt>
            <dd className="flex items-center gap-2">
              {showOwnership && (
                <StatusBadge
                  value={r.operatorManaged ? "running" : "info"}
                  label={r.operatorManaged ? "operator managed" : "owner managed"}
                />
              )}
              {r.key === ENS_KEYS.executionAccount && execCheck !== null && (
                <StatusBadge
                  value={execCheck ? "passed" : "failed"}
                  label={execCheck ? "matches vault executor" : "mismatch with vault executor"}
                />
              )}
              {r.value ? (
                r.key.startsWith("continuum.") || r.key === "payment-preference" ? (
                  <HashValue value={r.value} />
                ) : (
                  <span className="mono text-xs text-ink-2">{r.value}</span>
                )
              ) : r.readError ? (
                <span className="text-xs text-amber" title={r.readError}>could not be read</span>
              ) : (
                <span className="text-xs text-ink-3">not set</span>
              )}
              <span className="mono text-[10px] text-ink-3">{r.key}</span>
            </dd>
          </div>
        ))}
        {resolution.dataRecords.map((d) => (
          <div key={d.key} className="flex flex-wrap items-start justify-between gap-2 py-2">
            <dt className="text-ink-3">payment preference</dt>
            <dd className="text-right">
              {d.valueHex === null ? (
                <span className="text-xs text-ink-3">not set</span>
              ) : d.decoded.length > 0 ? (
                <ul className="space-y-0.5">
                  {d.decoded.map((e, i) => (
                    <li key={i} className="text-sm text-ink-2">
                      {e.label}
                      {e.address && (
                        <span className="mono ml-1 text-xs text-ink-3">{trunc(e.address, 8, 6)}</span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="mono text-xs text-ink-2" title={d.valueHex}>
                  {trunc(d.valueHex, 12, 8)} (ENSIP-31 data record, raw)
                </span>
              )}
              <div className="mono mt-0.5 text-[10px] text-ink-3">{d.key}</div>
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
  textKeys,
  dataKeys = [],
  agentIds = [],
  expectedExecutor,
  showOwnership = false,
}: {
  ensName: string | undefined;
  textKeys: readonly string[];
  dataKeys?: readonly string[];
  agentIds?: string[];
  expectedExecutor?: string;
  showOwnership?: boolean;
}) {
  const res = useEnsResolution(ensName, textKeys, dataKeys, agentIds);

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
      <EnsRecordsTable resolution={res.data} expectedExecutor={expectedExecutor} showOwnership={showOwnership} />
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
  keys,
}: {
  ensName: string | undefined;
  agentIds?: string[];
  expectedExecutor?: string;
  keys: readonly string[];
}) {
  const res = useEnsResolution(ensName, keys, [], agentIds);

  if (res.state === "loading") {
    return <p className="mt-2 text-sm text-ink-3">Resolving live from Sepolia…</p>;
  }
  if (res.state === "error") {
    return <p className="mt-2 text-sm text-ink-3">ENS resolution not available yet ({res.message}).</p>;
  }

  const exec = recordOf(res.data, ENS_KEYS.executionAccount);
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
        const rec = res.data.records.find((r) => r.key === key);
        const value = rec?.value ?? null;
        return (
          <div key={key} className="flex flex-wrap items-center gap-2">
            <span className="mono w-56 shrink-0 text-xs text-ink-3">{key}</span>
            {key === ENS_KEYS.executionAccount && execMatch && (
              <StatusBadge value="passed" label="matches vault executor" />
            )}
            {value ? (
              <HashValue value={value} />
            ) : rec?.readError ? (
              <span className="text-xs text-amber" title={rec.readError}>could not be read</span>
            ) : (
              <span className="text-xs text-ink-3">not set</span>
            )}
          </div>
        );
      })}
    </div>
  );
}
