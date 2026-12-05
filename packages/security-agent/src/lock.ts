/**
 * Per-agent exercise lock. Prevents two concurrent recovery exercises for the
 * same agent from racing rotations. Built on the store: insertOnce for the
 * first acquire, then a compare-and-swap overwrite only when the token we
 * observed is still the one stored. A lock older than 10 minutes is stale and
 * may be reclaimed. Released in the exercise finally block.
 */
import { nowIso, store } from "@continuum/shared";

const STALE_MS = 10 * 60 * 1000;

interface LockDoc {
  token: string;
  acquiredAt: string;
  releasedAt?: string;
}

const key = (agentId: string) => `exercise-lock:${agentId}`;

function fresh(agentId: string): LockDoc {
  return { token: `${agentId}:${Date.now()}:${Math.random().toString(36).slice(2)}`, acquiredAt: nowIso() };
}

function isFree(cur: LockDoc | undefined): boolean {
  if (!cur || cur.releasedAt) return true;
  const acquired = Date.parse(cur.acquiredAt);
  return !Number.isFinite(acquired) || Date.now() - acquired > STALE_MS;
}

export function acquireExerciseLock(agentId: string): void {
  const k = key(agentId);
  const first = fresh(agentId);
  if (store.insertOnce("kv", k, first)) return;

  // Reclaim a released or stale lock. Re-read immediately before the write so
  // a concurrent acquirer that already won is not overwritten.
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = store.get<LockDoc>("kv", k);
    if (!isFree(cur)) {
      throw new Error(`A recovery exercise for ${agentId} is already running (lock acquired ${cur?.acquiredAt})`);
    }
    const next = fresh(agentId);
    const still = store.get<LockDoc>("kv", k);
    if (still?.token !== cur?.token || still?.acquiredAt !== cur?.acquiredAt || Boolean(still?.releasedAt) !== Boolean(cur?.releasedAt)) {
      continue;
    }
    if (!isFree(still)) {
      throw new Error(`A recovery exercise for ${agentId} is already running (lock acquired ${still?.acquiredAt})`);
    }
    store.put("kv", k, next);
    const written = store.get<LockDoc>("kv", k);
    if (written?.token === next.token) return;
  }
  throw new Error(`A recovery exercise for ${agentId} is already running`);
}

export function releaseExerciseLock(agentId: string): void {
  const cur = store.get<LockDoc>("kv", key(agentId));
  if (cur && !cur.releasedAt) store.put("kv", key(agentId), { ...cur, releasedAt: nowIso() });
}

/** Release exercise locks for these agents. Used when the API restarts or a job passes its deadline. */
export function releaseExerciseLocksFor(agentIds: Iterable<string>): number {
  let n = 0;
  for (const agentId of agentIds) {
    const cur = store.get<LockDoc>("kv", key(agentId));
    if (!cur || cur.releasedAt) continue;
    store.put("kv", key(agentId), { ...cur, releasedAt: nowIso() });
    n++;
  }
  return n;
}
