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

## Round 3 (2026-12-05 ~10:55 UTC, review of origin/main@d61c79f + ws/defi, ws/security-agent heads)

Scope: first full code review after the big merges (payments, recovery, security-agent,
customer-agent landed on main). Reviewed payment gate, policy/decide/exercise, attestation
issue/verify, verifier, keystore, DeFi vault extension, API route changes, scripts. Secret
scan across all 9 branches: no private keys, no .env, no keystore files tracked. One committed
SQLite DB found (F-045) with no secret values inside (checked all .env secrets by containment).

Status updates on earlier findings (verified against origin/main@d61c79f):
- F-001 fixed: generic 500 body (server.ts) + sanitized demo error.
- F-002 fixed: replacement funding uses ATLAS_FUNDER_ACCOUNT_ID/KEY, not the recovery authority.
- F-003 acknowledged/wontfix: contract now documents the fixed UTC-day window as deliberate.
- F-005 largely fixed: exercisePrecheck (per-agent active-job 409 + 3 min cooldown) runs before
  the payment gate; demo route has persisted cooldown + daily cap. Residual package-level race is F-027.
- F-009 fixed: verify route 404s unknown attestation before charging.
- F-010 fixed: job errors sanitized (env values + local paths stripped) before storing.
- F-013 fixed: spentToday() is now day-aware.
- F-014 downgraded: cooldown/daily cap persisted; route still public by default (demo intent).
- F-015 fixed: InvalidLimits in constructor and setLimits.
- F-016/F-017 still open. F-006 partially addressed (helpers in contracts ts client; other
  packages should import tinybarsToWeibars/weibarsToTinybars from @continuum/contracts).

New findings:

