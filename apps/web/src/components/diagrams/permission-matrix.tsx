"use client";

import { useState } from "react";
import { PERMISSION_COLUMNS, PERMISSION_ROWS, type Cell } from "@/lib/permissions";

function Mark({ mark }: { mark: Cell }) {
  if (mark === "yes") return <span className="inline-block h-2.5 w-2.5 rounded-full bg-accent" aria-label="can" />;
  if (mark === "limits") {
    return (
      <span className="inline-flex items-center gap-1" aria-label="within limits">
        <span className="inline-block h-2.5 w-2.5 rounded-full bg-accent" />
        <span className="mono text-[9px] uppercase tracking-wide text-ink-3">limits</span>
      </span>
    );
  }
  return <span className="inline-block h-2.5 w-2.5 rounded-full border border-line-2" aria-label="cannot" />;
}

export function PermissionMatrix() {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className="overflow-hidden rounded-lg border border-line bg-paper">
      <div className="border-b border-line px-5 py-4">
        <div className="label">Permissions</div>
        <h2 className="mt-1 text-lg font-semibold tracking-tight text-ink">Who can do what</h2>
        <p className="mt-1 text-sm text-ink-3">A filled dot can. An empty ring cannot. Limits means the action exists, but only inside the vault rules.</p>
      </div>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead>
            <tr className="border-b border-line">
              <th className="px-4 py-3" />
              {PERMISSION_COLUMNS.map((col) => (
                <th key={col.id} className="w-[11%] px-1.5 py-3 text-center text-xs font-medium leading-snug text-ink-2">
                  <span className="inline-block max-w-[7.5rem]">{col.label}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {PERMISSION_ROWS.map((row) => (
              <tr key={row.id} className="border-b border-line last:border-0">
                <th className="px-4 py-3 text-left align-top">
                  <div className="whitespace-nowrap text-sm font-medium text-ink">{row.label}</div>
                  {row.note && <div className="mt-0.5 max-w-40 text-[11px] font-normal leading-snug text-ink-3">{row.note}</div>}
                </th>
                {PERMISSION_COLUMNS.map((col) => {
                  const cell = row.cells[col.id];
                  const key = `${row.id}:${col.id}`;
                  return (
                    <td key={col.id} className="px-2 py-3 text-center">
                      <button
                        type="button"
                        onClick={() => setOpen(open === key ? null : key)}
                        onMouseEnter={() => setOpen(key)}
                        onMouseLeave={() => setOpen((cur) => (cur === key ? null : cur))}
                        className="group relative inline-flex min-h-8 min-w-8 items-center justify-center"
                        aria-describedby={open === key ? key : undefined}
                      >
                        <Mark mark={cell.mark} />
                        {open === key && (
                          <span id={key} role="tooltip" className="absolute bottom-full z-10 mb-1 w-52 rounded border border-line bg-wash px-2 py-1 text-left text-[11px] leading-snug text-ink-2">
                            {cell.reason}
                          </span>
                        )}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="divide-y divide-line md:hidden">
        {PERMISSION_ROWS.map((row) => (
          <div key={row.id} className="px-4 py-3">
            <div className="text-sm font-medium text-ink">{row.label}</div>
            {row.note && <div className="mt-0.5 text-[11px] text-ink-3">{row.note}</div>}
            <ul className="mt-2 space-y-1.5">
              {PERMISSION_COLUMNS.map((col) => {
                const cell = row.cells[col.id];
                const key = `m:${row.id}:${col.id}`;
                return (
                  <li key={col.id}>
                    <button type="button" onClick={() => setOpen(open === key ? null : key)} className="flex w-full items-center gap-2 text-left text-xs text-ink-2">
                      <Mark mark={cell.mark} />
                      <span>{col.label}</span>
                    </button>
                    {open === key && <p className="mt-1 pl-5 text-[11px] text-ink-3">{cell.reason}</p>}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      <p className="border-t border-line px-5 py-3 text-xs text-ink-3">
        The model never holds a key. It proposes one action. Policy checks it, then a key signs.
      </p>
    </section>
  );
}
