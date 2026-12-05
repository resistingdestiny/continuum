# @continuum/contracts

`ContinuumVault`: treasury for one autonomous agent on Hedera testnet (EVM, chainId 296),
plus a typed viem client and deploy/fund/smoke/state scripts.

## Roles and powers

| Role | Can do | Can never do |
|---|---|---|
| recovery authority (cold owner key) | everything: freeze, revoke, rotate (immediate), cancel a pending executor, set the activation delay, unfreeze, set guardian / recovery / limits / allowlist, sweep | nothing |
| guardian (Continuum security key) | freeze, revokeExecutor, rotateExecutor (unless the delay is zero, the new key can spend only after it is activated) | move funds directly, change limits, change allowlist, change roles, lift a freeze the owner set |
| anyone | activatePendingExecutor once its activation time has come | anything else |
| executor (agent hot key) | pay allowlisted recipients within per-tx and daily limits, while not frozen | anything else |

## Security properties

- Guardian-compromise bound: a compromised guardian can rotate the executor to an
  attacker-controlled key, but that executor can still only move funds to allowlisted
  recipients, at most `perTxLimit` per payment and `dailyLimit` in any 24 hour interval. The
  recovery authority (cold key) can freeze, rotate back to a fresh executor, and sweep the
  treasury at any time, bounding the damage of a guardian compromise to `dailyLimit`
  of allowlisted payments per 24 hours.
- Guardian rotations wait: a guardian `rotateExecutor` revokes the old key and bumps
  `credentialVersion` at once, but the new key only becomes `pendingExecutor`. The vault
  has no executor (nobody can pay or swap) until `activatePendingExecutor` is called at or
  after `activationTime` (`executorActivationDelay`, default 10 minutes, at most 1 day, set
  by the recovery authority; zero makes guardian rotations instant). Until activation the
  recovery authority can `cancelPendingExecutor` (the key is revoked for good). The guardian
  cannot rotate again while a key is pending; its `revokeExecutor` revokes the pending key,
  and so does a new guardian accepting its nomination. A recovery-authority rotation is never delayed and
  overrides a pending key. A freeze set during the window still holds after activation.
  Nobody can rotate the executor onto a pending guardian or recovery-authority nominee, so the
  guardian cannot stop a nominee from accepting.
- Freeze attribution: a freeze set by the recovery authority (`frozenByRecovery`) can only
  be lifted by the recovery authority. A guardian cannot lift it, including via
  `rotateExecutor`. A guardian freeze set on top of a recovery freeze does not downgrade
  the attribution.
- Revoked executors can never return: `rotateExecutor` rejects the zero address, the
  current executor, the guardian, the recovery authority, and any previously revoked key.
- Guardian and recovery-authority changes are two-step. `setGuardian` and
  `setRecoveryAuthority` only nominate; the nominee must call `acceptGuardian` or
  `acceptRecoveryAuthority`. Passing the zero address cancels a pending nomination
  and does not change the active role.

## Rolling 24 hour window

`dailyLimit`, and each `tokenDailyLimit` in `ContinuumVaultDefi`, cap the outflow in any
24 hour interval, not per UTC day. Spending the full limit just before midnight and again
just after it is refused.

Accounting uses clock-hour buckets (`block.timestamp / 1 hours`), see
`src/RollingWindow.sol`. Spend made during hour `h` stays counted until the first second
of hour `h + 25`. A payment therefore counts for more than 24 hours and at most 25 hours:
24 hours and 1 second if it was made in the last second of an hour, exactly 25 hours if it
was made in the first second. The rounding only holds spend longer, so the sum of payments
in any 24 hour interval is at most the limit. `spentToday()` and `currentTokenSpent(token)`
return what is counted now, so `spentToday() + amount <= dailyLimit` is still the exact
daily-limit check for a payment (perTxLimit, freeze and allowlist apply as before).

Gas is bounded: each payment reads at most 24 hourly buckets and writes one. Measured in
`test/RollingWindow.t.sol`: a payment after a 24 hour gap with every bucket in use took about
129k gas in the test (`test_PayGasBounded`), against about 65k for a payment in the same hour
as the previous one. The highest case is the same gap when the bucket slot written is used
for the first time (a fresh storage slot): about 146k (`test_PayGasBoundedFreshSlot`).

## Development

```
forge build
forge test
pnpm --filter @continuum/contracts typecheck
```

OpenZeppelin v5.1.0 is vendored under `lib/` (installed with `forge install --no-git`).

## Testnet scripts

```
pnpm --filter @continuum/contracts exec tsx script-ts/deploy.ts   # deploy, writes deployments/hedera-testnet.json
pnpm --filter @continuum/contracts exec tsx script-ts/fund.ts     # fund 40 HBAR from recovery authority
pnpm --filter @continuum/contracts exec tsx script-ts/smoke.ts    # permitted pay + on-chain reverted pay
pnpm --filter @continuum/contracts exec tsx script-ts/state.ts 0xVaultAddress
```

`ts/index.ts` exports the typed client: `vaultAbi`, `loadDeployment()`, `readVaultState()`,
`createGuardianClient(pkHex)`, `createExecutorClient(pkHex)` (with `{ forceSend: true }` on
`pay` to produce a real reverted transaction on chain). All writes return a `TxRef` with
receipt status, HashScan URL, and mirror-node consensus timestamp plus decoded revert
reason on failure.