| id | severity | component | file:line | issue | concrete fix | status |
|---|---|---|---|---|---|---|
| F-018 | critical | recovery | packages/recovery/src/attest.ts:152,164 | Attestation verify() is self-referential: signer is compared to `issuer.signer` inside the untrusted document and `hcsReference.topicId` is never pinned to CONTINUUM_HCS_TOPIC_ID, so a fully attacker-fabricated attestation verifies as valid (PoC: `docs/review/poc/forge-attestation.ts`, all offline checks pass on a forged doc) | Pin expected attester (from CONTINUUM_ATTESTER_PK-derived address or the `continuum.attestation-signer` ENS record) and pin topicId in verify() | confirmed |
| F-019 | high | payments | packages/payments/src/gate-core.ts:242-249 | If on-chain settle succeeds but mirror confirmation times out (`settlement_unconfirmed`), the customer has paid, gets no fulfilment, the txId is already burned by insertOnce (retry = payment_replay), and reconcile() skips non-settled records | Keep record pending on unconfirmed settle; background re-confirm or reconcile pending/failed too | open |
| F-020 | medium | payments | packages/payments/src/gate-core.ts:145-154 | Payment requirement match pins scheme/network/asset/amount/payTo but not the resource/route, so a header is replayable across any route with the same price and is not bound to the request | Include payload.resource url in the match | open |
| F-021 | low | payments | packages/payments/src/gate-core.ts:193 | insertOnce runs before facilitator verify: garbage payloads permanently burn attacker-chosen txIds (store spam) and a transient facilitator 502 burns a legit payer's txId | GC failed records, or lock in-process and insertOnce after verify | open |
| F-022 | low | payments | packages/payments/src/mirror.ts:53 | getTransaction takes transactions[0]; mirror returns one entry per nonce duplicate, so reconcile can check a failed duplicate and false-mismatch | Pick entry with result SUCCESS, fall back to [0] | open |
| F-023 | low | payments | packages/payments/src/payer.ts:126-133 | Expense recorded settled based on seller's PAYMENT-RESPONSE header alone; violates the confirm-every-tx rule until reconcile runs | Record pending, upgrade on mirror confirm | open |
| F-024 | low | payments/api | apps/api/src/manifest.ts:6-12 | Manifest advertises X402_ASSET/DECIMALS from env while the gate hardcodes HBAR 0.0.0; setting an HTS asset makes the manifest promise payments the gate rejects. Float display math | Derive manifest asset from gate config; format with bigint | open |
| F-025 | low | payments | packages/payments/src/payer.ts:39,89,126 | chooseRequirement falls back to candidates[0] (possibly non-HBAR decimals) while maxPerRequest is tinybar-denominated; settle echo amount trusted over signed requirement | Refuse non-HBAR or cap per asset; use requirement.amount | open |
| F-026 | low | payments | packages/payments/src/gate-core.ts:211,225,194 | Facilitator error text echoed in 502 bodies; payment_replay returns bare 402 without a fresh PAYMENT-REQUIRED challenge | Static client messages; return challenge on replay | open |
| F-027 | high | security-agent | packages/security-agent/src/exercise.ts:45 | No per-agent lock inside runRecoveryExercise: two concurrent calls race rotations (same rotationsToday snapshot, second rotates with stale previousExecutor, last upsertAgent wins). API precheck mitigates HTTP path only | Per-agent lock via store.insertOnce("kv", `exercise-lock:${agentId}`) with release in finally | open |
| F-028 | medium | security-agent | packages/security-agent/src/decide.ts:82 | restrict_execution decisions record vault.freeze permission but no code ever calls freeze: the response to a critical non-compromise signal is a recorded no-op | Execute freeze for allowed restrict_execution decisions, or stop claiming it | open |
| F-029 | medium | security-agent | packages/security-agent/src/monitor.ts:60-77 | Unauthenticated leak_report signals always become critical incidents and the deterministic fallback rotates: any caller can force policy-bounded key churn (maxRotationsPerDay) of a healthy key | Require corroborating on-chain signal or trusted-reporter allowlist before rotation-eligible severity | open |
| F-030 | low | security-agent | packages/security-agent/src/policy.ts:108-117 | Decision-time validation skips the rotation rate limit when replacement is deferred; a stored "allowed" decision can exceed maxRotationsPerDay | Run rotation_rate_limit in the deferred branch too | open |
| F-031 | low | security-agent | packages/security-agent/src/assess.ts:256,298 | Paid assessment findings silently pass when the data source errors (mirror failure -> "no recent failed transactions", ENS error swallowed): customers get clean results for checks that never ran | Emit non-passing/unknown finding on data-source failure | open |
| F-032 | low | security-agent | packages/security-agent/src/assess.ts:384 | large_outflows_24h computed from only the last 25 account transactions; undercounts busy accounts | Page by timestamp window or relabel the finding | open |
| F-033 | low | security-agent | packages/security-agent/src/mirror.ts:59-85 | User-supplied account ids/addresses interpolated into mirror URLs without encoding (server.ts validates for the API route; the package entry point does not) | Validate /^0\.0\.\d+$/ and /^0x[0-9a-fA-F]{40}$/ in the package | open |
| F-034 | low | security-agent | packages/security-agent/src/registry.ts:65-74 | registerAtlasFromEnv falls back to env ATLAS_EXECUTOR_ADDRESS when the vault read fails: registry can name a stale executor | Fail registration or set exerciseEligible:false when vault unreadable | open |
| F-035 | info | security-agent | packages/security-agent/src/vault-read.ts:20 | isRevokedOnChain never asserts chainId 296; misconfigured RPC answers against the wrong chain | Assert getChainId()===296 once per process | open |
| F-036 | info | security-agent | packages/security-agent/src/monitor.ts:36 | recipientAllowlisted trusted from the signal caller; severity downgradable by the reporter | Re-check against a fresh vault read | open |
| F-037 | info | security-agent | packages/security-agent/test/ | Policy tests cover many bypass cases but not: network mismatch, address case-sensitivity, exerciseEligible:false, LLM parse-failure fallback, concurrent exercise race | Add these five tests | open |
| F-038 | high | recovery | packages/recovery/src/verify.ts:62,114 | Verifier parses ALL logs of the supplied tx with no log.address == vault filter and no tx.to == vault check, so rotation_event/permitted_payment can be satisfied by an identical event from any contract in that tx | Filter mirrorLogs to the vault address; assert tx.to == vault | open |
| F-039 | medium | recovery | packages/recovery/src/verify.ts:96-98 | old_authority_rejected accepts any failed tx from the old key (out-of-gas, unrelated contract) | Require rejTx.to == vault and decode error_message to NotExecutor/RecipientNotAllowed | open |
| F-040 | medium | recovery | packages/recovery/src/verify.ts:146 | treasuryBalanceBefore and permittedOutflows trusted from caller input; inflating outflows can mask an unpermitted one | Cross-check outflows against Payment event sums; read balanceBefore from mirror at pre-tx timestamp | open |
| F-041 | medium | recovery | packages/recovery/src/attest.ts:164-166 | HCS read-back compares id/hash/signature but never the anchored txs map against the attestation's TxRefs (currently bound only transitively via evidenceHash) | Compare decoded.txs.* to the attestation tx ids | open |
| F-042 | low | customer-agent | packages/customer-agent/src/keystore.ts:64 | has() uses `address in this.data.keys` on a JSON-parsed object: "toString"/"constructor" return true | Object.hasOwn or Object.create(null) | open |
| F-043 | low | recovery | packages/recovery/src/verify.ts:90-98 | getTransaction only works with EVM hashes; Hedera-native ids (0.0.x@ts) throw (fails closed but brittle) | Resolve Hedera ids to EVM hash via getContractResult first | open |
| F-044 | info | customer-agent | packages/customer-agent/src/index.ts:178-181 | atlasPayer() returns the raw executor private key to callers; safe only while strictly in-process | Return a signer object instead of hex | open |
| F-045 | medium | repo hygiene | packages/defi/data/continuum.db | A local SQLite DB is committed on ws/payments, ws/recovery, ws/security-agent (root .gitignore pattern `data/*.db` does not match nested paths). Contains 8 defi decision docs, no secrets today, but future commits could leak runtime state | Remove from branches; change .gitignore to `**/*.db` under data dirs or `*.db`; re-scan after removal | open |

