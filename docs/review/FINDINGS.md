# Continuum review findings

Independent review by workstream 8. One table, appended each round.
Severity: critical = lose funds / leak keys / break demo / disqualify prize; high = likely exploit or demo
failure; medium = real weakness with mitigation; low = hygiene. Status: open / acknowledged / fixed /
wontfix.

## Round 1 (2026-12-05, design review)

| id | severity | component | file:line | issue | concrete fix | status |
|---|---|---|---|---|---|---|
| F-001 | medium | apps/api | apps/api/src/server.ts:115-119 | Error handler returns `err.message` to clients; internal paths, env names or SDK details can leak to the public API | Return a generic `{ error: "internal error" }`; log detail server-side after sanitising | open |
| F-002 | high | key management | docs/agents/05-recovery.md:9-11, .env.example:14-15 | Recovery authority is declared cold but its key lives in the server `.env` and its account funds replacement executors, so the RA key is hot in practice | Add `ATLAS_FUNDER_ACCOUNT_ID/KEY` (small balance) for replacement funding; keep `ATLAS_RECOVERY_KEY` offline except deploy/policy ops | open |
| F-003 | medium | contracts | docs/agents/01-contracts.md:12 | Daily limit uses fixed UTC day (`block.timestamp / 1 days`); 2x dailyLimit can leave within seconds across midnight | Use a rolling 24h window, or document the boundary behaviour as a known limitation | open |
| F-004 | medium | contracts | packages/contracts/src/IContinuumVault.sol:68-69 | `setRecoveryAuthority`/`setGuardian` are single-step; zero or typo address bricks the vault or hands over control | Revert on zero address; ideally two-step accept | open |
| F-005 | high | apps/api | apps/api/src/server.ts:66-74, docs/agents/06-web.md:19 | Any paying stranger can trigger real guardian rotations of Atlas (5 HBAR each), spamming ENS/HCS and burning Continuum fees; planned `/api/demo/run-exercise` must not bypass this | Per-agent cooldown + global exercise rate limit server-side; demo route pays or is strictly rate-limited | open |
| F-006 | medium | units | docs/agents/01-contracts.md:39, docs/research/x402-defi.md:312-316 | tinybar (8dp, in-contract) vs weibar (18dp, JSON-RPC) conversions scattered across readVaultState, pay value, DeFi minOut, verifier reconciliation; a missed 1e10 factor is a 10-order bug | One `toTinybars`/`toWeibars` helper in shared or contracts ts client, unit-tested; name variables with units | open |
| F-007 | medium | security-agent | docs/agents/02-security-agent.md:29-35 | Prompt injection via evidence strings (memos, ENS text, mirror data) is mitigated only in the brief; code must show delimiters, truncation, strict zod output, deterministic fallback | Verify implementation in round 2; fallback must not silently pick `monitor` for high-severity signals | open |
| F-008 | low | shared | packages/shared/src/store.ts:63-76 | `get`/`list` JSON.parse without zod validation; corrupt or hostile docs flow into prompts and API responses | Validate at read for prompt-bound docs (incident, posture), or at least size-cap | open |
| F-009 | low | apps/api | apps/api/src/verify.ts:5 | Unknown attestation throws generic Error -> HTTP 500 instead of 404 | Map to 404 like other routes | open |
| F-010 | medium | apps/api | apps/api/src/jobs.ts:29-32 | Raw error messages stored in job timeline and served at `/api/jobs` and `/api/events`; SDK errors can embed request/env detail | Sanitise before storing; strip anything matching env values | open |
| F-011 | info | repo hygiene | .gitignore | `.env` (symlink), `data/*.db`, `keystore/` correctly ignored; no tracked secrets in this worktree today | Re-grep all branches every round | ok |
| F-012 | medium | security-agent | apps/api/src/jobs.ts:12-33 | Exercise steps are not resumable or serialised: a crash after `rotateExecutor` leaves ENS stale and the funded replacement orphaned; two concurrent jobs for one agent race rotations | Idempotent steps keyed on observed chain state; per-agent job lock; re-verify/resume action | open |

## Round 2+ (pending)

Rounds poll `origin/main` and `origin/ws/*` for new code and append here.
