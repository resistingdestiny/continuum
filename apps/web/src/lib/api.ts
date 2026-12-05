/**
 * Client-side access to the Continuum API. Next rewrites /api/* to API_ORIGIN
 * (default http://127.0.0.1:8790) so the site stays single-origin.
 * Types come from @continuum/shared (type-only imports: the client bundle
 * never pulls server-only modules from shared).
 */
import type {
  AgentIdentity,
  AttestationVerification,
  Job,
  LedgerSummary,
  RecoveryAttestation,
  SecurityPosture,
  ServiceManifest,
  VaultState,
} from "@continuum/shared";

/** /api/security/:id returns the stored posture plus a live vault re-read. */
export type SecurityView = SecurityPosture & {
  vaultAssessed?: VaultState;
  vaultReadAt?: string;
  vaultStale?: boolean;
};

export type ApiResult<T> =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; data: T };

export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, { signal, cache: "no-store" });
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (body && typeof body.error === "string") detail = body.error;
    } catch {
      // keep status text
    }
    throw new Error(detail);
  }
  return (await res.json()) as T;
}

export const api = {
  health: () => apiGet<{ ok: boolean; service: string; time: string }>("/api/health"),
  services: () => apiGet<ServiceManifest>("/api/services"),
  agents: () => apiGet<AgentIdentity[]>("/api/agents"),
  security: (id: string) => apiGet<SecurityView>(`/api/security/${id}`),
  jobs: () => apiGet<Job[]>("/api/jobs"),
  job: (id: string) => apiGet<Job>(`/api/jobs/${id}`),
  attestations: () => apiGet<RecoveryAttestation[]>("/api/attestations"),
  attestation: (id: string) => apiGet<RecoveryAttestation>(`/api/attestations/${id}`),
  verify: (id: string) => apiGet<AttestationVerification>(`/api/attestations/${id}/verify`),
  ledger: () => apiGet<LedgerSummary>("/api/ledger"),
  /** One-shot job read for replay. Does not change job() or any polling helper. */
  jobOnce: (id: string, signal?: AbortSignal) => apiGet<Job>(`/api/jobs/${id}`, signal),
};

export class ApiError extends Error {
  status: number;
  retryAfterSeconds?: number;
  /** Present when the API reports how many public runs remain today. */
  remainingRuns?: number;
  /** Present when the API still produced a transaction for a refused call. */
  tx?: { id: string; url: string };
  /** True when the body was the API's own JSON error, not a proxy's error page. */
  fromApi?: boolean;
  constructor(
    message: string,
    status: number,
    extra?: { retryAfterSeconds?: number; remainingRuns?: number; tx?: { id: string; url: string }; fromApi?: boolean },
  ) {
    super(message);
    this.status = status;
    this.retryAfterSeconds = extra?.retryAfterSeconds;
    this.remainingRuns = extra?.remainingRuns;
    this.tx = extra?.tx;
    this.fromApi = extra?.fromApi;
  }
}

function numField(body: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const v = body[key];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return undefined;
}

/** Normalize a tx reference from an error body: { id, url } or { hash, hashscanUrl }. */
function txField(body: Record<string, unknown>): { id: string; url: string } | undefined {
  const tx = body.tx;
  if (!tx || typeof tx !== "object") return undefined;
  const t = tx as Record<string, unknown>;
  const id = typeof t.id === "string" ? t.id : typeof t.hash === "string" ? t.hash : "";
  const url = typeof t.url === "string" ? t.url : typeof t.hashscanUrl === "string" ? t.hashscanUrl : "";
  // Rendered as a link: only HashScan, never another scheme or host.
  return id && url.startsWith("https://hashscan.io/") ? { id, url } : undefined;
}

/**
 * True when the request never got the API's own answer: the connection dropped or a
 * proxy in front of the API gave up (Next's rewrite, the tunnel). The run may still be
 * going, so the caller should look for its job before calling it a failure.
 */
export function lostInTransit(e: unknown): boolean {
  if (e instanceof ApiError) return e.status === 502 || e.status === 504 || e.status === 524 || (e.status === 500 && !e.fromApi);
  return e instanceof TypeError;
}

/** The newest exercise job for this agent created at or after `since`, if the API lists one. */
export async function findExerciseJobSince(agentId: string | undefined, since: number): Promise<string | undefined> {
  const jobs = await api.jobs();
  const match = jobs
    .filter((j) => j.kind === "recovery_exercise" && (!agentId || j.agentId === agentId) && Date.parse(j.createdAt) >= since - 5_000)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
  return match?.jobId;
}

export async function runExercise(agentId?: string): Promise<{ jobId: string }> {
  const res = await fetch("/api/demo/run-exercise", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agentId }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(
      typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`,
      res.status,
      {
        retryAfterSeconds: numField(body, ["retryAfterSeconds", "retryAfter"]),
        remainingRuns: numField(body, ["remainingRuns", "remaining", "runsRemaining"]),
        fromApi: typeof body.error === "string",
      },
    );
  }
  return body as unknown as { jobId: string };
}

/** A judge's try: a replaced key attempts to pay 1 HBAR from Atlas's vault. */
export interface OldKeyTry {
  keyAddress: string;
  replacedAt?: string;
  attestationId?: string;
  revoked?: boolean;
  to: string;
  amountTinybars: string;
  tx: { hash: string; hashscanUrl: string; status: string };
  revertReason: string;
  vaultBalanceBefore: string;
  vaultBalanceAfter: string;
  remainingToday: number;
}

export async function tryOldKey(to: string): Promise<OldKeyTry> {
  const res = await fetch("/api/demo/try-old-key", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(
      typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`,
      res.status,
      {
        retryAfterSeconds: numField(body, ["retryAfterSeconds", "retryAfter"]),
        remainingRuns: numField(body, ["remainingToday", "remainingRuns", "remaining"]),
        tx: txField(body),
      },
    );
  }
  return body as unknown as OldKeyTry;
}
