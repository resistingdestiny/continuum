# Workstream 6: frontend, developer experience (branch ws/web)

You own `apps/web/**` only.

## Build
Next.js (App Router, TypeScript, Tailwind) in `apps/web`, package name `@continuum/web`, `dev` on port 3790.
All data from the Continuum API (`apps/api`, default `http://127.0.0.1:8790`) through a Next rewrite of `/api/*`
to `API_ORIGIN` (env, default that URL), so the deployed site is single-origin. Types from `@continuum/shared`
(add it to `transpilePackages`). Poll every 2-3 s where live.

Pages:
1. `/` landing: one-line pitch "The security layer for the autonomous agent economy", what it does in three short
   steps (identity, treasury, replaceable execution), live numbers pulled from the API (agents protected, recoveries
   verified, revenue), CTA to the dashboard and to the integration guide. Show the ENS name (from `/api/services`).
2. `/dashboard`: protected agents (from `/api/agents`): ENS name, status badge, treasury balance (HBAR), active
   executor, revoked executors (from job history/attestations), credential version, guardian; latest posture findings.
   Recovery timeline for the latest job (`/api/jobs`, `/api/jobs/:id`): vertical stepper, each step with status and a
   link to its transaction (HashScan or Sepolia Etherscan via `txRef.url`). A "Run live recovery exercise" button
   that POSTs to `/api/demo/run-exercise` (the lead adds this route; it is rate-limited server side) and then follows
   the returned job id live.
3. `/attestations` and `/attestations/[id]`: attestation explorer: scenario, result, checks, evidence hash, signer,
   HCS topic/sequence link, all tx links, limitations shown prominently, a "Verify" button calling the verify endpoint.
4. `/economics`: revenue vs expenses from `/api/ledger`: external vs demo revenue clearly separated, paid inputs,
   network fees, every entry linking to HashScan. No hard-coded numbers anywhere.
5. `/docs`: developer onboarding: discover via ENS, the 402 flow, prices from `/api/services`, code snippet.
   (The payments agent writes `docs/INTEGRATION.md`; render a version of it or link it.)

Clear loading, empty and error states on every panel (the API may be partly unimplemented while you build: show
"not available yet", never fake data). For local development seed realistic docs into a dev SQLite DB with a script
(`apps/web/scripts/seed-dev.ts` using `store` from `@continuum/shared` with `CONTINUUM_DB=data/dev.db`), never ship
fixtures in the bundle.

## Design
Polished and restrained: dark-on-light or deep navy, one accent colour (not orange/beige), system sans or Inter,
no serif display headings, generous spacing, monospace for addresses/hashes with copy buttons, truncated middle
(`0x1234…abcd`). Status colours: protected green, at risk amber, compromised red, recovering blue.
Copy: short, plain, human. No em/en dashes. No exclamation marks. No made-up stats.

## Acceptance
`pnpm --filter @continuum/web dev` renders all pages against the real API; every number and link comes from the
API; loading/failure states present. Run a production build ONCE near the end to make sure it compiles.
