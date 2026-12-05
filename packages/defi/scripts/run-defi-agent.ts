/**
 * One full DeFi cycle on Hedera testnet: read market + treasury live, let the LLM
 * decide, validate with the deterministic guard, execute through the vault, and
 * print HashScan evidence. Swaps are capped at 2 HBAR by the guard.
 *
 * Usage:
 *   pnpm --filter @continuum/defi exec tsx scripts/run-defi-agent.ts [--dry-run]
 *     [--vault 0x...] [--incident] [--posture-status <s>] [--posture-summary <s>]
 */
import { runDefiCycle, tinybarsToHbar, type PostureContext } from "../src/index.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const has = (name: string) => process.argv.includes(`--${name}`);

const posture: PostureContext = has("incident")
  ? {
      status: "recovering",
      summary:
        "A credential compromise of the executor key was detected and Continuum rotated credentials. De-risk the treasury until the posture is back to protected.",
      recentCredentialIncident: true,
    }
  : {
      status: arg("posture-status") ?? "protected",
      summary: arg("posture-summary") ?? "No active incident; normal treasury management.",
    };

const result = await runDefiCycle({
  vault: arg("vault") as `0x${string}` | undefined,
  posture,
  dryRun: has("dry-run"),
});

console.log("== Continuum DeFi cycle ==");
console.log(`vault:        ${result.vault.address}`);
console.log(`balance:      ${tinybarsToHbar(result.vault.balance)} HBAR (frozen: ${result.vault.frozen})`);
console.log(`limits:       perTx ${tinybarsToHbar(result.vault.perTxLimit)} HBAR, daily ${tinybarsToHbar(result.vault.dailyLimit)} HBAR, spent today ${tinybarsToHbar(result.vault.spentToday)} HBAR`);
console.log(`HBAR/USD:     ${(Number(result.hbarUsd.priceE8) / 1e8).toFixed(5)} (age ${result.hbarUsd.ageSeconds}s${result.hbarUsd.stale ? ", STALE" : ""})`);
console.log(`posture:      ${posture.status} - ${posture.summary}`);
console.log("");
console.log(`decision:     ${result.decision.proposal.action} (model: ${result.decision.model}, confidence: ${result.decision.proposal.confidence})`);
console.log(`rationale:    ${result.decision.proposal.rationale}`);
console.log("");
for (const c of result.guard.checks) {
  console.log(`  [${c.passed ? "pass" : "FAIL"}] ${c.name} ${c.detail}`);
}
if (!result.guard.ok) {
  console.log(`\nguard rejected: ${result.guard.rejectedReason}`);
} else if (result.guard.execution) {
  const e = result.guard.execution;
  console.log(`\nexecution:    ${e.kind} amountIn=${e.amountIn} minOut=${e.minOut} path=${e.path.join(" -> ")}`);
}
if (result.tx) {
  console.log(`\ntx status:    ${result.tx.status}`);
  console.log(`hashscan:     ${result.tx.url}`);
  if (result.amountOut !== undefined) console.log(`amount out:   ${result.amountOut}`);
} else if (!result.guard.execution) {
  console.log("\nno execution (hold or guard rejection); decision recorded only.");
}
console.log(`decision id:  ${result.decisionId} (stored, kind=decision, defi=true)`);
if (result.hcs) {
  console.log(`hcs audit:    seq ${result.hcs.sequenceNumber} at ${result.hcs.consensusTimestamp}`);
  console.log(`hcs tx:       ${result.hcs.txRef.url}`);
} else if (result.hcsError) {
  console.log(`hcs audit:    FAILED (${result.hcsError})`);
}
