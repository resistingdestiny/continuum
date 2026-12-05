"use client";

import { useEffect, useState } from "react";

/**
 * Starts a one-shot draw when the node is in view. If it is already in view
 * on mount, or the observer has not fired within a second, draw immediately.
 * Reduced motion stays drawn.
 */
export function useDraw(node: HTMLElement | null, replay: number): { drawn: boolean; reduce: boolean } {
  const [drawn, setDrawn] = useState(false);
  const [reduce, setReduce] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setReduce(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    if (reduce) {
      setDrawn(true);
      return;
    }
    setDrawn(false);
    if (!node) return;

    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      setDrawn(true);
    };
    const visible = () => {
      const r = node.getBoundingClientRect();
      return r.bottom > 0 && r.top < window.innerHeight && r.width > 0;
    };
    if (visible()) start();

    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) start();
      },
      { threshold: 0.15 },
    );
    io.observe(node);
    // Only a fallback for a section that is already on screen. An off-screen
    // section waits for the observer, so a travelling pulse does not start early.
    const timer = window.setTimeout(() => {
      if (visible()) start();
    }, 1000);
    return () => {
      io.disconnect();
      window.clearTimeout(timer);
    };
  }, [node, replay, reduce]);

  return { drawn, reduce };
}
