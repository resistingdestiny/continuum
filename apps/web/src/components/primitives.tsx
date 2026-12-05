"use client";

import { useState } from "react";
import { truncMiddle } from "@/lib/format";
import type { TxRef } from "@continuum/shared";

/** Copy button with feedback. */
export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        } catch {
          // clipboard unavailable
        }
      }}
      aria-label={copied ? "Copied" : "Copy"}
      title={copied ? "Copied" : "Copy"}
      className={`inline-flex h-5 w-5 items-center justify-center rounded border border-line transition-colors hover:border-line-2 hover:bg-wash ${
        copied ? "text-green" : "text-ink-3 hover:text-ink"
      }`}
    >
      {copied ? (
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden>
          <path d="M5 12.5 10 17 19 7" />
        </svg>
      ) : (
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden>
          <rect x="8" y="8" width="12" height="12" rx="2" />
          <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
        </svg>
      )}
    </button>
  );
}

/** Monospace identifier, truncated in the middle, with a copy button. */
export function HashValue({ value, head = 10, tail = 8 }: { value: string; head?: number; tail?: number }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className="mono whitespace-nowrap rounded bg-wash px-1.5 py-0.5 text-xs text-ink-2" title={value}>
        {truncMiddle(value, head, tail)}
      </span>
      <CopyButton text={value} />
    </span>
  );
}

const badgeStyles: Record<string, string> = {
  protected: "bg-green-soft text-green",
  at_risk: "bg-amber-soft text-amber",
  compromised: "bg-red-soft text-red",
  recovering: "bg-blue-soft text-blue",
  unknown: "bg-wash text-ink-3",
  succeeded: "bg-green-soft text-green",
  failed: "bg-red-soft text-red",
  running: "bg-blue-soft text-blue",
  queued: "bg-wash text-ink-3",
  settled: "bg-green-soft text-green",
  pending: "bg-amber-soft text-amber",
  passed: "bg-green-soft text-green",
  partial: "bg-amber-soft text-amber",
  info: "bg-wash text-ink-3",
  success: "bg-green-soft text-green",
  warning: "bg-amber-soft text-amber",
  error: "bg-red-soft text-red",
  revenue: "bg-green-soft text-green",
  expense: "bg-red-soft text-red",
  low: "bg-wash text-ink-3",
  medium: "bg-amber-soft text-amber",
  high: "bg-red-soft text-red",
  critical: "bg-red-soft text-red",
};

export function StatusBadge({ value, label }: { value: string; label?: string }) {
  const style = badgeStyles[value] ?? "bg-wash text-ink-3";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset ring-current/20 ${
        label ? "" : "uppercase tracking-wide"
      } ${style}`}
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden />
      {(label ?? value).replace(/_/g, " ")}
    </span>
  );
}

/** External explorer link for a transaction reference. */
export function TxLink({ tx }: { tx: TxRef }) {
  return (
    <a
      href={tx.url}
      target="_blank"
      rel="noopener noreferrer"
      className="mono inline-flex items-center gap-1 text-xs text-accent hover:text-ink hover:underline"
      title={tx.id}
    >
      {truncMiddle(tx.evmHash ?? tx.id, 10, 8)}
      <span aria-hidden>↗</span>
    </a>
  );
}
