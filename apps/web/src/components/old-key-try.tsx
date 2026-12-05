"use client";

import { useEffect, useState } from "react";
import { Panel } from "@/components/panel";
import { HashValue } from "@/components/primitives";
import { ApiError, tryOldKey, type OldKeyTry } from "@/lib/api";
import { formatHbar } from "@/lib/format";

/**
 * A judge enters any address. A key Continuum has already replaced tries to
 * send 1 HBAR from Atlas's vault to it. The vault refuses, and the judge opens
 * the reverted transaction on HashScan. Not mounted: the page that hosts it
 * is wired at merge.
 */
export function OldKeyTryPanel() {
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorTx, setErrorTx] = useState<{ id: string; url: string } | null>(null);
  const [errorRemaining, setErrorRemaining] = useState<number | null>(null);
  const [retryAfter, setRetryAfter] = useState<number | null>(null);
  const [result, setResult] = useState<OldKeyTry | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const waitLeft = retryAfter ? Math.max(0, Math.ceil((retryAfter - now) / 1000)) : 0;

  useEffect(() => {
    if (!retryAfter) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [retryAfter]);

  async function submit() {
    setBusy(true);
    setError(null);
    setErrorTx(null);
    setErrorRemaining(null);
    setRetryAfter(null);
    try {
      setResult(await tryOldKey(to.trim()));
    } catch (e) {
      setResult(null);
      setError(e instanceof Error ? e.message : String(e));
      if (e instanceof ApiError) {
        setErrorTx(e.tx ?? null);
        setErrorRemaining(e.remainingRuns ?? null);
        if (e.retryAfterSeconds) {
          setRetryAfter(Date.now() + e.retryAfterSeconds * 1000);
        }
      }
    } finally {
      setBusy(false);
    }
  }

  const triesLeft = result?.remainingToday;

  return (
    <Panel
      title="Try the old key yourself"
      subtitle="A live demo. The key was already replaced. This sends one real testnet transaction that the vault refuses."
    >
      <p className="text-sm leading-relaxed text-ink-2">
        This key was Atlas&apos;s execution key until Continuum replaced it. Enter any address, yours if you like, and it will try to send 1 HBAR from Atlas&apos;s vault there.
      </p>
      <form
        className="mt-4 flex flex-col gap-3 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="sr-only" htmlFor="old-key-to">
          Recipient address
        </label>
        <input
          id="old-key-to"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          placeholder="0x… or 0.0.x"
          spellCheck={false}
          autoComplete="off"
          className="mono min-w-0 flex-1 rounded-md border border-line bg-wash px-3 py-2 text-sm text-ink placeholder:text-ink-3 focus:border-line-2 focus:outline-none"
        />
        <button
          type="submit"
          disabled={busy || waitLeft > 0 || to.trim() === ""}
          className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-on-accent hover:opacity-90 disabled:opacity-50"
        >
          {busy ? "Sending…" : waitLeft > 0 ? `Wait ${waitLeft}s` : "Try the old key"}
        </button>
      </form>
      <p className="mt-2 text-xs text-ink-3">
        Sends one real testnet transaction (the old key pays the fee). Limited to a few tries a day.
      </p>

      {error && (
        <div className="mt-4 rounded-md border border-line bg-wash p-4 text-sm">
          <p className="font-medium text-ink-2">{waitLeft > 0 ? "Too many tries" : "The try did not complete"}</p>
          <p className="mono mt-1 text-xs text-ink-3">{error}</p>
          {errorTx && (
            <a
              href={errorTx.url}
              target="_blank"
              rel="noopener noreferrer"
              className="mono mt-2 inline-flex items-center gap-1 text-xs text-accent hover:text-ink hover:underline"
            >
              Open the transaction on HashScan
              <span aria-hidden>↗</span>
            </a>
          )}
          {typeof errorRemaining === "number" && (
            <p className="mt-2 text-xs text-ink-3">
              {errorRemaining === 0
                ? "No tries left today."
                : `${errorRemaining} ${errorRemaining === 1 ? "try" : "tries"} left today.`}
            </p>
          )}
        </div>
      )}

      {result && (
        <div className="mt-4 space-y-3 rounded-md border border-line bg-wash p-4 text-sm">
          <p className="font-medium text-ink">
            Refused by the vault: {result.revertReason}. Nothing moved.
          </p>
          <a
            href={result.tx.hashscanUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mono inline-flex items-center gap-1 text-xs text-accent hover:text-ink hover:underline"
          >
            Open the reverted transaction on HashScan
            <span aria-hidden>↗</span>
          </a>
          <p className="text-xs text-ink-3">Sent to {result.to}</p>
          <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
            <div>
              <dt className="label">Old key</dt>
              <dd className="mt-1">
                <HashValue value={result.keyAddress} />
              </dd>
            </div>
            <div>
              <dt className="label">Vault balance</dt>
              <dd className="mt-1 text-ink-2">
                {formatHbar(result.vaultBalanceBefore)} HBAR before, {formatHbar(result.vaultBalanceAfter)} HBAR after
              </dd>
            </div>
          </dl>
          {typeof triesLeft === "number" && (
            <p className="text-xs text-ink-3">
              {triesLeft === 0
                ? "No tries left today."
                : `${triesLeft} ${triesLeft === 1 ? "try" : "tries"} left today.`}
            </p>
          )}
        </div>
      )}
    </Panel>
  );
}
