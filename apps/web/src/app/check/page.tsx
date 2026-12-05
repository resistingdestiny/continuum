"use client";

import { normalize } from "viem/ens";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { Panel } from "@/components/panel";
import {
  PUBLIC_API_ORIGIN,
  PUBLIC_HOSTS,
  createHostLog,
  applySuggestion,
  ensNameOnDocument,
  fetchEnsSuggestion,
  parseAttestation,
  runBrowserCheck,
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

/** A name from a link is used only if it is a plausible ENS name: at most 255 characters and normalizable. */
function validLinkName(raw: string | null): string {
  const name = raw?.trim() ?? "";
  if (!name || name.length > 255) return "";
  try {
    return normalize(name);
  } catch {
    return "";
  }
}

function CheckPageInner() {
  const params = useSearchParams();
  const id = params.get("id")?.trim() ?? "";
  const [paste, setPaste] = useState("");
  // A name in the link is used as typed input: the visitor can change it, and the check
  // still requires its continuum.treasury to be this attestation's vault.
  const linkName = validLinkName(params.get("name"));
  const [ensName, setEnsName] = useState(linkName);
  const [ensSource, setEnsSource] = useState<"document" | "api" | "typed" | "link" | "empty">(linkName ? "link" : "empty");
  const [suggestionNote, setSuggestionNote] = useState<string | null>(null);
  const ensTouched = useRef(linkName !== "");
  const hostLog = useRef(createHostLog());
  const [hosts, setHosts] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BrowserCheckResult | null>(null);

  const apiUrl = useMemo(
    () => (id ? `${PUBLIC_API_ORIGIN}/api/attestations/${encodeURIComponent(id)}` : ""),
    [id],
  );

  function rememberHosts() {
    setHosts([...hostLog.current.hosts]);
  }

  /** Name from the document only. Never calls the API, and never overwrites a box the user touched. */
  function nameFromDocument(raw: unknown): string {
    if (ensTouched.current) return ensName;
    const parsed = parseAttestation(raw);
    if (!parsed.ok) return ensName;
    const onDoc = ensNameOnDocument(parsed.att);
    if (!onDoc) return ensName;
    setEnsName(onDoc);
    setEnsSource("document");
    return onDoc;
  }

  async function suggestFromApi(raw: unknown): Promise<string> {
    const parsed = parseAttestation(raw);
    if (!parsed.ok) return ensName;
    const suggestion = await fetchEnsSuggestion(
      parsed.att,
      async (url) => {
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
        return res.json();
      },
      PUBLIC_API_ORIGIN,
      hostLog.current,
    );
    rememberHosts();
    const applied = applySuggestion(ensName, suggestion);
    setSuggestionNote(applied.note);
    if (applied.filled) {
      setEnsName(applied.name);
      setEnsSource("api");
      ensTouched.current = false;
    }
    // A click fills the box and runs the check with that name.
    const source = paste.trim() ? ({ kind: "paste" } as const) : apiUrl ? ({ kind: "api", url: apiUrl } as const) : null;
    if (source) await runFrom(raw, source, applied.name);
    return applied.name;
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
      const out = await runBrowserCheck({ att: parsed.att, source, ensName: name, log: hostLog.current });
      rememberHosts();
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
      const name = nameFromDocument(raw);
      const out = await runBrowserCheck({ att: parsed.att, source: { kind: "api", url: apiUrl }, ensName: name, log: hostLog.current });
      rememberHosts();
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
    void runFrom(raw, { kind: "paste" }, nameFromDocument(raw));
  }

  useEffect(() => {
    if (!id) return;
    ensTouched.current = false;
    hostLog.current = createHostLog();
    setHosts([]);
    void fetchAndCheck();
    // Run once when the id in the URL changes. The button repeats it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const summary = result ? `${result.banner.label}: ${result.banner.text}` : null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight text-ink">Check an attestation</h1>
        <p className="mt-2 max-w-3xl text-sm text-ink-2">
          This page re-reads the signature, the HCS anchor and the recovery evidence in your browser.
          Continuum's API is used for the document, when you fetch by id. An ENS name is suggested from that API only if you ask. Everything else is read from Hedera's mirror node and Sepolia directly. The paid Verify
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
            <button
              type="button"
              onClick={() => {
                void (async () => {
                  let raw: unknown = null;
                  if (paste.trim()) {
                    try {
                      raw = JSON.parse(paste);
                    } catch {
                      setError("That is not valid JSON.");
                      return;
                    }
                  } else if (apiUrl) {
                    hostLog.current.note(PUBLIC_HOSTS.api);
                    rememberHosts();
                    const res = await fetch(apiUrl, { cache: "no-store" });
                    if (!res.ok) {
                      setError(`${res.status} ${res.statusText} from ${apiUrl}`);
                      return;
                    }
                    raw = await res.json();
                  }
                  if (raw) await suggestFromApi(raw);
                })();
              }}
              className="mt-2 rounded-lg border border-line-2 px-3 py-1.5 text-sm text-ink hover:bg-wash"
            >
              Suggest from Continuum's API
            </button>
            {suggestionNote && <p className="mt-1 text-xs text-ink-3">{suggestionNote}</p>}
            {ensSource === "api" && (
              <p className="mt-1 text-xs text-ink-3">filled in from Continuum's API; change it to check another name</p>
            )}
            {ensSource === "link" && (
              <p className="mt-1 text-xs text-ink-3">from the link you followed; change it to check another name</p>
            )}
            {ensSource === "document" && (
              <p className="mt-1 text-xs text-ink-3">taken from the attestation document</p>
            )}
            {ensSource === "empty" && (
              <p className="mt-1 text-xs text-ink-3">
                Leave this empty and the identity check is skipped. A skipped check is not a pass, so a current document shows incomplete; a document issued before the refused-call field shows legacy only when that field's check is its only gap.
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
            subtitle={`${result.passed} passed, ${result.failed} failed, ${result.skipped} skipped. The document step is not counted. A skipped check is not a pass.`}
          >
            <p className="text-sm text-ink-2">
              {result.banner.kind === "legacy"
                ? result.banner.text
                : result.verdictNote
                  ? `Verdict: ${result.verdictNote}. ${result.failed} failed, ${result.skipped} skipped. A skipped step is not a pass.`
                  : result.banner.kind === "fail"
                    ? `${result.failed} failed. A failed check fails the verdict. A skipped check is not a pass.`
                    : result.banner.kind === "incomplete"
                      ? result.banner.text
                      : "Every required check passed. Skipped steps, if any, are listed below with the reason."}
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

          <Panel title="Hosts this page contacted" subtitle="Every host a request on this page went to. Nothing else.">
            {hosts.length === 0 ? (
              <p className="text-sm text-ink-3">No host was contacted.</p>
            ) : (
              <ul className="space-y-1">
                {hosts.map((h) => (
                  <li key={h} className="mono text-sm text-ink-2">
                    {h}
                    {h === PUBLIC_HOSTS.api ? " (the document, when fetched by id, and the ENS name only if you asked for a suggestion)" : ""}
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
