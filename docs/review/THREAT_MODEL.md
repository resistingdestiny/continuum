# Continuum threat model (round 1, design review)

Date: 2026-12-05. Reviewer: workstream 8 (independent review).
Scope: `docs/ARCHITECTURE.md`, `packages/contracts/src/IContinuumVault.sol`, `packages/shared/src/*.ts`,
`apps/api/src/*.ts`, `docs/agents/*.md`, `docs/research/*.md`. Code under other branches is reviewed
separately in `FINDINGS.md` from round 2 onward.

## Assets

| Asset | Where | Loss impact |
|---|---|---|
| Atlas vault HBAR (target ~40 HBAR) | `ContinuumVault` on Hedera testnet | Direct theft via sweep or limit abuse |
| Atlas recovery authority key | Cold, `ATLAS_RECOVERY_KEY` in `.env` | Total: sweep, policy, guardian, allowlist |
| Atlas executor key (rotating) | Atlas keystore `data/keystore/atlas.json` | Bounded: pay to allowlisted recipients within per-tx/daily limits |
| Continuum guardian key | Continuum host | Freeze/revoke/rotate only; griefing and DoS, no direct theft by design |
| Continuum business account key | API host | x402 revenue balance, HCS/tx fees |
| Continuum attester key | API host | Forged attestations (no funds) |
| ENS names (Continuum, Atlas) | Sepolia, controller keys | Identity hijack, wrong endpoint/executor records |
| Continuum ENS operator key | Continuum host | Wrong execution records on Atlas's name |
| x402 revenue stream | Hedera, payTo = `CONTINUUM_ACCOUNT_ID` | Payment replay, unpaid fulfilment |
| LLM API key | `.env` | Cost abuse, prompt data leaves the host |
| Attestation credibility | HCS topic + EIP-191 signature | Demo/prize disqualification if claims are wrong |

## Actors

- Legit customer agent (pays x402, requests assessment or exercise).
- External attacker: no keys, can call public API, send txs, serve poisoned data (ENS text, tx memos, leak reports).
- Compromised executor key holder (the demo scenario).
- Compromised guardian key holder.
- Compromised recovery authority (cold key mishandled, or kept hot on a server).
- Malicious or compromised LLM output.
- Builder-controlled demo accounts (must not be counted as external revenue).

## Trust boundaries

1. **LLM boundary**: the model proposes, `policy.ts` disposes. The model never sees keys and never signs
   (`docs/ARCHITECTURE.md:35-39`). Everything the model reads (mirror node data, ENS text, evidence
   summaries) is untrusted input.
2. **Key separation boundary** (`docs/ARCHITECTURE.md:22-33`): guardian can never move funds; only the
   executor can pay and only within limits; only the recovery authority can sweep or change policy.
3. **Chain vs database boundary**: the SQLite store (`packages/shared/src/store.ts`) is advisory. The
   verifier must re-read chain and ENS itself and never trust stored claims.
4. **API boundary**: the Express API is public. Anything stored (jobs, events, errors) is served back at
   `GET /api/jobs`, `/api/events` (`apps/api/src/server.ts:76-113`).
5. **Process boundary**: Atlas's keys live in Atlas's keystore; Continuum code paths must never read
   `ATLAS_EXECUTOR_KEY` or the keystore.
6. **Facilitator boundary**: x402 settlement depends on Blocky402/x402.org. Verification of amount, payTo,
   network and payer signature is theirs for the verify step; fulfilment must wait for settle confirmation.

## Risk-by-risk assessment

### 1. Privilege escalation

- **Risk**: a lower-privilege key gains a higher-privilege effect (guardian moving funds, executor
  changing limits, customer triggering RA-only calls).
- **Design mitigation**: role separation in `IContinuumVault` (`NotGuardian`, `NotRecoveryAuthority`,
  `NotExecutor` errors; guardian surface limited to freeze/revoke/rotate, `IContinuumVault.sol:58-64`).
  Policy layer re-checks role and registry before any signer is touched.
