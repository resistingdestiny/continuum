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
} from "@continuum/shared";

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
  security: (id: string) => apiGet<SecurityPosture>(`/api/security/${id}`),
  jobs: () => apiGet<Job[]>("/api/jobs"),
  job: (id: string) => apiGet<Job>(`/api/jobs/${id}`),
  attestations: () => apiGet<RecoveryAttestation[]>("/api/attestations"),
  attestation: (id: string) => apiGet<RecoveryAttestation>(`/api/attestations/${id}`),
  verify: (id: string) => apiGet<AttestationVerification>(`/api/attestations/${id}/verify`),
  ledger: () => apiGet<LedgerSummary>("/api/ledger"),
};

export async function runExercise(agentId?: string): Promise<{ jobId: string }> {
  const res = await fetch("/api/demo/run-exercise", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agentId }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`);
  }
  return body as { jobId: string };
}
