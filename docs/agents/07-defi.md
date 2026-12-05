# Workstream 7: autonomous DeFi treasury action on Hedera testnet (branch ws/defi)

You own `packages/defi/**` and NEW files `packages/contracts/src/ContinuumVaultDefi.sol`,
`packages/contracts/test/ContinuumVaultDefi.t.sol`, `packages/contracts/script-ts/deploy-defi.ts`.
Do not edit `ContinuumVault.sol` (owned by the contracts agent); extend it.

Prize: "Smartest DeFi Agent": an AI agent that decides on and executes at least one genuine DeFi action on Hedera,
judged on how smart and useful the decision is, with guardrails and an HCS audit trail as bonus. A plain transfer or a
key rotation does NOT count.

Facts (verified, `docs/research/x402-defi.md`): SaucerSwap V1 router 0.0.19264 (`0x0000000000000000000000000000000000004b40`),
`swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline)`, path `[WHBAR token
0x0000000000000000000000000000000000003aD2, tokenOut]`. HBAR/SAUCE pool deep; HBAR/USDC V1 pool tiny (2.6 USDC),
V2 pools have liquidity (see doc). Recipient must be associated with the output token: from a contract call HTS precompile
`0x167.associateToken(address(this), token)` (returns 22). Hedera charges ~80% of gas limit; use ~300k for a swap,
~1M for association. Chainlink HBAR/USD on testnet `0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a` (8 decimals, updates
hours apart). Inside contracts value is tinybars; over JSON-RPC it is weibars.

## Build
1. Wait for the contracts agent's first `ContinuumVault.sol` on `origin/main` or `origin/ws/contracts`
   (`git fetch origin && git merge origin/ws/contracts` is fine for you). Meanwhile do steps 3-4.
2. `ContinuumVaultDefi is ContinuumVault`: recovery authority allowlists routers and tokens; recovery authority (or executor)
   calls `associateToken(token)`; executor calls `swapExactHbarForTokens(router, amountIn, minOut, path, deadline)` and
   `swapExactTokensForHbar(...)`: router + tokens must be allowlisted, output `to` is always the vault, amountIn consumed
   against the same per-tx/daily limits via `_consumeLimits`, not frozen, nonReentrant, emits `DefiAction`.
   Guardian can still freeze it. Forge tests for the guardrails (fork tests optional; a mock router is fine).
3. `packages/defi/src`: market reader (reserves via pair `getReserves`, quotes via router `getAmountsOut`, price impact,
   Chainlink HBAR/USD with staleness), and a **decision agent** that uses the LLM (`env.llm()`, OpenAI-compatible) with
   live context: treasury composition, the vault's security posture (e.g. after a credential incident, de-risk: hold more
   of the treasury in a stable asset, or keep an operating float), price/impact/slippage, limits. LLM proposes
   `{ action: "swap_hbar_to_token" | "swap_token_to_hbar" | "hold", amount, rationale, confidence }`; deterministic guard
   checks limits, min-out from a fresh quote with max slippage, allowlist, max price impact, then executes through the
   vault with the CURRENT executor key (taken from Atlas's keystore via `@continuum/customer-agent` once available;
   until then `ATLAS_EXECUTOR_KEY`). Record the decision (store doc kind `decision` with a `defi` flag, or a new `kv`
   doc) and publish a short audit line to HCS if `@continuum/recovery` exposes a publisher (otherwise leave a TODO).
4. `scripts/run-defi-agent.ts`: one full cycle on testnet against the deployed DeFi vault: read market + treasury,
   decide, validate, execute, print HashScan links. Keep swaps tiny (<= 2 HBAR).
5. `packages/defi/README.md`: how the agent decides (judges read this).

## Acceptance
Agent evaluates live conditions, selects and executes a genuine swap through the vault on Hedera testnet, limits and
permissions still enforced, decision + tx evidence stored. If it can't be made reliable, report precisely why;
do not jeopardise other workstreams.
