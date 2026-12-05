# Workstream 5: compromise exercises, Atlas, independent verifier, attestations, HCS (branch ws/recovery)

You own `packages/recovery/**` and `packages/customer-agent/**`.

## A. Atlas, the protected demo agent (`packages/customer-agent`)
Export `atlas` implementing `CustomerAgent` from `@continuum/shared`. Atlas holds its OWN keys; Continuum never sees them.
- Keystore: `data/keystore/atlas.json` (git-ignored, mode 600) storing executor keys by address with status
  (active/retired/leaked). Bootstrap from `ATLAS_EXECUTOR_KEY`. Never log or return private keys.
- `provisionReplacementExecutor()`: generate a new ECDSA key locally, fund its EVM alias with 3 HBAR from
  `ATLAS_RECOVERY_ACCOUNT_ID` (Hedera TransferTransaction to the EVM address auto-creates a hollow account; it completes
  on first signed tx), wait for mirror node to show it, return `{ address, fundingTx }`.
- `simulateAttackerWithdrawal(addr)`: using the leaked key, call vault `pay` to a NON-allowlisted address with
  `forceSend` so a real reverted tx lands on chain. Return its `TxRef` (status "reverted").
- `attemptWithRetiredKey(addr)`: old key calls `pay` to an allowlisted payee (forceSend), expected revert `NotExecutor`.
- `performPermittedPayment(amount)`: current key pays `ATLAS_PAYEE_ADDRESS`.
- Use the executor client from `@continuum/contracts` (`createExecutorClient`) once it lands on origin/main; until then
  write against `ExecutorVaultClient` and keep the import in one adapter file.
- Leak report generator for exercises: `leakReport(addr)` → `EvidenceItem` (kind `leak_report`, source
  `"continuum-exercise-harness"`, clearly marked as a controlled exercise).

## B. Independent verifier (`packages/recovery/src/verify.ts`)
Export `recoveryVerifier` implementing `RecoveryVerifier`. It must NOT trust the security agent: re-read everything
itself with its own viem client and mirror node calls:
- vault `executor()` == replacement, `isRevoked(previous)` == true, `credentialVersion` advanced
- rejected old-authority tx: mirror node `GET /api/v1/contracts/results/{hash}` shows failure and `from` == previous
- permitted tx: success, `from` == replacement, Payment event to an allowlisted recipient
- treasury: balanceBefore - permittedOutflows == balanceAfter (executors pay gas, so this should be exact; explain any diff)
- identity continuity: read ENS directly (viem `getEnsText` on Sepolia, independent of `@continuum/identity`): same name,
  `continuum.execution` == replacement, version matches
- rotation tx emitted `ExecutorRotated(previous, replacement, ...)`

## C. Attestations (`packages/recovery/src/attest.ts`)
Export `attestationService` implementing `AttestationService`:
- `issue(draft)`: fill `issuer` (Continuum ENS name + attester address + Continuum Hedera account), compute
  `evidenceHash = sha256(canonicalJson(attestation without signature/hcsReference/evidenceHash))`, sign the hash with
  `CONTINUUM_ATTESTER_PK` (EIP-191 `signMessage`), submit to HCS topic `CONTINUUM_HCS_TOPIC_ID` a compact JSON
  `{ v:1, type:"continuum.recovery-attestation", attestationId, agent, scenario, result, evidenceHash, signature, txs:{...ids} }`
  (well under 1024 bytes) with `CONTINUUM_ACCOUNT_*` as payer, read back sequence number + consensus timestamp from the
  receipt/mirror node, store the attestation doc. `limitations` must state: controlled testnet exercise of one scenario,
  configuration as of issuance, not a general security certification, LLM-assisted decision bounded by deterministic policy, etc.
  `expiresAt` = issuedAt + 30 days.
- `verify(att)`: recompute hash, recover signer == attester, fetch the HCS message from mirror node
  (`/api/v1/topics/{id}/messages/{seq}`, base64 decode) and compare hash + signature, check every TxRef on the mirror
  node (success/revert as claimed), check expiry. Return `AttestationVerification` with each check.
- `scripts/create-topic.ts`: creates the HCS topic (submit key = Continuum account key), prints the topic id.

## D. Smoke
`scripts/smoke-hcs.ts` publishes one test message and reads it back. Then, once the vault is deployed, a standalone
`scripts/exercise.ts` that runs leak → attacker attempt → (manual guardian rotate with `CONTINUUM_GUARDIAN_KEY`) →
retired-key attempt → permitted payment → verify, printing all links. Keep under 10 HBAR per run.

## Acceptance
Old authority demonstrably invalidated; replacement performs a permitted action; treasury reconciles; identity
continuity verified (once ENS is live); duration measured; attestation contains verifiable references and verifies.
