"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { Panel } from "@/components/panel";
import {
  PUBLIC_API_ORIGIN,
  PUBLIC_HOSTS,
  ensNameOnDocument,
  parseAttestation,
  runBrowserCheck,
  suggestEnsName,
  type AgentRow,
  type BrowserCheckResult,
  type CheckStep,
  type StepStatus,
} from "@/lib/check";

const STATUS_LABEL: Record<StepStatus, string> = {
  pass: "pass",
  fail: "fail",
  skipped: "skipped",
};

const STATUS_CLASS: Record<StepStatus, string> = {
  pass: "bg-green-soft text-green",
  fail: "bg-red-soft text-red",
  skipped: "bg-wash text-ink-3",
};

function StepMark({ status }: { status: StepStatus }) {
  return (
    <span className={`inline-flex rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${STATUS_CLASS[status]}`}>
      {STATUS_LABEL[status]}
    </span>
  );
}

function StepList({ steps }: { steps: CheckStep[] }) {
  return (
    <ol className="space-y-3">
      {steps.map((s, i) => (
        <li key={`${s.id}-${i}`} className="rounded-lg border border-line bg-wash/40 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <StepMark status={s.status} />
            <span className="text-sm font-medium text-ink">{s.title}</span>
          </div>
          <p className="mt-2 text-sm text-ink-2">{s.read}</p>
          <p className="mt-1 text-xs text-ink-3">
            {s.hosts.length > 0 ? `Read from ${s.hosts.join(", ")}` : "No host contacted for this step."}
          </p>
        </li>
      ))}
    </ol>
  );
}