Verified correct this round (selected): payment replay protection is atomic and runs before any
facilitator call; fulfilment only after verify+settle+mirror SUCCESS; testnet-only enforced in gate
and local facilitator; local facilitator keeps the same verification strictness; builder-controlled
accounts default externalCounterparty=false (prize-safe direction). Policy: case-insensitive address
compares, fail-closed on unreadable vault, fresh vault read before signer, persisted rotation counting.
LLM path: delimiters, untrusted labelling, 500-char truncation, zod-strict output, 20s timeout,
deterministic fallback that never picks monitor for critical signals, no keys in prompts. Keystore
mode 600 and gitignored; Continuum paths never read Atlas keys; forceSend produces real reverted txs.
Verifier re-reads vault/ENS/mirror itself. HCS message under 1024 bytes, ids/hashes only.

## Round 4 (2026-12-05, review of origin/main@d61c79f..7f0023f)

Scope: only what landed after round 3. Merged origin/main first (fast-forward to
7f0023f). Secret scan of tracked files: no `.env`, no keystore, no PEM, no
`*.db` still tracked (F-045 fixed; `.gitignore` now has `data/` and `*.db`).
64-hex hits are public tx hashes, addresses and event topic0s.

Status updates verified against this tree:
- F-001 still fixed (generic 500 body).
- F-002 still fixed (replacement funding is ATLAS_FUNDER_*, not the recovery key).
- F-005 still fixed on the HTTP path: `exercisePrecheck` runs before the payment
  gate (active job 409, 3 min cooldown, unknown/ineligible agent 400/403).
- F-010 strengthened: `sanitize` now also scrubs nested event `data`, and titles
  are cut to the first line. Still open as a residual (below).
- F-014 residual unchanged: demo route is public by default; cooldown and daily
  cap are persisted. Not a regression.
- F-015 still fixed (`InvalidLimits`).
- F-016 still open (OpenZeppelin and forge-std vendored in full).
- F-017 still open: README and docs/SPONSORS.md name a personal demo domain.
- F-045 fixed: nested sqlite files untracked, ignore rules cover `*.db`.

Reviewed and holding (no new finding):
- Classification. A builder-controlled payer is not counted external. Env ids,
  `BUILDER_ACCOUNT_IDS`, `KNOWN_BUILDER_ACCOUNTS` and `markBuilderAccount` are
  checked before the cache. Provenance walks the first funder (hollow accounts
  included) and fails closed on mirror errors, unresolvable ids and depth > 3.
  A late mark on the payer flips the cached verdict to builder. A late mark on
  the cached funder does not return the stale external verdict; the fresh
  provenance pass fails closed (`unverified`) when that funder is not a live
  account (PoC `docs/review/poc/classify-cache.ts`, both cases pass, offline). An outside payer is not blocked: a failed lookup is `unverified`
  (`external=false`), never a hard reject, and a later call retries because
  unverified results are not cached. Genesis/system accounts end the chain as
  external, which is the documented rule.
- Identity. `setExecutionRecords` writes only execution, credential version,
  optional status and optional attestation. It no longer writes
  `continuum.treasury`, and that key is not in `OPERATOR_DELEGATED_KEYS`.
  Setup `initOnly` skips treasury, execution, version and status when the live
  record is non-empty, so a setup re-run cannot roll a rotated executor or the
  treasury record back. `ENS_SETUP_FORCE=1` is an explicit operator override.
  Residual: the operator can still rewrite execution, version, status and the
  attestation pointer, because that is the delegated job. The treasury record
  itself is not on that path.
- DeFi swap destination. `swapExactHbarForTokens` and `swapExactTokensForHbar`
  pass `address(this)` as the router `to`. A swap to an outside address cannot
  be expressed through the vault. Confirmed on the live vault
  `0xaa371836...`: every contract log is from the vault address, and the three
  token transfers are credits to the vault, not debits.
- API assessment validation. `assessmentTarget` rejects a bad
  `hederaAccountId` / `evmAddress` before `paymentGate`, so a malformed request
  is not charged. `exercisePrecheck` likewise runs before the gate.
- Demo payer. `DEMO_CUSTOMER_ACCOUNT_ID` is an `*_ACCOUNT_ID`, so the Atlas
  operating account classifies as builder and its x402 payment is demo revenue.