- **Handled?** Yes at the interface level, provided the implementation's modifiers match the interface
  comments exactly. Watch items for round 2: `rotateExecutor` is callable by guardian OR recovery
  authority (`NotGuardianOrRecovery`), so the guardian effectively controls *who* the executor is;
  that is acceptable only because the replacement cannot steal beyond limits and the RA can revert it.
  Also check `setRecoveryAuthority`/`setGuardian` for a zero-address check and consider two-step
  transfer: a typo bricks the vault or hands it over. (FINDINGS F-004)

### 2. Recovery-authority compromise

- **Risk**: RA key can `sweep` everything and rewrite policy (`IContinuumVault.sol:66-72`).
- **Design mitigation**: RA is declared cold (`docs/ARCHITECTURE.md:26`).
- **Handled?** Partially. The briefs put `ATLAS_RECOVERY_KEY` in the same `.env` used by the online host,
  and the customer-agent brief funds replacement executors from `ATLAS_RECOVERY_ACCOUNT_ID`
  (`docs/agents/05-recovery.md:9-11`). That makes the "cold" key hot. Concrete fix: add a small hot
  `ATLAS_FUNDER_*` account for replacement funding and gas, keep RA off the server. (FINDINGS F-002)

### 3. Guardian (Continuum) key compromise

- **Risk**: attacker rotates executor to their own key, freezes at will, revokes.
- **Design mitigation**: guardian cannot move funds, change limits, allowlist or roles; replacement must
  not be guardian/RA/previously revoked (`IContinuumVault.sol:61-64`). A thief-executor can only pay
  allowlisted recipients within per-tx and daily caps, so theft additionally requires a colluding
  allowlisted payee.
