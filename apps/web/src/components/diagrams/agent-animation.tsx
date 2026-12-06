"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

const SRC = "/agent-animation.html?embed";

/**
 * The animated walk-through of one recovery, served as a static page and framed here.
 * The frame reports its height, and is paused while it is off screen.
 */
export function AgentAnimation() {
  const frame = useRef<HTMLIFrameElement | null>(null);
  const [height, setHeight] = useState<number | null>(null);

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin || ev.source !== frame.current?.contentWindow) return;
      const d = ev.data as { type?: string; height?: number } | null;
      if (d?.type === "continuum-animation-height" && typeof d.height === "number" && d.height > 0) {
        setHeight(Math.min(2000, Math.ceil(d.height)));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    const el = frame.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    let visible = true;
    const tell = () =>
      el.contentWindow?.postMessage({ type: "continuum-animation-visible", visible }, window.location.origin);
    const io = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
        tell();
      },
      { threshold: 0.15 },
    );
    io.observe(el);
    el.addEventListener("load", tell);
    return () => {
      io.disconnect();
      el.removeEventListener("load", tell);
    };
  }, []);

  return (
    <section className="overflow-hidden rounded-lg border border-line bg-paper">
      <div className="flex flex-wrap items-end justify-between gap-2 border-b border-line px-5 py-4">
        <div>
          <div className="label">How it works</div>
          <h2 className="mt-1 text-lg font-semibold tracking-tight text-ink">One key recovery, start to finish</h2>
        </div>
        <Link href="/dashboard" className="text-sm text-accent hover:underline">
          Run the real one on the dashboard
        </Link>
      </div>
      <div className="p-3 sm:p-4">
        <iframe
          ref={frame}
          src={SRC}
          title="Animation: an agent's leaked key is replaced and the recovery is proven on chain"
          loading="lazy"
          allow="fullscreen"
          allowFullScreen
          className={`block w-full border-0 ${height ? "" : "aspect-[16/9]"}`}
          style={height ? { height } : undefined}
        />
      </div>
    </section>
  );
}
