/**
 * End-to-end check against a running Continuum API (real testnets).
 *   pnpm exec tsx scripts/e2e.ts [apiBase]
 * 1. manifest + health  2. trigger the live demo exercise (Atlas discovers via ENS, pays via x402)
 * 3. follow the job timeline  4. fetch + verify the attestation (paid verify via the demo customer if configured)
 * Prints every transaction link. Exits non-zero on any failed step.
 */
import { env } from "@continuum/shared";

const base = (process.argv[2] ?? env.publicApiBase()).replace(/\/$/, "");
const admin = env.opt("ADMIN_TOKEN");

async function j<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const r = await fetch(base + path, init);
  const text = await r.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {}
  return { status: r.status, body: body as T };
}

function fail(msg: string): never {
  console.error(`\nFAIL: ${msg}`);
  process.exit(1);
}

const t0 = Date.now();
const health = await j<{ ok: boolean }>("/api/health");
if (health.status !== 200) fail(`health ${health.status}`);
const manifest = await j<{ ensName: string; payTo: string; services: { id: string; price: { display: string } }[] }>("/api/services");
console.log(`manifest: ${manifest.body.ensName} payTo ${manifest.body.payTo}`);
for (const s of manifest.body.services) console.log(`  ${s.id}: ${s.price.display}`);

const unpaid = await fetch(base + "/api/assessments", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agentId: "atlas" }) });
console.log(`unpaid POST /api/assessments -> ${unpaid.status} (expect 402)`);
if (unpaid.status !== 402) fail("payment gate did not answer 402");

const start = await j<{ jobId?: string; error?: string }>("/api/demo/run-exercise", {
  method: "POST",
  headers: admin ? { authorization: `Bearer ${admin}` } : {},
});
if (start.status !== 202 || !start.body.jobId) fail(`demo start ${start.status}: ${JSON.stringify(start.body)}`);
const jobId = start.body.jobId!;
console.log(`job ${jobId}`);

type Ev = { step: string; title: string; status: string; txRef?: { url: string; status: string } };
type JobT = { status: string; timeline: Ev[]; error?: string; result?: { attestationId?: string } };
let seen = 0;
let job: JobT | undefined;
for (let i = 0; i < 240; i++) {
  job = (await j<JobT>(`/api/jobs/${jobId}`)).body;
  for (const e of job.timeline.slice(seen)) {
    console.log(`  [${e.status}] ${e.step}: ${e.title}${e.txRef ? `  ${e.txRef.status} ${e.txRef.url}` : ""}`);
  }
  seen = job.timeline.length;
  if (job.status === "succeeded" || job.status === "failed") break;
  await new Promise((r) => setTimeout(r, 2500));
}
if (!job || job.status !== "succeeded") fail(`job ended ${job?.status}: ${job?.error}`);

const attId = job.result?.attestationId;
if (!attId) fail("no attestation id on the job result");
const att = await j<Record<string, unknown>>(`/api/attestations/${attId}`);
console.log(`attestation ${attId}: result ${att.body.testResult}, hcs ${JSON.stringify(att.body.hcsReference)}`);
for (const c of (att.body.checks ?? []) as { name: string; passed: boolean; detail?: string }[]) {
  console.log(`  ${c.passed ? "ok  " : "FAIL"} ${c.name}${c.passed ? "" : ` - ${c.detail ?? ""}`}`);
}
if (att.body.testResult !== "passed") fail(`attestation result is ${att.body.testResult}, not passed`);
const ledger = await j<{ revenue: unknown; expenses: unknown }>("/api/ledger");
console.log(`ledger: revenue ${JSON.stringify(ledger.body.revenue)} expenses ${JSON.stringify(ledger.body.expenses)}`);
console.log(`\nPASS in ${Math.round((Date.now() - t0) / 1000)}s`);
