/**
 * Boundary checks for counterparty classification (the external-revenue rule).
 * Uses a throwaway store and the real Hedera testnet mirror node.
 *
 * Run: pnpm exec tsx packages/payments/scripts/check-counterparty.ts
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CONTINUUM_DB = join(mkdtempSync(join(tmpdir(), "classify-")), "test.db");

const { env } = await import("../../shared/src/index.ts");
const { classifyCounterparty, markBuilderAccount } = await import("../src/classify.ts");

let failures = 0;
function check(name: string, ok: boolean, detail: string): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  (${detail})`);
  if (!ok) failures++;
}

// 1. An account from the env set (the demo customer) is builder-controlled.
{
  const demo = env.req("DEMO_CUSTOMER_ACCOUNT_ID");
  const c = await classifyCounterparty(demo);
  check("env account is builder", c.external === false, c.reason);
}

// 2. An account marked at runtime is builder-controlled.
{
  const marked = "0.0.99999999";
  markBuilderAccount(marked, "boundary check");
  const c = await classifyCounterparty(marked);
  check("marked account is builder", c.external === false, c.reason);
}

// 3. Provenance via the real mirror node: 0.0.11743530 is a hollow account
//    auto-created and funded by a builder account, with no history under its
//    own account.id filter. It must classify as builder-controlled.
{
  const c = await classifyCounterparty("0.0.11743530");
  check("hollow executor funded by builder is builder", c.external === false, c.reason);
}

// 4. Mirror node unreachable: an otherwise unknown account is NOT external.
{
  const real = process.env.HEDERA_MIRROR_URL;
  process.env.HEDERA_MIRROR_URL = "http://127.0.0.1:9";
  const c = await classifyCounterparty("0.0.42424242");
  if (real === undefined) delete process.env.HEDERA_MIRROR_URL;
  else process.env.HEDERA_MIRROR_URL = real;
  check("unreachable mirror fails closed", c.external === false && c.kind === "unverified", `${c.kind}: ${c.reason}`);
}

// 5. An unresolvable identifier is NOT external.
{
  const c = await classifyCounterparty("not-an-account");
  check("garbage id fails closed", c.external === false && c.kind === "unverified", `${c.kind}: ${c.reason}`);
}

// 6. A genuine third party (an x402 bazaar seller, funded by an account that
//    traces back to a genesis system account) IS affirmatively external.
{
  const c = await classifyCounterparty("0.0.11716440");
  check("third-party seller is external", c.external === true && c.kind === "external", `${c.kind}: ${c.reason}`);
}

console.log(failures === 0 ? "\nall boundary checks passed" : `\n${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