- Post-rotation. PQ statement publishes hashes only (under 1024 bytes), the
  treasury cycle is non-fatal and skips non-DeFi vaults, the post-recovery
  assessment syncs the registry from the vault first, and the ENS attestation
  pointer is a second `setExecutionRecords` that does not touch treasury.

New findings:

| id | severity | component | file:line | issue | concrete fix | status |
|---|---|---|---|---|---|---|
| F-046 | high | recovery | packages/recovery/src/verify.ts:174-191 | DefiAction reconciliation starts at the permitted-payment timestamp (`timestamp=gte`) and never ends. A swap (or any HBAR credit) after that payment, including one that lands after verification has started, is subtracted or added. A later HBAR->token swap masks an unpermitted HBAR outflow of the same size: expected falls by `amountIn`, so `before - permitted - defiHbarOut == after` still holds. The mirror contract-logs route returns every log for the contract, so the window grows for as long as the vault lives | Bound the window to [permitted tx timestamp, verification start]. Reject the check when a DefiAction arrives with a timestamp after the bound. Do not treat post-window credits as inflows | open |
| F-047 | high | recovery | packages/recovery/src/verify.ts:222-237 | `treasury_assets_retained` compares the vault's *current* token balance with swap output summed over the open window. It passes when `balance >= units bought`, so a later transfer of those tokens to an outside address still passes as long as an earlier balance remains. It also sums every buy since the payment and ignores sells, so a round trip (buy, then swap the tokens back out, sending the HBAR on) can still pass. The detail text says the output "landed in the vault" without checking the transfer recipient | Require the vault's token balance at the window end, minus balance at the window start, to equal swap output minus swap input for that token. Fail if any token debit in the window has a recipient other than the vault | open |
| F-048 | medium | recovery | packages/recovery/src/verify.ts:199,193-217 | `permittedOutflows` is still taken from the caller (round 3 F-040). The new Defi terms are added on top, they are not a substitute. A caller who sets `permittedOutflows` to `realPayment + stolen` still reconciles an unpermitted HBAR `pay` or `sweep`. `sweep` emits `Swept`, not `DefiAction`, so the new check never sees it | Set expected outflows from the sum of Payment.amount (and Swept) in the window, not from the caller. Fail closed if that sum is below the caller's figure rather than trusting the larger number | open |
| F-049 | medium | security-agent | packages/security-agent/src/post-rotation.ts:44-71, packages/security-agent/src/exercise.ts:240-245 | The post-rotation PQ statement is signed and its hash is published, but the signed statement is not stored or attached to the attestation. The exercise then appends `pq_credential_statement` with `passed: true` whenever a hash came back. A counterparty cannot verify the statement, and a publish of the right shape is treated as proof | Persist the signed statement (store or ENS data record) and point the attestation at it. Set `passed` only after `verifyCredentialStatement` against the committed public key and the vault's credential version | open |
| F-050 | medium | security-agent | packages/security-agent/src/exercise.ts:169-172 | ENS credential version is written as `agent.credentialVersion + 1` from the registry snapshot taken before the rotation. A registry that was already ahead or behind the vault writes a stale version. The verifier then fails `identity_continuity` (`BigInt(versionRecord) === vault.credentialVersion()`), the exercise is marked failed, and the name stays wrong until a later run | Read `credentialVersion()` from the vault after `rotateExecutor` and pass that value to both `setExecutionRecords` calls | open |
| F-051 | low | apps/api | apps/api/src/jobs.ts:56-61 | Timeline scrub still only redacts env values whose name matches KEY/PK/TOKEN/SECRET and whose value is at least 16 characters. An account id, a short token, or a key that appears only inside event `data` copied from a library error can still be served at `/api/jobs` and `/api/events` | Also redact every `*_KEY`/`*_PK` value regardless of length, and drop unknown object keys in event data instead of echoing them | open |
| F-052 | low | apps/api | apps/api/src/server.ts:65-79 | Assessment precheck accepts any well-formed `0.0.N` or `0x` address and then charges. A payer can buy an assessment of an account the mirror node will 404, and the job fails after payment. Not a charge bypass; a paid failure | Resolve the account on the mirror node inside the precheck and return 400 before the gate when it does not exist | open |
| F-053 | low | recovery | packages/recovery/src/verify.ts:181-187 | Unknown DefiAction ids are ignored. Today the vault only emits the two swap ids, so this does not hide a current outflow. A future action that moves HBAR under a new id would be invisible to reconciliation and would fail the balance check only by accident | Fail `treasury_reconciliation` on an unrecognised action id instead of skipping it | open |

F-038, F-039, F-040, F-018 remain open. The new DefiAction accounting does not
close them: log address is not filtered (the live mirror route happens to return
only the vault's own logs, which is not a substitute for a check), and a failed
tx from the old key is still accepted without decoding `NotExecutor`.

## Round 5+ (pending)
