/**
 * Read-only: classify HBAR that left the business account, from the public
 * mirror node. No key is read or printed.
 *
 * Run: pnpm exec tsx packages/payments/scripts/chain-expenses.ts
 */
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// A throwaway store, so this script never writes the box's ledger.
process.env.CONTINUUM_DB = join(mkdtempSync(join(tmpdir(), "chain-expenses-")), "empty.db");

const { env } = await import("@continuum/shared");
const { readChainExpenses, inputSellersFrom, combineAccountExpenses, recordedKeys } = await import("../src/expenses.ts");
const { formatBaseUnits } = await import("../src/format.ts");
const { mirrorTxId } = await import("../src/mirror.ts");

const accountId = env.req("CONTINUUM_ACCOUNT_ID");
const sellers = inputSellersFrom([]);
const business = await readChainExpenses(accountId, { sellers });
const guardianId = env.opt("CONTINUUM_GUARDIAN_ACCOUNT_ID");
const guardian = guardianId && guardianId !== accountId ? await readChainExpenses(guardianId, { sellers }) : undefined;
const chain = combineAccountExpenses(business, guardian);

function hbar(tinybars: string): string {
  return `${formatBaseUnits(tinybars, 8)} HBAR (${tinybars} tinybars)`;
}

const bySeller = new Map<string, { count: number; total: bigint }>();
for (const item of chain.paidInputs) {
  const seller = item.counterparty ?? "unknown";
  const cur = bySeller.get(seller) ?? { count: 0, total: 0n };
  cur.count += 1;
  cur.total += BigInt(item.amount);
  bySeller.set(seller, cur);
}

console.log(`business account ${accountId}`);
if (guardian && guardianId) console.log(`guardian account ${guardianId}`);
console.log(`mirror ${env.mirrorNodeUrl()}`);
console.log(`window: ${chain.window}${chain.truncated ? " (truncated; expenses may be incomplete)" : ""}`);
console.log(`pages per cache miss: business ${business.pages}${guardian ? `, guardian ${guardian.pages}` : ""}`);
const failedFees = chain.networkFees.filter((i) => i.result && i.result !== "SUCCESS");
console.log(`failed-transaction fees: ${failedFees.length}  total ${hbar(failedFees.reduce((a, i) => a + BigInt(i.amount), 0n).toString())}`);
console.log("");
console.log(`paid inputs: ${chain.paidInputs.length}  total ${hbar(chain.paidInputsTotal)}`);
if (bySeller.size === 0) console.log("  (none; no seller list on this box, and no recorded paid-input entries)");
for (const [seller, agg] of bySeller) {
  console.log(`  seller ${seller}: ${agg.count}  ${hbar(agg.total.toString())}`);
}
const feeOf = (id: string) =>
  chain.networkFees.filter((i) => i.account === id).reduce((a, i) => a + BigInt(i.amount), 0n);
const businessFees = feeOf(accountId).toString();
const guardianFees = guardianId ? feeOf(guardianId).toString() : "0";
console.log(`network fees: ${chain.networkFees.length}  total ${hbar(chain.networkFeesTotal)}`);
console.log(`  business fees ${hbar(businessFees)}`);
if (guardianId) console.log(`  guardian fees ${hbar(guardianFees)}`);
console.log("ledger and reconcile use this same split:");
console.log(`  continuum ${businessFees}`);
console.log(`  guardian ${guardianFees}`);
console.log(`other outflows: ${chain.otherOutflows.length}  total ${hbar(chain.otherOutflowsTotal)}`);

// The ledger on this box is not the live one. Count how many of these debits
// a local data/continuum.db would already have recorded, if that file exists.
const localDb = join(env.repoRoot, "data", "continuum.db");
const debits = [...chain.paidInputs, ...chain.networkFees, ...chain.otherOutflows];
const debitTxs = new Set(debits.map((d) => mirrorTxId(d.transactionId)));
if (!existsSync(localDb)) {
  console.log("");
  console.log(`local ledger: no data/continuum.db on this box, so all ${debitTxs.size} chain debit transactions are unrecorded here`);
  console.log("the live deployment keeps its own store; this box's data/ directory is not that ledger");
} else {
  try {
    const db = new DatabaseSync(localDb, { readOnly: true });
    const rows = db.prepare(`SELECT json FROM docs WHERE kind = 'payment'`).all() as { json: string }[];
    const ids: string[] = [];
    for (const row of rows) {
      const doc = JSON.parse(row.json) as { transactionId?: string; paymentId?: string };
      if (doc.transactionId) ids.push(doc.transactionId);
      if (doc.paymentId) ids.push(doc.paymentId);
    }
    const known = recordedKeys(ids);
    const recorded = [...debitTxs].filter((id) => known.has(id)).length;
    console.log(`unrecorded after id match: ${debitTxs.size - recorded}`);
    console.log("");
    console.log(`local ledger ${localDb}: ${rows.length} payment rows, ${recorded} of ${debitTxs.size} chain debit transactions already recorded`);
    console.log("that file is this box's store, not the live deployment's ledger");
  } catch (e) {
    console.error(`local ledger read failed: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  }
}
