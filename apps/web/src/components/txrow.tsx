"use client";

import { StatusBadge, TxLink } from "@/components/primitives";
import type { TxRef } from "@continuum/shared";

/** One labelled transaction reference row with its status. */
export function TxRow({ label, tx }: { label: string; tx?: TxRef }) {
  if (!tx) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-sm">
      <span className="text-ink-3">{label}</span>
      <span className="flex items-center gap-2">
        <StatusBadge value={tx.status} />
        <TxLink tx={tx} />
      </span>
    </div>
  );
}
