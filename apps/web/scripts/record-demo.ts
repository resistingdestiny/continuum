/**
 * Record a demo walkthrough of the Continuum web UI.
 *
 *   pnpm --filter @continuum/web record:demo
 *
 * Env:
 *   BASE_URL   default http://127.0.0.1:3790
 *   RUN=1      actually click "Run live recovery exercise" (spends testnet HBAR
 *              through the API). NEVER run with RUN=1 against the public site.
 *
 * Saves a video to apps/web/recordings/ (git-ignored) and full-page PNG
 * screenshots of every page to docs/img/ for the README.
 */
import { chromium, type Page } from "playwright";
import { mkdirSync, readdirSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE_URL = process.env.BASE_URL ?? "http://127.0.0.1:3790";
const RUN = process.env.RUN === "1";
const WEB_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RECORDINGS = resolve(WEB_DIR, "recordings");
const SCREENSHOTS = resolve(WEB_DIR, "../../docs/img");
mkdirSync(RECORDINGS, { recursive: true });
mkdirSync(SCREENSHOTS, { recursive: true });

const SIX_MIN = 6 * 60_000;

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Smooth, slow scrolling for the video. */
async function slowScroll(page: Page, pixels = 2400, stepMs = 350) {
  const steps = Math.ceil(pixels / 300);
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, 300);
    await sleep(stepMs);
  }
  await page.mouse.wheel(0, -pixels);
  await sleep(stepMs);
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`), fullPage: true });
  console.log(`screenshot docs/img/${name}.png`);
}

interface Job {
  jobId: string;
  kind: string;
  status: string;
  result?: { attestationId?: string };
}

async function latestJob(): Promise<Job | undefined> {
  const jobs = (await (await fetch(`${BASE_URL}/api/jobs`)).json()) as Job[];
  return jobs.find((j) => j.kind === "recovery_exercise") ?? jobs[0];
}

async function main() {
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    recordVideo: { dir: RECORDINGS, size: { width: 1920, height: 1080 } },
  });
  const page = await context.newPage();

  console.log(`recording ${BASE_URL} (RUN=${RUN ? 1 : 0})`);

  // 1. Landing
  await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: /security layer for the autonomous agent economy/i }).waitFor({ timeout: 30_000 });
  await sleep(1500);
  await slowScroll(page);
  await shot(page, "landing");

  // 2. Dashboard
  await page.goto(`${BASE_URL}/dashboard`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "Dashboard" }).waitFor({ timeout: 30_000 });
  await sleep(2500); // let the panels fill in from the API
  await slowScroll(page, 1600);
  await shot(page, "dashboard");

  // 3. Optionally trigger the live exercise and follow the timeline
  if (RUN) {
    await page.getByRole("button", { name: /run live recovery exercise/i }).click();
    console.log("exercise started; following the timeline (up to 6 min)");
    const started = Date.now();
    let job: Job | undefined;
    while (Date.now() - started < SIX_MIN) {
      job = await latestJob();
      if (job && (job.status === "succeeded" || job.status === "failed")) break;
      await slowScroll(page, 900, 300); // keep the video alive while waiting
    }
    if (!job) throw new Error("no job found while waiting for the exercise");
    console.log(`job ${job.jobId} finished with status ${job.status}`);
    await shot(page, "dashboard-timeline");
  }

  // 4. Attestation: use the job result when present, else the latest attestation
  const job = await latestJob();
  let attId = job?.result?.attestationId;
  if (!attId) {
    const atts = (await (await fetch(`${BASE_URL}/api/attestations`)).json()) as { attestationId: string }[];
    attId = atts[0]?.attestationId;
  }
  if (attId) {
    await page.goto(`${BASE_URL}/attestations/${attId}`, { waitUntil: "networkidle" });
    await sleep(2500);
    await slowScroll(page, 2000);
    await shot(page, "attestation");
    const verify = page.getByRole("button", { name: /^verify$/i });
    if (await verify.isVisible()) {
      await verify.click();
      await sleep(6000); // let the verify result render
      await slowScroll(page, 1200);
      await shot(page, "attestation-verify");
    }
  } else {
    console.log("no attestation to show yet; skipping detail page");
  }

  // 5. Economics
  await page.goto(`${BASE_URL}/economics`, { waitUntil: "networkidle" });
  await sleep(2000);
  await slowScroll(page, 1200);
  await shot(page, "economics");

  // 6. Docs
  await page.goto(`${BASE_URL}/docs`, { waitUntil: "networkidle" });
  await sleep(2000);
  await slowScroll(page, 2000);
  await shot(page, "docs");

  await context.close();
  await browser.close();

  const videos = readdirSync(RECORDINGS).filter((f) => f.endsWith(".webm"));
  console.log(`video saved under apps/web/recordings/: ${videos.join(", ") || "(none)"}`);
  console.log(`screenshots saved under docs/img/`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
