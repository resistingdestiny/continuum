"use client";

import type { ApiResult } from "@/lib/api";

/** Uniform loading / error / empty states for every panel. Never shows fake data. */
export function StateBox({
  result,
  isEmpty,
  emptyLabel = "Nothing here yet.",
  errorHint = "The Continuum API is not reachable or this part is not available yet.",
  children,
}: {
  result: ApiResult<unknown>;
  isEmpty?: boolean;
  emptyLabel?: string;
  errorHint?: string;
  children: React.ReactNode;
}) {
  if (result.state === "loading") {
    return (
      <div className="flex h-24 items-center justify-center text-sm text-ink-3" role="status">
        <span className="animate-pulse">Loading…</span>
      </div>
    );
  }
  if (result.state === "error") {
    return (
      <div className="rounded-lg border border-line bg-wash p-4 text-sm">
        <p className="font-medium text-ink-2">Not available yet</p>
        <p className="mt-1 text-ink-3">{errorHint}</p>
        <p className="mono mt-2 text-xs text-ink-3">{result.message}</p>
      </div>
    );
  }
  if (isEmpty) {
    return (
      <div className="rounded-lg border border-line bg-wash p-4 text-sm text-ink-3">{emptyLabel}</div>
    );
  }
  return <>{children}</>;
}

export function Panel({
  title,
  subtitle,
  action,
  children,
}: {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-line bg-paper p-5 shadow-[0_1px_2px_rgba(11,21,38,0.05)]">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-ink">{title}</h2>
          {subtitle && <p className="mt-0.5 text-sm text-ink-3">{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}
