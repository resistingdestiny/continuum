"use client";

import { useEffect, useRef, useState } from "react";
import type { ApiResult } from "@/lib/api";

/**
 * Poll `fetcher` every `intervalMs` (default 2.5 s). Exposes the shared
 * loading / error / ready shape used by every panel. The latest fetcher
 * closure is always used; restarts do not depend on render identity.
 */
export function usePoll<T>(fetcher: () => Promise<T>, intervalMs = 2500): ApiResult<T> & { refresh: () => void } {
  const [result, setResult] = useState<ApiResult<T>>({ state: "loading" });
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    let cancelled = false;

    async function tick() {
      try {
        const data = await fetcherRef.current();
        if (!cancelled) setResult({ state: "ready", data });
      } catch (e) {
        if (!cancelled) {
          setResult((prev) =>
            prev.state === "ready"
              ? prev // keep showing last good data on transient failure
              : { state: "error", message: e instanceof Error ? e.message : String(e) },
          );
        }
      }
    }

    void tick();
    const timer = setInterval(() => void tick(), intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [intervalMs]);

  const refresh = () => {
    fetcherRef
      .current()
      .then((data) => setResult({ state: "ready", data }))
      .catch((e) => setResult({ state: "error", message: e instanceof Error ? e.message : String(e) }));
  };

  return { ...result, refresh } as ApiResult<T> & { refresh: () => void };
}
