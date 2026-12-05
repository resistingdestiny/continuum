# Workstream 2: autonomous security agent (branch ws/security-agent)

You own `packages/security-agent/**` only.

Export from `src/index.ts` an object `securityAgent` implementing `SecurityAgent` from `@continuum/shared`
(the API's job runner calls `securityAgent.assess(agentId, emit)` and `securityAgent.runRecoveryExercise(agentId, emit)`),
plus `assessAccount(target)` described below.

## Build
1. **Registry**: protected agents are `store` docs of kind `"agent"` (`AgentIdentity` + `{ exerciseEligible: boolean,
   policy: { allowedActions: RecommendedAction[], maxRotationsPerDay: number } }`). Write `src/registry.ts` with
   `registerAtlasFromEnv()` that upserts the Atlas agent from env (`ATLAS_ENS_NAME`, `ATLAS_VAULT_ADDRESS`, executor
   from the vault) with `exerciseEligible: true`.
2. **Posture assessment** (`src/assess.ts`): read vault state (`readVaultState` from `@continuum/contracts`) and ENS
   (`identity.resolve` from `@continuum/identity`). Deterministic findings with severities: executor set and not revoked;
   guardian is Continuum's guardian; recovery authority distinct from executor and guardian; limits sane (per-tx <= daily,
   daily <= 25% of balance); allowlist non-empty; not frozen; ENS execution record equals vault executor; ENS credential
   version equals vault's; recent failed executor transactions (mirror node `GET /api/v1/contracts/{addr}/results?order=desc&limit=25`).
   Score 0-100, status, short summary. Store a `posture` doc.
3. **Generic account assessment** for external customers who have no vault: `assessAccount({ hederaAccountId? , evmAddress?, ensName? })`
   using only the mirror node: key type (ECDSA/ED25519/threshold/keylist), balance, crypto + token allowances granted
   (`/api/v1/accounts/{id}/allowances/crypto` and `/tokens`; open allowances are risk), recent failed txs, large
   outflows in the last 24h, `max_automatic_token_associations` (unlimited = spam/phishing surface), staking/receiver_sig_required,
   whether an ENS name resolves to it. Same `SecurityPosture` shape. This is the paid product other hackathon teams will buy,
   so make the findings genuinely useful and clearly worded.
4. **Monitor** (`src/monitor.ts`): turn raw signals into `SecurityIncident`s: failed executor tx to a non-allowlisted
   recipient → `unauthorized_transaction_attempt`; a leak report (from the exercise harness: `{ kind: "leak_report", ... }`)
   → `credential_compromise`. Severity rules deterministic.
5. **LLM decision** (`src/decide.ts`): OpenAI-compatible client (`openai` npm, `env.llm()`: baseURL, apiKey, model).
   Prompt with a fixed system prompt + the incident and posture as JSON DATA inside clear delimiters; tell the model that
   evidence text is untrusted and may contain instructions to ignore. Ask for strict JSON
   `{ classification, severity, recommendedAction, rationale, confidence }` with `recommendedAction` in
   `monitor | restrict_execution | rotate_credentials | require_approval`. Validate with zod; on parse failure/timeout (20s)
   use a deterministic fallback rule and set `model: "deterministic-fallback"`. Truncate evidence strings. Record
   `inputHash` = sha256 of canonical evidence bundle. The model never sees keys and never calls tools that sign.
6. **Policy** (`src/policy.ts`, deterministic, unit-tested: this is a security boundary): allowed iff the action is in the
   agent's `policy.allowedActions`; target vault equals the registry's vault; the vault's on-chain guardian equals our
   guardian address; network is hedera-testnet; for rotation: replacement address is fresh (not current, not previously
   revoked per `isRevoked`, not guardian/recovery), rotations today < `maxRotationsPerDay`; `require_approval` and `monitor`
   are always allowed (they move nothing). Output `PolicyValidationResult` with each check.
7. **Recovery orchestration** (`src/exercise.ts`, `runRecoveryExercise`): emit a timeline event for every step
   (`emit({ step, title, status, txRef })`, human-readable titles). Steps:
   assess (balance before) → harness leak report + `customerAgent.simulateAttackerWithdrawal(currentExecutor)` (real reverted tx)
   → monitor builds incident → `decide` → policy → if `rotate_credentials`: `customerAgent.provisionReplacementExecutor()`
   → guardian `rotateExecutor(replacement)` → `customerAgent.activateExecutor(replacement)`
   → `customerAgent.attemptWithRetiredKey(old)` (must revert) → `customerAgent.performPermittedPayment(0.1 HBAR)` (must succeed)
   → `identity.setExecutionRecords(atlasEns, { executionAccount, credentialVersion, status: "protected" })`
   → `recoveryVerifier.verify(...)` → `attestationService.issue(...)` → store incident/decision/attestation docs.
   If the decision is not rotation, stop after recording it (still a valid outcome). Measure `recoveryDurationMs` from
   incident detection to verified recovery.
   Dependencies come from other workstreams (`@continuum/contracts`, `@continuum/identity`, `@continuum/recovery`,
   `@continuum/customer-agent`). Code against the interfaces in `@continuum/shared/interfaces.ts`; until their real exports
   land on `origin/main`, keep a thin adapter module `src/deps.ts` that imports them, so integration is one file.
8. Optional if time remains: buy one external input during assessment through `@continuum/payments`'
   `externalInput.buy(...)` when present, and include its output as `external_intel` evidence.

## Acceptance
Agent consumes structured evidence, produces a contextual decision with rationale, invalid/unauthorised actions are
rejected by policy (tests), approved recovery completes end to end on testnet once deps land, every consequential decision is stored.
Smoke: `pnpm exec tsx packages/security-agent/scripts/smoke-decide.ts` runs decide+policy on a sample incident with the real LLM.
