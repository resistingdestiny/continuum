# @continuum/contracts

`ContinuumVault`: treasury for one autonomous agent on Hedera testnet (EVM, chainId 296),
plus a typed viem client and deploy/fund/smoke/state scripts.

## Roles and powers

| Role | Can do | Can never do |
|---|---|---|
| recovery authority (cold owner key) | everything: freeze, revoke, rotate, unfreeze, set guardian / recovery / limits / allowlist, sweep | nothing |
| guardian (Continuum security key) | freeze, revokeExecutor, rotateExecutor | move funds, change limits, change allowlist, change roles, unfreeze |
| executor (agent hot key) | pay allowlisted recipients within per-tx and daily limits, while not frozen | anything else |

## Security properties

- Guardian-compromise bound: a compromised guardian can rotate the executor to an
  attacker-controlled key, but that executor can still only move funds to allowlisted
  recipients, at most `perTxLimit` per payment and `dailyLimit` per UTC day window. The
  recovery authority (cold key) can freeze, rotate back to a fresh executor, and sweep the
  treasury at any time, bounding the damage of a guardian compromise to one day of
  allowlisted payments.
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

## Known limitation: fixed UTC day window

The daily limit uses a fixed UTC day (`block.timestamp / 1 days`), not a rolling 24h
window. Up to 2x `dailyLimit` can leave the vault across a midnight boundary (`dailyLimit`
just before, `dailyLimit` just after). This is deliberate: the fixed window is simple,
cheap, and easy to audit.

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
