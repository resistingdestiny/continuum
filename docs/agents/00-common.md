# Common brief for every Continuum implementation agent

You are one of several coding agents building **Continuum** in parallel for an ETHGlobal hackathon
(Agentic Markets). Continuum is an autonomous security agent that other AI agents hire: it protects
an agent's treasury (vault contract on Hedera testnet), keeps its persistent identity (ENS on Sepolia),
and replaces compromised execution keys, then proves the recovery with an attestation on Hedera
Consensus Service. It sells these services over x402 and keeps a revenue/cost ledger.

Hard deadline: working code merged by **2026-12-06 10:00 UTC**. Work fast. Ship working slices.

## Read first (5 minutes, no more)
- `AGENTS.md` (rules), `docs/ARCHITECTURE.md` (components, owners, key separation, demo flow, API)
- `packages/shared/src/schemas.ts`, `interfaces.ts`, `networks.ts`, `store.ts`, `config.ts`, `ens-records.ts`
- `docs/research/x402-defi.md` (verified Hedera/x402/DeFi facts) and `docs/research/prizes-ens.md` (ENSv2 + prize rules)

## Environment
- You are in your own git worktree on branch `ws/<name>`. Commit small and often (judges penalise
  giant single commits).
  Commit messages: one short line, `area: what changed` in plain words (e.g. `contracts: limit checks`, `web: dashboard layout`, `payments: tests`). Never include review finding IDs, descriptions of weaknesses or attacks, key/account/tx details, or mentions of agents, briefs or chats. Keep committing often. Push with `git push -u origin HEAD` after each working slice.
- No finding IDs, review references or descriptions of weaknesses in code, comments, docs or commit messages. Security rules in code stay; describe what they enforce, not what they defend against. Review notes live in a separate private notes repository, never in this repo.
- To pick up others' merged work: `git fetch origin && git merge origin/main` (do this at least hourly).
- Install deps: `pnpm install` from the worktree root (store is warm, fast). Add deps only to your own package.
- Run TS with `pnpm exec tsx <file>`. Type-check your package: `pnpm --filter <pkg> typecheck`.
- Foundry is at `~/.foundry/bin` (`forge`, `cast`).
- Secrets: the root `.env` (symlink to a shared file the lead fills in). Read via `env.req("NAME")`
  from `@continuum/shared`. If a variable you need is still empty, build and unit-check your code,
  then re-check `.env` later. NEVER print secrets, commit them, put them in prompts/LLM calls or HCS.
- Hedera SDK: use `@hiero-ledger/sdk` 2.90.1 only (same copy `@x402/hedera` uses). ECDSA keys everywhere.
- Hedera JSON-RPC: https://testnet.hashio.io/api (chainId 296). Mirror node: https://testnet.mirrornode.hedera.com.
  Over JSON-RPC `value` is weibars (1e18 = 1 HBAR); inside contracts it is tinybars (1e8 = 1 HBAR).
  Hedera charges ~80% of the gas limit, so set explicit realistic gas limits.
- viem has `hederaTestnet` and `sepolia` chains built in.
- Testnet HBAR is limited and shared: keep each of your smoke runs under ~5 HBAR.
- If you are blocked on something only a human can provide, write it in your report and in your row
  of `BUILD_STATUS.md`, then continue with everything else.

## Quality bar
- Real testnet transactions only in anything the demo shows. No mocked hashes or fake confirmations.
- Light checks while building (typecheck, one smoke script). Thorough tests only for security
  boundaries you own (permissions, revocation, payment verification, secret handling).
- No em dashes or en dashes in any user-facing copy or docs. Plain, human wording.
- Public repo: no personal names, no references to chats/briefs/operators, no local machine paths.

## When you finish (or run out of useful work)
Commit, push, then print the final report described in `AGENTS.md`
(DONE / NOT DONE / REQUESTS / BLOCKERS), with tx links and exact commands to reproduce.
