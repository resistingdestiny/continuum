# Workstream 1: Hedera vault contract, deploy, TS client (branch ws/contracts)

You own `packages/contracts/**` only.

## Build
1. Foundry project in `packages/contracts` (`foundry.toml`, `src/`, `test/`, `script/`). Solidity ^0.8.24,
   OpenZeppelin (`forge install OpenZeppelin/openzeppelin-contracts --no-git` or vendored lib; ReentrancyGuard).
   No upgradeability, no proxies.
2. `src/ContinuumVault.sol` implementing `src/IContinuumVault.sol` EXACTLY (it is the agreed interface;
   if you must change it, explain why in your report). Constructor:
   `(address recoveryAuthority, address guardian, address executor, uint256 perTxLimit, uint256 dailyLimit, address[] allowedRecipients)`.
   - executor `pay`: not frozen, recipient allowlisted, amount <= perTxLimit, spentToday+amount <= dailyLimit
     (UTC day window: `block.timestamp / 1 days`), nonReentrant, emits Payment.
   - guardian or recoveryAuthority: `freeze`, `revokeExecutor` (sets executor to zero, marks revoked, bumps nothing),
     `rotateExecutor(replacement)` (marks old revoked, sets new, `credentialVersion++`, unfreezes, emits ExecutorRotated).
     Replacement must not be zero/current/guardian/recoveryAuthority/previously revoked.
   - recoveryAuthority only: unfreeze, setGuardian, setRecoveryAuthority, setLimits, setRecipientAllowed, sweep.
   - guardian can NEVER move funds, change limits, change allowlist or change roles.
   - `receive()` emits Deposit. Amounts are tinybars.
   - Make the building blocks reusable for a DeFi extension written by another agent in a SEPARATE file
     (`ContinuumVaultDefi is ContinuumVault`): expose `internal` helpers `_requireExecutorActive()` (executor
     + not frozen) and `_consumeLimits(uint256 amount)` (per-tx + daily accounting), mark them `virtual` if useful.
     Push this first version within ~45 minutes so the DeFi agent can build on it.
3. `test/ContinuumVault.t.sol`: this is a security boundary, test it properly: permitted pay works; non-allowlisted,
   over per-tx, over daily, frozen, non-executor all revert; guardian cannot sweep/setLimits/setRecipientAllowed/
   setGuardian; revoked executor cannot pay; rotated replacement can pay; rotate to revoked/zero/guardian reverts;
   recovery authority can sweep; daily window resets next day; events emitted. Add a small fuzz test on limits.
4. Deploy to Hedera testnet: a TS deploy script (viem + compiled artifact from `out/`, or `forge create`/`forge script`
   with `--legacy` if that works on hashio; pick whatever works first) at `packages/contracts/script-ts/deploy.ts`.
   It reads `DEPLOYER_KEY`, roles from env (`ATLAS_RECOVERY_KEY` → address, `CONTINUUM_GUARDIAN_KEY` → address,
   `ATLAS_EXECUTOR_KEY` → address), limits per-tx 2 HBAR / daily 10 HBAR (tinybars), allowlist
   `[ATLAS_PAYEE_ADDRESS]`. Writes `packages/contracts/deployments/hedera-testnet.json`
   `{ vault, deployTx, deployedAt, constructorArgs, abiHash }`. Then a `fund.ts` that sends 40 HBAR from the recovery
   authority to the vault. Print HashScan links. Verify on HashScan/Sourcify if quick (optional).
   ECDSA private keys in `.env` are hex; EVM address = `privateKeyToAccount(pk).address`.
5. `packages/contracts/ts/index.ts` (typed viem client), implementing `GuardianVaultClient` and
   `ExecutorVaultClient` from `@continuum/shared`:
   - `vaultAbi` (as const), `loadDeployment()`, `readVaultState(vault)` → `VaultState`
     (balance via `getBalance` converted to tinybars: weibars / 1e10).
   - `createGuardianClient(pkHex)`, `createExecutorClient(pkHex)`.
   - Every write returns a `TxRef` with status from the receipt, Hedera explorer URL (`hashscanTxUrl(hash)`),
     and, from the mirror node `GET /api/v1/contracts/results/{hash}`, the consensus timestamp and
     `error_message` when reverted.
   - IMPORTANT: support `{ forceSend: true }` on executor `pay` that skips simulation and sends with an explicit
     gas limit, so a forbidden call produces a REAL reverted transaction on chain (evidence for the demo),
     returned as `status: "reverted"` instead of throwing.
6. Smoke script `script-ts/smoke.ts`: permitted pay (0.1 HBAR to payee) succeeds; executor pay to a random address
   reverts on chain (forceSend). Print both links. Keep under 3 HBAR.

## Acceptance
Vault deployed on testnet; permitted pay works; unauthorised withdrawal rejected on chain; revoked executor cannot
act; replacement works (prove with forge tests; the live rotation happens in the integrated demo); recovery
authority independent of executor and guardian. Report the vault address and tx links.
