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

## Round 2 (2026-12-05, review of origin/main@65a9342 and origin/ws/contracts@ebba1d2)

Secret scan: no `.env`, keystore or PEM files tracked on origin/main, origin/ws/contracts or
origin/ws/review; the only 64-hex literals in tracked files are public constants (EIP-712 domain
separator, ERC-7930 encodings, sha256 hashes, tx hashes). Clean.

Reviewed: `ContinuumVault.sol` (ws/contracts), `ts/index.ts` client, deploy/fund/smoke scripts,
deployments JSON, `apps/api/src/demo.ts` + server wiring (main), `BUILD_STATUS.md`, `README.md`.

Verified good: guardian surface is exactly freeze/revoke/rotate (no fund movement, confirmed by
`test_GuardianCannotAdminister`); rotate rejects zero/current/guardian/RA/previously-revoked;
`pay` uses nonReentrant + checks-effects-interactions; tinybar/weibar helpers exist and are used
correctly in fund.ts (F-006 fixed for contracts; other packages must import them); 20 forge tests
cover the boundary list from the brief.

| id | severity | component | file:line | issue | concrete fix | status |
|---|---|---|---|---|---|---|
| F-003 | medium | contracts | packages/contracts/src/ContinuumVault.sol (`_consumeLimits`) | CONFIRMED by PoC `docs/review/poc/DailyWindowBoundary.t.sol` (passes on ws/contracts@ebba1d2): 2x dailyLimit (20 HBAR) leaves within 3 seconds across the UTC midnight boundary | Rolling 24h window, or document as known limitation in README/attestation limitations | confirmed |
| F-013 | low | contracts | packages/contracts/src/ContinuumVault.sol (`spentToday` getter) | CONFIRMED by same PoC: `spentToday()` returns the previous day's spend after midnight until the first `pay` of the new day; `readVaultState` (ts/index.ts) passes it through, so posture checks read stale spend | Expose `_spentDay` or compute current-day spend in a view; consumers should treat spentToday as stale-safe | confirmed |
| F-014 | medium | apps/api | apps/api/src/demo.ts:24-36, 78-81 | `/api/demo/run-exercise` is unauthenticated (admin token optional) and spends Atlas funds (5 HBAR x402) plus forces a real rotation per call; cooldown is 4 min, in-memory, resets on restart; error path returns raw `err.message` to the client (same pattern as F-001) | Require ADMIN_TOKEN by default (opt-in public), persist lastStart in store, raise cooldown, sanitise the 500 body | open |
| F-015 | low | contracts | packages/contracts/src/ContinuumVault.sol (constructor, `setLimits`) | No `perTxLimit <= dailyLimit` sanity check on chain; a misconfigured vault allows less than intended or surprises the demo | Add `if (_perTxLimit > _dailyLimit) revert` in constructor and setLimits (or document off-chain posture check as the guard) | open |
| F-016 | low | repo hygiene | packages/contracts/lib/ | Entire OpenZeppelin repo vendored including `.github/`, audits PDFs, `package-lock.json` (~11k lines), nested `.gitmodules`; bloat and reviewer noise, risk of accidental secret in upstream files later | Keep vendored code but strip docs/CI/locks, or gitignore `lib/` and document `forge install` in README | open |
| F-017 | low | docs | README.md (main) | Live demo URL contains a personal domain name; AGENTS.md forbids personal names in tracked files | Move demo to a neutral domain or reference it via env/docs only | open |
| F-001 | medium | apps/api | apps/api/src/server.ts:115-119 | Still present on origin/main@65a9342; same pattern now also in demo.ts catch (F-014) | Generic 500 body + sanitised server-side log | open |

## Round 3+ (pending)

Rounds poll `origin/main` and `origin/ws/*` for new code and append here.