function CheckPageInner() {
  const params = useSearchParams();
  const id = params.get("id")?.trim() ?? "";
  const [paste, setPaste] = useState("");
  const [ensName, setEnsName] = useState("");
  const [ensSource, setEnsSource] = useState<"document" | "api" | "typed" | "empty">("empty");
  const ensTouched = useRef(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BrowserCheckResult | null>(null);

  const apiUrl = useMemo(
    () => (id ? `${PUBLIC_API_ORIGIN}/api/attestations/${encodeURIComponent(id)}` : ""),
    [id],
  );

  /** Prefill the name box. A name the user typed is left alone. */
  async function prefillEns(raw: unknown): Promise<string> {
    if (ensTouched.current && ensName.trim()) return ensName;
    const parsed = parseAttestation(raw);
    if (!parsed.ok) return ensName;
    const onDoc = ensNameOnDocument(parsed.att);
    if (onDoc) {
      setEnsName(onDoc);
      setEnsSource("document");
      return onDoc;
    }
    try {
      const res = await fetch(`${PUBLIC_API_ORIGIN}/api/agents`, { cache: "no-store" });
      if (!res.ok) return ensName;
      const rows = (await res.json()) as AgentRow[];
      const suggested = suggestEnsName(parsed.att, Array.isArray(rows) ? rows : []);
      if (suggested) {
        setEnsName(suggested);
        setEnsSource("api");
        return suggested;
      }
    } catch {
      // The suggestion is optional. The check still runs with whatever is typed.
    }
    return ensName;
  }

  async function runFrom(raw: unknown, source: { kind: "api"; url: string } | { kind: "paste" }, name: string) {
    setError(null);
    setResult(null);
    const parsed = parseAttestation(raw);
    if (!parsed.ok) {
      setError(parsed.reason);
      return;
    }
    setRunning(true);
    try {
      const out = await runBrowserCheck({ att: parsed.att, source, ensName: name });
      setResult(out);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  }

  async function fetchAndCheck() {
    if (!apiUrl) return;
    setError(null);
    setResult(null);
    setRunning(true);
    try {
      const res = await fetch(apiUrl, { cache: "no-store" });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText} from ${apiUrl}`);
      const raw = await res.json();
      const parsed = parseAttestation(raw);
      if (!parsed.ok) {
        setError(parsed.reason);
        return;
      }
      const name = await prefillEns(raw);
      const out = await runBrowserCheck({ att: parsed.att, source: { kind: "api", url: apiUrl }, ensName: name });
      setResult(out);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  }

  function checkPaste() {
    let raw: unknown;
    try {
      raw = JSON.parse(paste);
    } catch {
      setError("That is not valid JSON.");
      setResult(null);
      return;
    }
    void (async () => {
      const name = await prefillEns(raw);
      await runFrom(raw, { kind: "paste" }, name);
    })();
  }

  useEffect(() => {
    if (!id) return;
    ensTouched.current = false;
    void fetchAndCheck();
    // Run once when the id in the URL changes. The button repeats it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const summary = result
    ? result.ran === 0
      ? "No check could run in your browser."
      : `${result.passed} of ${result.ran} checks passed in your browser.`
    : null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight text-ink">Check an attestation</h1>
        <p className="mt-2 max-w-3xl text-sm text-ink-2">
          This page re-reads the signature, the HCS anchor and the recovery evidence in your browser.
          Continuum's API is used for the document, when you fetch by id, and to suggest an ENS name.
          Everything else is read from Hedera's mirror node and Sepolia directly. The paid Verify
          button on the attestation page is a different check, and it still calls our API.
        </p>
      </div>

      <Panel
        title="Document"
        subtitle="The document comes from Continuum's API when fetched by id, or from JSON you paste. The name below is the only name this check uses."
      >
        <div className="space-y-4">
          <div>
            <label className="label" htmlFor="att-id">
              Attestation id
            </label>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <input
                id="att-id"
                defaultValue={id}
                key={id}
                placeholder="att_..."
                className="mono w-72 rounded-md border border-line bg-wash px-3 py-2 text-sm text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  const next = (e.target as HTMLInputElement).value.trim();
                  if (!next) return;
                  window.location.assign(`/check?id=${encodeURIComponent(next)}`);
                }}
              />
              <button
                type="button"
                onClick={() => void fetchAndCheck()}
                disabled={!apiUrl || running}
                className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-on-accent hover:opacity-90 disabled:opacity-50"
              >
                {running ? "Checking..." : "Fetch and check"}
              </button>
            </div>
            {apiUrl && (
              <p className="mt-2 text-xs text-ink-3">
                Document URL: <span className="mono text-ink-2">{apiUrl}</span>
              </p>
            )}
            {!id && (
              <p className="mt-2 text-xs text-ink-3">
                Open <span className="mono">/check?id=att_...</span> or type an id and press enter.
              </p>
            )}
          </div>
          <div>
            <label className="label" htmlFor="ens-name">
              Agent's ENS name
            </label>
            <input
              id="ens-name"
              value={ensName}
              onChange={(e) => {
                ensTouched.current = true;
                setEnsName(e.target.value);
                setEnsSource(e.target.value.trim() ? "typed" : "empty");
              }}
              placeholder="atlas.continuum-security.eth"
              className="mono mt-1 w-full max-w-md rounded-md border border-line bg-wash px-3 py-2 text-sm text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
            />
            {ensSource === "api" && (
              <p className="mt-1 text-xs text-ink-3">filled in from Continuum's API; change it to check another name</p>
            )}
            {ensSource === "document" && (
              <p className="mt-1 text-xs text-ink-3">taken from the attestation document</p>
            )}
            {ensSource === "empty" && (
              <p className="mt-1 text-xs text-ink-3">
                Leave this empty and the identity check is skipped. The guardian record is read from this name only.
              </p>
            )}
          </div>
          <div>
            <label className="label" htmlFor="att-json">
              Or paste the attestation JSON
            </label>
            <textarea
              id="att-json"
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
              rows={6}
              placeholder="{ ... }"
              className="mono mt-1 w-full rounded-md border border-line bg-wash px-3 py-2 text-xs text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
            />
            <button
              type="button"
              onClick={checkPaste}
              disabled={running || paste.trim() === ""}
              className="mt-2 rounded-lg border border-line-2 px-4 py-2 text-sm font-medium text-ink hover:bg-wash disabled:opacity-50"
            >
              Check pasted JSON
            </button>
          </div>
          {error && (
            <div className="rounded-md border border-red bg-red-soft p-3 text-sm text-ink">
              <p className="font-medium text-red">This document cannot be checked as given.</p>
              <p className="mt-1 text-ink-2">{error}</p>
            </div>
          )}
        </div>
      </Panel>

      {running && !result && (
        <Panel title="Checking" subtitle="Reading public chain endpoints from this browser">
          <p className="text-sm text-ink-3">Working. Each step is listed when the check finishes.</p>
        </Panel>
      )}

      {result && (
        <>
          <Panel
            title={summary ?? "Result"}
            subtitle={
              result.skipped > 0
                ? `${result.skipped} skipped. A skipped step is not a pass.`
                : "Every step that could run is counted above."
            }
          >
            <p className="text-sm text-ink-2">
              {result.verdictNote
                ? `Verdict: ${result.verdictNote}. ${result.failed} failed, ${result.skipped} skipped. A skipped step is not a pass.`
                : result.failed > 0
                  ? `${result.failed} failed. A failed attestation is shown as failed. Missing fields are skipped, not passed.`
                  : "No step failed. Skipped steps are listed below with the reason."}
            </p>
            {result.vaultNote && <p className="mt-2 text-xs text-ink-3">{result.vaultNote}</p>}
            {result.attestationId && (
              <p className="mt-2 text-sm">
                <Link href={`/attestations/${encodeURIComponent(result.attestationId)}`} className="text-accent hover:underline">
                  Open the attestation page
                </Link>
              </p>
            )}
          </Panel>

          <Panel title="Steps" subtitle="Pass, fail, or skipped. Each line says what was read and from which host.">
            <StepList steps={result.steps} />
          </Panel>

          <Panel title="Hosts this page contacted" subtitle="Recorded as each request was made. Nothing else.">
            {result.hosts.length === 0 ? (
              <p className="text-sm text-ink-3">No host was contacted.</p>
            ) : (
              <ul className="space-y-1">
                {result.hosts.map((h) => (
                  <li key={h} className="mono text-sm text-ink-2">
                    {h}
                    {h === PUBLIC_HOSTS.api ? " (document, when fetched by id, and the suggested ENS name)" : ""}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}

export default function CheckPage() {
  return (
    <Suspense fallback={<p className="text-sm text-ink-3">Loading the check page.</p>}>
      <CheckPageInner />
    </Suspense>
  );
}
