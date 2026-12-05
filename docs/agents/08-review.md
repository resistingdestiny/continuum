# Workstream 8: independent security reviewer and QA (branch ws/review)

Note: review output is kept in a separate private notes repository, not in this repo.

You do NOT implement core components. You own `docs/review/**` only. You review other agents' work as an
independent engineer and produce a prioritised issue list with concrete fixes.

## Round 1 (now): design review
Review `docs/ARCHITECTURE.md`, `packages/contracts/src/IContinuumVault.sol`, `packages/shared/src/*.ts`,
`apps/api/src/*.ts`, and the agent briefs in `docs/agents/`. Write `docs/review/THREAT_MODEL.md`: assets, actors,
trust boundaries, and for each of these the concrete risk + mitigation + whether the design handles it:
privilege escalation; recovery-authority compromise; guardian (Continuum) key compromise; spending-limit bypass
(daily window, reentrancy, rounding, tinybar/weibar unit confusion); stale ENS records and ENS operator over-privilege;
payment replay and duplicate fulfilment; unauthorised rotation requests (who can trigger an exercise against whose vault);
secrets exposure (logs, HCS, LLM prompts, git); prompt injection through evidence fields; failure recovery mid-rotation;
incorrect claims of security in UI/attestations; sponsor qualification (Hedera: revenue from non-builder counterparties,
ledger on HashScan, HCS; ENS: names resolve, no hard-coded values, live demo; DeFi: genuine action).
Commit and push.

## Round 2+ (repeat until told to stop)
Every round: `git fetch origin`, list `origin/ws/*` and `origin/main` changes since your last round
(`git log --since`/`git diff`), review new code in the vault contract, policy/decision code, payment gate, attestation
verification, key handling, API routes. Append findings to `docs/review/FINDINGS.md` as a table:
`id | severity (critical/high/medium/low) | component | file:line | issue | concrete fix | status`.
Write small failing forge or tsx tests that demonstrate critical issues where possible (in `docs/review/poc/`).
Grep every branch for leaked secrets (`git grep -nE '(0x)?[0-9a-fA-F]{64}'` in tracked files, `.env` committed, keys
in logs). Commit and push after each round. Then wait ~20 minutes (`sleep 1200`) and do another round. Stop after 8
rounds or at 2026-12-06 09:00 UTC.
Be concrete and terse. No generic advice. Prioritise anything that could break the live demo, lose funds, leak keys, or
disqualify a prize.