- **Handled?** Mostly. Residual: DoS (repeated freeze/rotate, gas griefing against Continuum's accounts)
  and rotation to an address nobody holds the key for (executor dead until RA intervenes). Mitigation:
  RA runbook (`setGuardian` + `rotateExecutor`), monitoring on `ExecutorRotated` events, and the
  server-side rotation rate limit in F-005. Document this residual in the pitch; judges like it.

### 4. Spending-limit bypass

- **Daily window**: design uses `block.timestamp / 1 days` (brief 01, line 12). A fixed UTC-day window
  lets 2x `dailyLimit` leave within seconds across midnight (spend at 23:59:59, again at 00:00:01).
  For a demo this is explainable, but the limitation must be stated; a rolling 24h window is the fix.
  (FINDINGS F-003)
- **Reentrancy**: `pay` and DeFi actions must be `nonReentrant` and update `spentToday` before the
  external call (checks-effects-interactions). HTS/router calls in `ContinuumVaultDefi` are external
  calls to semi-trusted contracts; the router and token allowlists are the containment. Verify in round 2.
- **Rounding / unit confusion**: contracts see tinybars (1e8/HBAR), JSON-RPC `value` and `eth_getBalance`
  see weibars (1e18/HBAR), a factor of 1e10 (`docs/research/x402-defi.md` "Units"). Any place that
  divides or multiplies by 1e10 is a candidate 10-order bug. `readVaultState` converts
  (`docs/agents/01-contracts.md:39`), the verifier reconciles balances, the DeFi guard computes minOut
  from `getAmountsOut` (tinybars) while sending `value` in weibars. Centralize conversion helpers with
  unit tests and name variables `*Tinybars`/`*Weibars`. (FINDINGS F-006)
- **Allowlist bypass**: `pay` requires an allowlisted recipient. DeFi extension allowlists routers and
  tokens, with output forced to the vault. Confirm in review that `swapExactTokensForHbar` cannot be
  aimed at an arbitrary `to`, and that token approval to the router is exact-amount, not infinite.

### 5. Stale ENS records and ENS operator over-privilege

- **Risk**: ENS `continuum.execution` disagrees with the vault (crashed job, reverted update, or a
  compromised operator writing a wrong executor address). Consumers trusting ENS would pay or trust the
  wrong key.
- **Design mitigation**: verifier checks ENS against chain and fails closed
  (`docs/agents/05-recovery.md:28-29`); posture check compares ENS execution record and credential
  version to vault state (`docs/agents/02-security-agent.md:17-18`).
- **Handled?** Yes, if the rule "chain is authoritative, ENS is advisory" holds everywhere and the
  operator delegation is scoped per-record (EAC `grantSetterRoles` on execution keys only) rather than
  resolver-wide. Round 2: confirm the identity workstream documents exactly what the operator can write,
  and that nothing critical (payment preferences, endpoint, owner) is writable by the operator.

### 6. Payment replay and duplicate fulfilment

- **Risk**: a reused `PAYMENT-SIGNATURE` gets two jobs; a payment for route A fulfils route B; a settle
  that fails on-chain still fulfils.
- **Design mitigation**: Hedera tx id as payment id, `store.insertOnce("payment", ...)`
  (`docs/agents/04-payments.md:23-25`; `insertOnce` exists in `packages/shared/src/store.ts:54-61`);
  fulfil only after settlement is confirmed.
- **Handled?** Design is right; the gate is still a stub (`apps/api/src/gate.ts:9-12`). Round 2 checks:
  requirements pinned per route (amount, asset `0.0.0`, network exactly `hedera:testnet`, payTo), reject
  `hedera:mainnet` and any other network, concurrent double-submit race (insertOnce must run before the
  job starts, not after), settle timeout handling, and the local-facilitator fallback never relaxing
  verification.

### 7. Unauthorised rotation requests

- **Risk**: anyone triggers a recovery exercise (and therefore a real guardian rotation) against a vault
  they do not own; repeated paid requests grief Atlas and burn Continuum gas.
- **Design mitigation**: `POST /api/recovery-exercises` requires `exerciseEligible` on the registered
  agent (`apps/api/src/server.ts:66-70`) plus x402 payment; policy enforces vault-in-registry, guardian
  match, fresh replacement, `maxRotationsPerDay` (`docs/agents/02-security-agent.md:36-40`).
- **Handled?** Partially. The exercise flag and price stop casual abuse, but a paying stranger can still
  force rotations of Atlas at 5 HBAR each, bump credential versions, spam ENS/HCS and drain Continuum
  fee accounts. Add a server-side per-agent cooldown and a global exercise rate limit; keep
  `maxRotationsPerDay` enforced in policy as the last line. Also: the `/api/demo/run-exercise` route the
  web brief expects (`docs/agents/06-web.md:19`) must not bypass payment or the cooldown.
  (FINDINGS F-005)

### 8. Secrets exposure (logs, HCS, LLM prompts, git)

- **Checked today**: `.gitignore` covers `.env`, `.env.*`, `data/*.db`, `keystore/`; `.env` is a symlink
  and ignored, so the symlink target (a local path) is not committed. `env.req` centralises reads
  (`packages/shared/src/config.ts`). No tracked secrets found in this worktree (grep run in round 2
  across all branches).
- **Open risks**:
  - Job error text is stored and served publicly (`apps/api/src/jobs.ts:31-32`, `server.ts:76-83`).
    SDK errors can embed request details. Sanitise before storing; never include env values.
    (FINDINGS F-010)
  - The API error handler returns `err.message` to clients (`apps/api/src/server.ts:115-119`). Return a
    generic message; log details server-side. (FINDINGS F-001)
  - Attestation HCS message must contain hashes and ids only, never key material; the 1024-byte compact
    JSON in brief 05 is fine.
  - LLM prompts carry incident/posture JSON; confirm no env values or keystore paths leak into evidence
    `data` fields.
- **Handled?** Repo hygiene yes; log/API hygiene not yet. Fixes are small.

### 9. Prompt injection through evidence fields

- **Risk**: attacker-controlled strings (tx memos, ENS text records, mirror-node fields, leak-report
  summaries) reach the LLM and steer it to `monitor` when it should rotate, or worse.
- **Design mitigation**: fixed system prompt, evidence wrapped in delimiters and explicitly labelled
  untrusted, strict zod-validated JSON output, 20s timeout with deterministic fallback, truncated
  evidence strings, and the deterministic policy as final gate (`docs/agents/02-security-agent.md:29-35`).
- **Handled?** By design yes, and the blast radius is capped: even a fully manipulated "rotate" proposal
  must pass policy (fresh replacement address from Atlas, rate limits, guardian match). The worst real
  outcome is a wrong `monitor` (missed response) or a policy-rejected proposal. Round 2: verify the
  truncation and delimiter code actually exists and the fallback triggers rotation on high-severity
  signals rather than monitoring. (FINDINGS F-007)

### 10. Failure recovery mid-rotation

- **Risk**: the exercise sequence (fund replacement -> rotate -> activate -> old-key attempt -> permitted
  pay -> ENS update -> verify -> attest -> HCS) crashes mid-way. On-chain `rotateExecutor` is atomic
  (good), but a crash after rotation leaves ENS pointing at the old executor, the new key funded but
  unused, or a completed recovery with no attestation.
- **Design mitigation**: job timeline records each step (`apps/api/src/jobs.ts`); verifier reads chain.
- **Handled?** Not yet. Needed: idempotent, resumable steps (if the vault already shows the replacement
  executor, skip rotation and continue at ENS update); a sweep path for the orphaned funded replacement
  (Atlas holds its key, so funds are recoverable); a "resume" or "re-verify" job action. Concurrency:
  two exercise jobs for the same agent must be serialised (a job lock per agentId), otherwise two
  rotations race and the second invalidates the first's replacement. (FINDINGS F-012)

### 11. Incorrect claims of security in UI/attestations

- **Risk**: dashboard shows "protected" or an attestation claims "passed" while verification failed or
  never ran; placeholders presented as live data. This kills both trust and prize eligibility ("no
  hard-coded values", "demo must be functional").
- **Design mitigation**: `RecoveryAttestation.limitations` min 1, `testResult` includes
  `failed`/`partial`, verifier is an independent code path, UI brief demands empty/error states and no
  fake data (`docs/agents/06-web.md:29-30`).
- **Handled?** Design yes. Round 2+: check the manifest never ships `payTo: "unset"` or a zero attester
  address (`apps/api/src/manifest.ts:14-24`), that `TxRef.status` always comes from a receipt or mirror
  read, that attestation verification recomputes everything instead of trusting stored `checks`, and
  that the UI shows `limitations` and distinguishes `passed` from `partial`.

### 12. Sponsor qualification risks

- **Hedera "Most Profitable Agent"**: revenue must come from non-builder counterparties.
  `PaymentRecord.externalCounterparty` must be false for every builder-controlled account
  (all `*_ACCOUNT_ID` in `.env`, including `DEMO_CUSTOMER_*`); judges check related accounts and timing.
  The UI must separate demo vs external revenue (`docs/agents/06-web.md:23`). Ledger entries need real
  HashScan links; reconciliation against the mirror node is specified (brief 04). Risk: zero external
  revenue by demo day = track lost; that is a go-to-market problem, not code. Mitigation:
  `docs/INTEGRATION.md` quality and other teams actually buying.
- **Hedera "Smartest DeFi Agent"**: a plain transfer or the rotation itself does not count; the SaucerSwap
  swap through the vault must really happen on testnet with a real decision recorded. Watch: HBAR/USDC V1
  pool holds only 2.6 USDC (`docs/research/x402-defi.md:230-231`), keep to HBAR/SAUCE or tiny amounts.
- **ENS**: names must resolve live on Sepolia, discovery must flow ENS -> endpoint -> manifest with no
  hard-coded endpoint in the demo path, and the EAC per-record delegation story (operator writes only
  execution records) should be shown, including one reverted unauthorised write. MockUSDC-funded
  registration is fine on Sepolia; mainnet is bonus only.
- **General**: commit history must show incremental work (no giant squash); AI attribution and spec files
  stay in the repo; the 2-4 minute video rule with a human voice is stricter than Hedera's 5 minutes.
  The 3-partner-prize cap means Hedera + ENS + at most one more.

## Summary of open design actions

| # | Action | Owner |
|---|---|---|
| F-001 | Generic 500 body, sanitised server-side logging | lead |
| F-002 | Separate hot funding account; RA key off the server | lead + recovery |
| F-003 | Rolling 24h window or documented fixed-day limitation | contracts |
| F-004 | Zero-address checks / two-step RA and guardian change | contracts |
| F-005 | Per-agent exercise cooldown + global rate limit; demo route not free | lead |
| F-006 | Centralised tinybar/weibar conversion helpers + tests | contracts + recovery |
| F-007 | Verify prompt-injection mitigations exist in code | security-agent |
| F-010 | Sanitise stored job errors before they reach the public API | lead |
| F-012 | Idempotent, resumable, serialised exercise steps | security-agent |

Details and status live in `FINDINGS.md`.
