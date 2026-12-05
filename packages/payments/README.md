# @continuum/payments

x402 payments on Hedera testnet for Continuum: the server gate, the payer client,
the revenue/cost ledger, mirror-node reconciliation, and autonomous purchase of
external inputs.

## Pieces

- `gate-core.ts` — the server gate used by `apps/api/src/gate.ts`. Builds payment
  requirements (price from `PRICE_*` env, asset HBAR `0.0.0`, payTo =
  `CONTINUUM_ACCOUNT_ID`), answers 402, verifies and settles through the
  facilitator, confirms on the mirror node, and only then lets the API fulfil.
  The Hedera transaction id is the payment id. `store.insertOnce` runs only after
  the facilitator has verified the payload, so a garbage payload or a
  facilitator transport error never burns a tx id. A settle the mirror node
  has not confirmed yet stays pending: a background poller keeps checking, and
  the client retries with the same header. A payment that already fulfilled a
  request gets a fresh 402 challenge, never a second fulfilment. The
  requirement match includes the request URL, so a header is bound to one route.
- `facilitator.ts` — `X402_FACILITATOR=remote` (default; Blocky402 testnet,
  `X402_FACILITATOR_URL`) or `local` (in-process, our own account pays the
  network fee). Facilitator calls are wrapped in a timeout.
- `payer.ts` — `createPaidFetch({ accountId, privateKey, maxPerRequest })`:
  fetch that answers 402 challenges by signing a Hedera transfer. The spend cap
  is enforced locally before anything is signed. Only HBAR requirements are
  accepted (the cap is in tinybars). An expense is recorded pending until the
  mirror node confirms the transfer; the amount is the signed requirement, not
  the seller's settle echo.
- `external-input.ts` — `createExternalInput().buy(purpose, request)`: discovers
  third-party x402 resources via the facilitators' bazaar endpoints, pays for one
  in HBAR, records an expense. Works against any x402 Hedera endpoint.
- `ledger.ts` — store-backed ledger, `ledgerSummary()`, and `reconcile()`, which
  re-reads every settled and pending payment on the mirror node (amount, payer,
  payee, success), upgrades a pending record once the mirror node confirms it,
  and totals our own network fees. When the mirror node returns several rows
  for one transaction id, the parent SUCCESS row is the one checked.
- `expenses.ts` — HBAR that left the business account, read from the mirror
  node (paginated, oldest first, one parent record per transaction). A debit
  to a known input seller is a paid input; the per-transaction fee share is a
  network fee, including the fee on a failed transaction and the fee on a
  payment the account itself submitted; anything else is an other outflow.
  The guardian account's fees are included, and value that left the guardian
  is an other outflow. The default window starts at the account's creation.
  (`LEDGER_EXPENSE_FROM` narrows it). The ledger summary names the window and
  whether the numbers came from the chain or from recorded entries. The read
  is cached for 60 seconds and shared with `reconcile()`. A page cap that
  still has a next link is marked truncated. `reconcile()` lists chain debits
  with no local entry as unrecorded, matching both transaction-id forms; that
  list does not fail the check, and a failed chain read is reported as such.
- `classify.ts` — the external-revenue boundary (below).

## How external revenue is decided

Revenue counts as **external** only when the payer is proven not to be ours.
`classifyCounterparty(accountId)` fails closed: any doubt means "not external".

A payer is builder-controlled (demo revenue) when ANY of these holds:

1. It is in the env set: every `*_ACCOUNT_ID` in `.env`, the `BUILDER_ACCOUNT_IDS`
   comma list, or the hardcoded known funding accounts (`KNOWN_BUILDER_ACCOUNTS`
   in `config.ts`).
2. It was marked at runtime with `markBuilderAccount(accountId, reason)` (store
   kv `builder-accounts`). This is how dynamically created accounts — for example
   a customer's freshly provisioned replacement executor — are registered the
   moment they exist.
3. Provenance: the account's first incoming HBAR transfer on the mirror node (or
   the auto-create funding transfer, for hollow accounts) came from a
   builder-controlled account. Hollow accounts created by auto-creation have no
   history under their own `account.id` filter, so their creation record is found
   via `created_timestamp` and the parent transaction batch.

Verdicts from mirror lookups are cached in the store (unverified results are not
cached, so they retry). A cached "external" verdict is re-validated against the
builder sets on every read, so a late `markBuilderAccount` on the account or its
funder flips it. `ledgerSummary()` re-checks every revenue entry marked external
and corrects the record (and the totals) when a classification changed.

The verdict is three-valued: `builder` (affirmative match to env, marks, or
builder-funded provenance), `external` (provenance found, no builder anywhere in
the funding chain; system/genesis accounts such as 0.0.2 end a chain as neutral),
and `unverified` (mirror unreachable, id unresolvable, chain deeper than 3 hops).
Only `external` counts as external revenue.

Boundary checks: `pnpm exec tsx packages/payments/scripts/check-counterparty.ts`
(real mirror node, no payments).

## Scripts (repo root)

- `scripts/demo-customer-pay.ts` — demo customer buys an assessment end to end.
- `scripts/buy-external-input.ts` — autonomous purchase of an external input.
- `scripts/reconcile-ledger.ts` — reconcile the ledger against the mirror node.
