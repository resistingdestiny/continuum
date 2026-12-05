"use client";

import { api } from "@/lib/api";
import { usePoll } from "@/lib/usePoll";
import { StatusBadge } from "@/components/primitives";
import { Panel, StateBox } from "@/components/panel";
import { formatBaseUnits, formatTime, truncMiddle } from "@/lib/format";

function MoneyCard({ label, amount, accent }: { label: string; amount: string; accent?: boolean }) {
  return (
    <div className={`rounded-lg border border-line p-5 ${accent ? "bg-accent-soft" : "bg-paper"}`}>
      <div className="label">{label}</div>
      <div className="mt-2 text-2xl font-semibold tracking-tight tabular-nums text-ink">{amount}</div>
    </div>
  );
}

export default function EconomicsPage() {
  const ledger = usePoll(api.ledger, 5000);

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-semibold tracking-tight text-ink">Economics</h1>
      <p className="text-sm text-ink-3">
        Every entry below comes from the Continuum ledger via the API. External revenue is
        clearly separated from demo revenue. Each entry links to HashScan.
      </p>

      <StateBox result={ledger}>
        {ledger.state === "ready" && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
              <div className="rounded-lg border border-accent/40 bg-accent-soft p-5">
                <div className="label text-accent">Recorded external revenue</div>
                <div className="mt-2 text-2xl font-semibold tracking-tight tabular-nums text-ink">
                  {formatBaseUnits(ledger.data.revenue.external, ledger.data.assetDecimals, ledger.data.asset)}
                </div>
                <p className="mt-2 text-xs text-ink-3">
                  Payments from agents outside our team. Our own test accounts are counted as demo.
                </p>
              </div>
              <MoneyCard
                label="Recorded demo revenue"
                amount={formatBaseUnits(ledger.data.revenue.demo, ledger.data.assetDecimals, ledger.data.asset)}
              />
              <MoneyCard
                label="Paid inputs"
                amount={formatBaseUnits(ledger.data.expenses.paidInputs, ledger.data.assetDecimals, ledger.data.asset)}
              />
              <MoneyCard
                label="Network fees"
                amount={formatBaseUnits(ledger.data.expenses.networkFees, ledger.data.assetDecimals, ledger.data.asset, 2)}
              />
            </div>
            <p className="text-xs text-ink-3">As of {formatTime(ledger.data.asOf)}. Headline revenue is what this ledger recorded.</p>
            {ledger.data.revenue.chain && (
              <p className="text-sm text-ink-2">
                The chain shows{" "}
                {formatBaseUnits(
                  (
                    ledger.data.revenue.chain.total ??
                    (
                      BigInt(ledger.data.revenue.chain.external) +
                      BigInt(ledger.data.revenue.chain.demo) +
                      BigInt(ledger.data.revenue.chain.unrecordedAmount)
                    ).toString()
                  ),
                  ledger.data.assetDecimals,
                  ledger.data.asset,
                )}{" "}
                received in total ({formatBaseUnits(ledger.data.revenue.chain.unrecordedAmount, ledger.data.assetDecimals, ledger.data.asset)} from payments that never reached the ledger).
                {ledger.data.revenue.chain.accountUrl && (
                  <>
                    {" "}
                    <a href={ledger.data.revenue.chain.accountUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                      Business account on HashScan
                    </a>
                  </>
                )}
                {ledger.data.revenue.chain.truncated ? " The chain read stopped early, so this total may be short." : ""}
              </p>
            )}
            {ledger.data.expenses.source === "chain" ? (
              <p className="text-sm text-ink-2">
                Costs are read from the chain: every HBAR that left Continuum&apos;s business account and its guardian
                key since they were created
                {ledger.data.expenses.paidInputCount !== undefined
                  ? `, including ${ledger.data.expenses.paidInputCount} paid inputs`
                  : ""}
                {ledger.data.expenses.otherOutflows && ledger.data.expenses.otherOutflows !== "0"
                  ? ` and ${formatBaseUnits(ledger.data.expenses.otherOutflows, ledger.data.assetDecimals, ledger.data.asset)} of other outflows`
                  : ""}
                . Many of those input purchases were made by our own test runs, not by customers&apos; requests; they
                still count as costs. The table below lists the payments Continuum recorded itself.
              </p>
            ) : ledger.data.expenses.source === "recorded" ? (
              <p className="text-sm text-ink-2">
                The mirror node could not be read, so costs shown are Continuum&apos;s recorded entries only.
              </p>
            ) : null}
            {ledger.data.note && <p className="text-xs text-ink-3">Note: {ledger.data.note}</p>}

            <Panel title="Ledger entries" subtitle="external counterparties are marked; everything links to HashScan">
              {ledger.data.entries.length === 0 ? (
                <p className="text-sm text-ink-3">No entries yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-line text-xs uppercase tracking-wide text-ink-3">
                        <th className="label py-2 pr-3 font-semibold">Time</th>
                        <th className="label py-2 pr-3 font-semibold">Direction</th>
                        <th className="label py-2 pr-3 font-semibold">Service</th>
                        <th className="label py-2 pr-3 font-semibold">Amount</th>
                        <th className="label py-2 pr-3 font-semibold">Counterparty</th>
                        <th className="label py-2 pr-3 font-semibold">Status</th>
                        <th className="label py-2 font-semibold">Tx</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {ledger.data.entries.map((e) => (
                        <tr key={e.paymentId}>
                          <td className="py-2 pr-3 whitespace-nowrap text-ink-3">{formatTime(e.timestamp)}</td>
                          <td className="py-2 pr-3"><StatusBadge value={e.direction} /></td>
                          <td className="py-2 pr-3 text-ink-2">{e.serviceType.replace(/_/g, " ")}</td>
                          <td className="whitespace-nowrap py-2 pr-3 tabular-nums text-ink">
                            {formatBaseUnits(e.amount, e.assetDecimals, e.asset)}
                          </td>
                          <td className="py-2 pr-3">
                            {e.direction === "revenue" ? (
                              <div>
                                <div className="text-ink-2">{e.counterpartyLabel ?? "unclassified"}</div>
                                <div className="mono text-[10px] text-ink-3" title={e.customerAccount}>
                                  {truncMiddle(e.customerAccount, 8, 6)}
                                </div>
                              </div>
                            ) : (
                              <span className="mono text-xs text-ink-3" title={e.customerAccount}>
                                {e.counterpartyLabel ?? truncMiddle(e.customerAccount, 8, 6)}
                              </span>
                            )}
                            {e.externalCounterparty && (
                              <span className="ml-1 rounded bg-green-soft px-1.5 py-0.5 text-[10px] font-medium uppercase text-green">
                                external
                              </span>
                            )}
                          </td>
                          <td className="py-2 pr-3"><StatusBadge value={e.settlementStatus} /></td>
                          <td className="py-2">
                            {e.txUrl ? (
                              <a href={e.txUrl} target="_blank" rel="noopener noreferrer" className="mono text-xs text-accent hover:underline">
                                {truncMiddle(e.transactionId, 8, 6)} ↗
                              </a>
                            ) : (
                              <span className="mono text-xs text-ink-3">{truncMiddle(e.transactionId, 8, 6)}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          </div>
        )}
      </StateBox>
    </div>
  );
}
