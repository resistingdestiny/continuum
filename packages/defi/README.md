# @continuum/defi: the autonomous treasury DeFi agent

An AI agent that manages the HBAR treasury sitting in a Continuum vault on Hedera
testnet. It reads live market and security context, lets an LLM propose one action,
validates that proposal with a deterministic guard, and executes the approved swap
through the vault contract on SaucerSwap V1. Every step leaves evidence: a stored
decision record and a real, receipt-confirmed testnet transaction.

## Why this is a real DeFi agent (and not a transfer)

The action is an AMM swap executed by the vault contract through the SaucerSwap V1
router (`0.0.19264`), with HTS token association via the `0x167` precompile, quotes
from the live router, and reserves read from the live pair contracts. HBAR<->USDC and
HBAR<->SAUCE pools are read fresh on every cycle.

## How the agent decides

One cycle (`runDefiCycle` in `src/agent.ts`):

1. **Read.** Live inputs only:
   - the vault: balance, per-tx/daily limits, spent-today, freeze flag, credential
     version, router and token allowlists (`src/vault.ts`)
   - the market: pair reserves, router `getAmountsOut` quotes, integer price impact
     in bps, token holdings of the vault (`src/market.ts`)
   - Chainlink HBAR/USD (`0x59bC...92B4a`) with a staleness flag, because the testnet
     feed updates only hours apart
   - the vault's security posture (e.g. "a credential compromise just happened and
     credentials were rotated")
2. **Propose.** The LLM (OpenAI-compatible, `env.llm()`) sees that context, with token
   symbols and the USDC stable vs SAUCE volatile roles spelled out, and must answer
   one JSON object: `{ action: "swap_hbar_to_token" | "swap_token_to_hbar" | "hold",
   token, amount, rationale, confidence }`. The prompt pushes it to behave like a
   treasury, not a trading bot: hold unless the context justifies acting, de-risk into
   the stable asset after a credential incident, keep an operating HBAR float, size
   down when pools are thin or the oracle is stale. If the LLM is unreachable or
   returns garbage, the agent falls back to `hold`. The LLM never sees a private key.
3. **Validate.** The deterministic guard (`src/guard.ts`) re-checks everything the LLM
   could get wrong, with fresh on-chain data: router and token allowlists, per-tx and
   daily limits (mirroring the contract's accounting exactly), vault balance in the
   right asset, min-out from a brand new quote at 3% max slippage, price impact at
   most 5%, and amount bounds (0.5-2 HBAR for demo swaps). Any failure means no
   signer is ever touched.
4. **Execute.** Only a guard-approved swap is signed, with the vault's current
   executor key taken from Atlas's keystore (`@continuum/customer-agent`), so a
   rotated key is picked up automatically (`src/executor.ts`). The vault enforces
   the same rules again on chain: `ContinuumVaultDefi` only lets the executor call
   allowlisted routers along allowlisted token paths, always pays the output back
   to the vault, requires a non-zero min-out, and emits `DefiAction` with the real
   amounts. HBAR->token swaps consume the same tinybar per-tx/daily limits as
   payments; token->hbar swaps consume a separate per-token daily limit
   (`setTokenLimit`, token-denominated, default deny) set by the recovery
   authority, which is also the only key that can change the allowlists. The
   guardian's freeze halts swaps. A compromised executor could still accept a bad
   price by passing a low min-out; the damage is bounded by these limits.
5. **Record.** The proposal, every guard check, the execution plan and the confirmed
   `TxRef` (status read from the transaction receipt) are stored as a `decision` doc
   with `defi: true` in the shared store. After every successful swap a one-line
   audit record (decision id, vault, action, amounts, tx hash, model, input hash) is
   published to the Continuum HCS topic through `@continuum/recovery`'s publisher,
   which confirms it by receipt plus mirror node read-back.

## What it decided live (2026-12-05)

Final demo vault `0x8eea840badea6049e5161079515c22669c5356a9`
([HashScan](https://hashscan.io/testnet/contract/0x8eea840badea6049e5161079515c22669c5356a9)),
30 HBAR treasury, limits 2 HBAR per tx / 10 HBAR per day, USDC daily swap-back limit
500,000 units:

- Posture "recovering from a credential compromise": the agent de-risked 2 HBAR into
  USDC, the stable asset, keeping the HBAR float.
  [tx 0x6726f3a9...](https://hashscan.io/testnet/transaction/0x6726f3a9c64c1585ec5ea7a389eda3fd2d94eae91b0eb12b0e16bc492922b6fa)
  (mirror node: SUCCESS), audit line on the Continuum HCS topic, sequence 6
  ([hcs tx](https://hashscan.io/testnet/transaction/0.0.11743330@1796465873.387247305)).
- Posture "incident resolved, rebuild an operating float": it swapped 3000 USDC units
  back to 0.9468 HBAR through the token->hbar path (HTS approve, swap, WHBAR unwrap),
  consuming the USDC daily limit on chain.
  [tx 0xaa03d98a...](https://hashscan.io/testnet/transaction/0xaa03d98abab8c763969a7c3a139f866cbef685576772cf3a8d5e9fd9c0b39d10)
  (mirror node: SUCCESS), HCS sequence 7.
- Posture "protected" (earlier dev vault): the agent held (confidence 0.82-0.88) and
  recorded why; decision docs carry the full context hash.

## Guardrails worth noting

- The vault contract, not the agent, is the final policy check: allowlists, limits,
  freeze, and output-to-vault are all enforced on chain and revert otherwise.
- Gas on Hedera is charged at about 80% of the limit. The HBAR->token path used
  200,926 gas in production; the token->hbar path additionally pays consensus-priced
  HTS `approve` + `transferFrom`, so its limit (2.5M) was sized from mirror-node
  simulation, not the JSON-RPC estimator, which under-reports system contract calls.
- The first token->hbar attempt reverted out of gas at a 300k limit
  ([tx 0x0f724c19...](https://hashscan.io/testnet/transaction/0x0f724c195e81f10492e8d6d50bd96b17f2b77d9017d50cdd1fec50346b1125d5));
  that failure is part of the audit trail and is what motivated the direction-specific
  gas limits.

## Run it

```bash
pnpm --filter @continuum/defi typecheck
(cd packages/contracts && forge test --match-contract ContinuumVaultDefiTest)  # 23 tests

# one full live cycle (decision + guard + real swap, capped at 2 HBAR)
pnpm --filter @continuum/defi exec tsx scripts/run-defi-agent.ts --incident

# decision and guard only, no signer touched
pnpm --filter @continuum/defi exec tsx scripts/run-defi-agent.ts --dry-run

# deploy a vault: owner given as a checksummed address only; check first, then deploy to a new record
CONTINUUM_OWNER_ENV=1 pnpm --filter @continuum/contracts exec tsx script-ts/deploy-defi.ts --check-only
CONTINUUM_OWNER_ENV=1 pnpm --filter @continuum/contracts exec tsx script-ts/deploy-defi.ts --out deployments/<name>.json
```

The vault address comes from `DEFI_VAULT_ADDRESS`, else
`packages/contracts/deployments/hedera-testnet-defi.json`.

## For the recovery flow

`runTreasuryCycle({ agentId, postureStatus, postureSummary, emit? })` is the single
entry point the security agent calls right after a rotation (postureStatus
"recovering"). It emits `defi.read-market`, `defi.decide`, `defi.guard` and
`defi.execute` timeline events through the shared `EmitFn` and resolves to
`{ decision, txRef?, hcs? }`.
