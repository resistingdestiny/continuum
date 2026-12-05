/**
 * Reconcile the payment ledger against the Hedera mirror node: every settled
 * record's transaction is re-read (success, exact amount, payer, payee) and
 * Continuum's own network fees are totalled (business + guardian accounts).
 *
 * Run: CONTINUUM_DB=apps/api/data/continuum.db pnpm exec tsx scripts/reconcile-ledger.ts
 */
import { reconcile } from "../packages/payments/src/index.ts";

const report = await reconcile();
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
