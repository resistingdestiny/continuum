import type { Metadata } from "next";
import "./globals.css";
import { Nav } from "@/components/nav";

export const metadata: Metadata = {
  title: "Continuum",
  description: "The security layer for the autonomous agent economy",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen">
        <Nav />
        <main className="mx-auto max-w-7xl px-6 py-8">{children}</main>
        <footer className="border-t border-line">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-6 py-5 text-xs text-ink-3">
            <span>Continuum. Testnets only: Hedera testnet and Ethereum Sepolia.</span>
            <span className="mono">continuum-security.eth</span>
          </div>
        </footer>
      </body>
    </html>
  );
}
