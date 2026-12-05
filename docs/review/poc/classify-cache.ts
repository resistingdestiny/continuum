/**
 * PoC for the classification cache re-validation (review, round 4).
 *
 * packages/payments/src/classify.ts checks builder sets BEFORE the cache, and
 * markBuilderAccount overwrites the marked id's cache entry. So a late mark on
 * the payer itself, or on its stored funder, must flip a cached external verdict.
 * A mark on some other ancestor is not visible from the cache (the stored funder
 * is the only ancestor recorded) and is not claimed to be.
 *
 * Offline. Throwaway store. No network, no keys.
 *
 * Run: pnpm exec tsx docs/review/poc/classify-cache.ts
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CONTINUUM_DB = join(mkdtempSync(join(tmpdir(), "classify-poc-")), "test.db");

const store = await import("../../../packages/shared/src/store.ts");
const { classifyCounterparty, markBuilderAccount } = await import("../../../packages/payments/src/classify.ts");

const FUNDER = "0.0.88000002";

function seedExternal(payer: string): void {
  store.put("kv", `counterparty-class:${payer}`, {
    external: true,
    kind: "external",
    reason: `external: first funded by ${FUNDER}, no builder link`,
    accountId: payer,
    funder: FUNDER,
    at: new Date().toISOString(),
  });
}

// 1. A late mark on the payer itself must flip the cached external verdict.
const payer = "0.0.88000001";
seedExternal(payer);
markBuilderAccount(payer, "payer turned out to be ours");
const direct = await classifyCounterparty(payer);
const directOk = direct.external === false && direct.kind === "builder";
console.log(`${directOk ? "PASS" : "FAIL"}  mark on the payer itself flips the cached verdict  (${direct.kind}: ${direct.reason})`);

// 2. A late mark on the stored funder must not return the cached external verdict.
//    Separate payer so the mark from case 1 cannot satisfy this check. The fresh
//    provenance pass then fails closed: the funder id is not a live account.
const other = "0.0.88000011";
seedExternal(other);
markBuilderAccount(FUNDER, "funder turned out to be ours");
const viaFunder = await classifyCounterparty(other);
const funderOk = viaFunder.external === false;
console.log(`${funderOk ? "PASS" : "FAIL"}  mark on the stored funder does not leave the payer external  (${viaFunder.kind}: ${viaFunder.reason})`);

if (!directOk || !funderOk) {
  console.log("\ncache re-validation failed: a builder-controlled payer can still count as external.");
  process.exit(1);
}
console.log("\ncache re-validation held");
