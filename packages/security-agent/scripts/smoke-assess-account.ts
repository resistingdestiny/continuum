/**
 * Smoke: assess a real Hedera testnet account through the mirror node only.
 * Costs nothing (read-only).
 *
 *   pnpm exec tsx packages/security-agent/scripts/smoke-assess-account.ts [0.0.x]
 *
 * Defaults to ATLAS_EXECUTOR_ACCOUNT_ID from env.
 */
import { env } from "@continuum/shared";
import { assessAccount } from "../src/assess.ts";

const accountId = process.argv[2] ?? env.req("ATLAS_EXECUTOR_ACCOUNT_ID");
console.log(`Assessing ${accountId} via ${env.mirrorNodeUrl()} ...`);
const posture = await assessAccount({ hederaAccountId: accountId });
console.log(JSON.stringify(posture, null, 2));
