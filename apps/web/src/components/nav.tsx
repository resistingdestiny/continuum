"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";

const navItems = [
  { href: "/", label: "Home" },
  { href: "/dashboard", label: "Dashboard" },
  { href: "/attestations", label: "Attestations" },
  { href: "/check", label: "Check" },
  { href: "/economics", label: "Economics" },
  { href: "/docs", label: "Docs" },
];

/** Continuum mark: a ring with one node carried across a break. */
export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect x="0.5" y="0.5" width="31" height="31" rx="7" fill="#0f1621" stroke="#283344" />
      <path d="M22.5 10.2a8 8 0 1 0 0 11.6" fill="none" stroke="#e9eef5" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="23.6" cy="16" r="2.6" fill="#5b9bff" />
    </svg>
  );
}

/** Look up an ENS name or an attestation id. Routing only, no data calls. */
function Lookup() {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  return (
    <form
      role="search"
      className="relative hidden md:block"
      onSubmit={(e) => {
        e.preventDefault();
        const v = q.trim();
        if (!v) return;
        if (v.startsWith("att_")) {
          setHint(null);
          router.push(`/attestations/${encodeURIComponent(v)}`);
        } else if (v.toLowerCase().endsWith(".eth")) {
          setHint(null);
          router.push(`/agents/${encodeURIComponent(v.toLowerCase())}`);
        } else {
          setHint("Try an ENS name or an attestation id");
        }
      }}
    >
      <svg
        className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3"
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden
      >
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </svg>
      <input
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setHint(null);
        }}
        placeholder="ENS name or attestation id"
        aria-label="Look up an ENS name or an attestation id"
        className="mono w-72 rounded-md border border-line bg-wash py-1.5 pl-8 pr-3 text-xs text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
      />
      {hint && (
        <div className="absolute left-0 top-full mt-1 rounded border border-line bg-paper px-2 py-1 text-xs text-ink-3">
          {hint}
        </div>
      )}
    </form>
  );
}

export function Nav() {
  const pathname = usePathname();
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-bg/85 backdrop-blur">
      <div className="mx-auto flex max-w-7xl items-center gap-4 px-4 sm:gap-6 sm:px-6">
        <Link href="/" className="flex shrink-0 items-center gap-2.5 py-3">
          <Mark />
          <span className="hidden text-[15px] font-semibold tracking-tight text-ink sm:inline">Continuum</span>
        </Link>
        <nav className="-mx-1 flex h-full min-w-0 items-stretch gap-1 overflow-x-auto text-sm [scrollbar-width:none]">
          {navItems.map((item) => {
            const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`relative shrink-0 px-2.5 py-4 transition-colors sm:px-3 ${
                  active ? "text-ink" : "text-ink-3 hover:text-ink"
                }`}
              >
                {item.label}
                {active && <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-accent" />}
              </Link>
            );
          })}
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-3">
          <Link
            href="/judges"
            aria-current={pathname.startsWith("/judges") ? "page" : undefined}
            className={`rounded-md border px-2.5 py-1.5 text-xs font-semibold ${
              pathname.startsWith("/judges")
                ? "border-accent bg-accent-soft text-accent"
                : "border-accent/50 text-accent hover:bg-accent-soft"
            }`}
          >
            For judges
          </Link>
          <Lookup />
          <span className="hidden items-center gap-2 rounded-md border border-line px-2 py-1 text-xs text-ink-2 sm:flex">
            <span className="live-dot" />
            Testnet live
          </span>
        </div>
      </div>
    </header>
  );
}
