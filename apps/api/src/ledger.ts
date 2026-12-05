/** Wires GET /api/ledger to @continuum/payments (Kimi 4). */
export async function ledgerSummary() {
  const p = (await import("@continuum/payments")) as Record<string, unknown>;
  const fn = p.ledgerSummary as (() => Promise<unknown>) | undefined;
  if (!fn) throw new Error("ledger not wired yet");
  return fn();
}
