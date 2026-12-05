# Workstream 4: x402 payments and agent economics (branch ws/payments)

You own `packages/payments/**`, `apps/api/src/gate.ts`, `apps/api/src/ledger.ts`, and the price/asset parts of
`apps/api/src/manifest.ts`.

Facts (see `docs/research/x402-defi.md`): use official x402 v2 packages `@x402/core`, `@x402/hedera`, `@x402/express`,
`@x402/fetch` (^2.33). Network `hedera:testnet`, scheme `exact`, `ExactHederaScheme` from `@x402/hedera/exact/{client,server}`.
Asset `0.0.0` = HBAR in tinybars. Client builds a TransferTransaction whose tx id belongs to the facilitator fee payer,
signs its part, sends base64 in `PAYMENT-SIGNATURE`; server verifies then settles via the facilitator; tx id returns in
`PAYMENT-RESPONSE`. Facilitators: Blocky402 testnet `https://api.testnet.blocky402.com` (fee payer 0.0.7162784) and
`https://x402.org/facilitator`. In 2.3x a buyer must opt into HBAR via `.setSpendControls({ allowedAssets: [...] })`.
`@x402/hedera` pins `@hiero-ledger/sdk` 2.90.1: never install a second SDK copy.
Working reference code from an earlier project (Hedera x402 server gate, in-process "local facilitator" using our own
operator as fee payer, payer client) is at `~/w/reference/creance-x402/` (outside the repo; adapt, don't copy names).
A Blocky402 outage once left settles hanging 30s: support `X402_FACILITATOR=remote|local` (local = in-process facilitator
paying fees from `CONTINUUM_ACCOUNT_ID`), default remote with a settle timeout, and register the local facilitator on the
concrete network `hedera:testnet` (never `hedera:*`, or `extra.feePayer` is missing).

## Build
1. `apps/api/src/gate.ts` `paymentGate(serviceType)`: real x402 gate for `POST /api/assessments` (PRICE_ASSESSMENT),
   `POST /api/recovery-exercises` (PRICE_RECOVERY), `GET /api/attestations/:id/verify` (PRICE_VERIFY), `payTo` =
   `CONTINUUM_ACCOUNT_ID`. Fulfil ONLY after settlement succeeded and was confirmed (receipt or mirror node). On success
   set `res.locals.paymentId` and write a `PaymentRecord` (`direction: "revenue"`). Idempotency + replay protection:
   the Hedera tx id is the payment id, stored with `store.insertOnce("payment", ...)`; a reused payment payload must not
   fulfil twice. Unsupported network/asset/amount → reject.
2. `packages/payments/src`: export `createPaidFetch({ accountId, privateKey, maxPerRequest })` implementing `PaidFetch`
   (customer side, spend cap enforced locally), `ledger`, `ledgerSummary()` returning `LedgerSummary`, and `reconcile()`
   which re-checks every settled record's tx on the mirror node (amount, payer, payee, success) and Continuum's own
   network fees (mirror node `GET /api/v1/transactions?account.id=<continuum>` fee totals; include guardian account fees).
   `externalCounterparty` is false when the payer is any builder-controlled account (all `*_ACCOUNT_ID` in `.env`);
   label demo revenue clearly.
3. **Autonomous purchase of a genuine input** (`externalInput.buy`): Continuum pays for something it uses. First look for
   real third-party x402 resources on `hedera:testnet` via the facilitators' discovery endpoints (x402 "bazaar"
   `/discovery/resources` on Blocky402 and x402.org) and pick one that is useful (threat intel, inference, price data).
   Use it in the assessment path and record an `expense`. If none exists on testnet, report that clearly with what you
   checked, and implement `buy` generically so it works against any x402 Hedera endpoint.
4. `scripts/demo-customer-pay.ts`: the demo customer (`DEMO_CUSTOMER_*`) discovers prices at `/api/services`, calls
   `POST /api/assessments` with `{ agentId: "atlas" }`, receives 402, pays, gets 202 + job id. Print HashScan link.
   Run it against a locally started API (`pnpm --filter @continuum/api start`; the security agent may still be a stub,
   that's fine: payment + 202 is what you prove).
5. `docs/INTEGRATION.md`: how another hackathon team's agent buys an assessment in under 5 minutes (TS snippet with
   `@x402/fetch`, curl to see the 402, what they get back). This is how we earn external revenue: make it excellent.

## Acceptance
402 challenge returned; genuine Hedera testnet payment completed; verified before fulfilment; replay rejected;
ledger reconciles against mirror node; demo vs external revenue distinguished; autonomous purchase done or clearly
reported as blocked with evidence.
