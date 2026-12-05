# Working in this repo (all agents)

Read `docs/ARCHITECTURE.md` first. Hackathon deadline: 2026-12-06 14:00 UTC (internal).
Optimise for a working end-to-end demo on **real testnet transactions**. No mocked tx hashes,
no simulated payment confirmations, no hard-coded results in anything the demo shows.

## Rules

- Stay inside your owned paths (see ARCHITECTURE.md table). Need a change in `packages/shared`
  or someone else's package? Write it in your final report under "Requests", or add it as a
  clearly marked TODO; do not edit it yourself. Exception: adding your own package's deps.
- Shared types: import from `@continuum/shared`. Do not redefine schemas.
- TypeScript ESM, run with `tsx` (no build step). Packages export `./src/index.ts`.
- Money: integer base units as `bigint` in code, decimal strings in JSON. HBAR amounts in the
  vault are tinybars. Never floats.
- Secrets: only from the root `.env` via `env.req("NAME")` in `@continuum/shared`. Never print,
  log, commit, or send a private key to an LLM or HCS. Never ask a customer for a private key.
- Every on-chain action must be confirmed via receipt or mirror node before reporting success,
  and returned as a `TxRef` with an explorer URL.
- Testnets only: Hedera testnet (chainId 296) and Sepolia. Reject anything else.
- Light checks only while building: `pnpm --filter <pkg> typecheck`, `forge build/test` for
  contracts, one smoke script against testnet. No giant test suites, no `next build` loops.
- Testnet HBAR is limited: keep each smoke run under ~5 HBAR unless your brief says otherwise.
- Public repo: no personal names, no chat or brief references, no local machine paths in tracked files.
- Commit messages: one short line, `area: what changed` in plain words (e.g. `contracts: limit checks`, `web: dashboard layout`, `payments: tests`). Never include review finding IDs, descriptions of weaknesses or attacks, key/account/tx details, or mentions of agents, briefs or chats. Keep committing often.
- No finding IDs, review references or descriptions of weaknesses in code, comments, docs or commit messages. Security rules in code stay; describe what they enforce, not what they defend against. Review notes live in a separate private notes repository, never in this repo.
- Push your branch when you finish a working slice.
- Update `BUILD_STATUS.md` only in your own row (status / blocker / branch).

## Final report format (when you stop)

```
DONE: what works (with tx links / commands to reproduce)
NOT DONE: what is missing
REQUESTS: changes you need from other owners or the lead
BLOCKERS: anything needing credentials/funds/humans
```
