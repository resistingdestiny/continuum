"use client";

import type { ApiResult } from "@/lib/api";
import { firstLine } from "@/lib/captions";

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
      <div className="space-y-2 py-2" role="status" aria-label="Loading">
        <div className="h-3 w-2/3 animate-pulse rounded bg-wash" />
        <div className="h-3 w-1/2 animate-pulse rounded bg-wash" />
        <div className="h-3 w-3/5 animate-pulse rounded bg-wash" />
      </div>
    );
  }
  if (result.state === "error") {
    return (
      <div className="rounded-md border border-line bg-wash p-4 text-sm">
        <p className="font-medium text-ink-2">Not available yet</p>
        <p className="mt-1 text-ink-3">{errorHint}</p>
        <p className="mono mt-2 text-xs text-ink-3">{firstLine(result.message)}</p>
      </div>
    );
  }
  if (isEmpty) {
    return (
      <div className="rounded-md border border-dashed border-line-2 p-4 text-sm text-ink-3">{emptyLabel}</div>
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
    <section className="overflow-hidden rounded-lg border border-line bg-paper">
      <div className="flex items-start justify-between gap-3 border-b border-line bg-wash/40 px-5 py-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-tight text-ink">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-ink-3">{subtitle}</p>}
        </div>
        {action && <div className="shrink-0 text-sm">{action}</div>}
      </div>
      <div className="p-5">{children}</div>
    </section>
  );
}
