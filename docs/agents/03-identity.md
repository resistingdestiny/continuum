# Workstream 3: ENS identity on Sepolia, ENSv2 (branch ws/identity)

You own `packages/identity/**` and `packages/shared/src/ens-records.ts` (record key constants).

Facts (verified 2026-12-05, see `docs/research/prizes-ens.md`): ENSv2 is live on Sepolia and the v1 registrar no longer
registers. ETHRegistrar `0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3`, Universal Resolver
`0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`, MockUSDC `0x240b0316Df57887DBBE58b586508b19e633a14aa` (free mint),
registration paid in MockUSDC (8 USDC/yr for 5+ chars), commit, wait 60s, reveal. Each owner deploys a resolver via
the VerifiableFactory. ENS CLI (github.com/ensdomains/ens-cli) produces unsigned txs; sign them with viem. Read with
viem >= 2.35 `getEnsText` / `getEnsAddress`. Sepolia gas is tiny; total budget per name < 0.001 ETH.
ENS prize asks: obvious identity/discoverability value, names resolve on Sepolia, no hard-coded values, live demo,
and they explicitly like **a subname fleet, per-record edit rights delegated to agents, ENSIP-25/26/28/31 records**.

## Keys (in `.env`, all Sepolia)
- `ENS_FUNDER_PK` will be funded with Sepolia ETH by a human (requested; may take a while). Write `scripts/fund.ts`
  that distributes small amounts to the controller/operator keys once funded. Poll balance, don't block on it.
- `CONTINUUM_ENS_CONTROLLER_PK`: owns Continuum's name. `CONTINUUM_ENS_OPERATOR_PK`: Continuum's hot ENS key that may
  only edit execution-related records on protected agents' names (delegated). `ATLAS_ENS_CONTROLLER_PK`: owns Atlas's identity.
  Never use a Hedera execution key for ENS.

## Build
1. Read ENSv2 docs + ENSIP-25/26/28/31 quickly, decide the name layout. Preferred: register one parent name for
   Continuum (check availability, e.g. `continuum-security.eth` or `continuumsec.eth`, 5+ chars) and issue subnames for
   protected agents (`atlas.<parent>.eth`) owned by `ATLAS_ENS_CONTROLLER`, if ENSv2 subname ownership lets the subname
   owner be a different account; otherwise register Atlas a separate name. Record the decision in `packages/identity/README.md`.
2. Scripts (`packages/identity/scripts/*.ts`, idempotent, print Sepolia Etherscan links): mint MockUSDC, register names,
   deploy resolvers, set records:
   - Continuum: `description`, `url`, ENSIP-26 `agent-endpoint[web]` = `<PUBLIC_API_BASE>/api/services`,
     `agent-context`, ETH address, Hedera testnet address (coinType `evmCoinType(296)`) = Continuum business account EVM
     address, ENSIP-31 `payment-preference` (data record via `setData`; encodings in research doc), attestation signer.
   - Atlas: `continuum.treasury` (vault), `continuum.execution` (executor), `continuum.credential-version`,
     `continuum.guardian`, `continuum.status`, `continuum.attestation`, ENSIP-26 endpoint, Hedera coinType address = executor.
   - Delegation: grant Continuum's ENS operator edit rights on Atlas's execution records ONLY (per-record roles if the
     ENSv2 resolver supports them, else resolver-level delegate). Document exactly what the operator can and cannot change.
   Update `ens-records.ts` keys to match the ENSIPs where they define keys; keep app keys namespaced `continuum.*`.
3. `src/index.ts` exports `identity` implementing `IdentityService` (live reads only, never fixtures):
   `resolve`, `discoverService` (ENS → endpoint → fetch manifest → validate with `ServiceManifest` zod),
   `setExecutionRecords` (signed by `CONTINUUM_ENS_OPERATOR_PK`, returns a confirmed `TxRef` on sepolia),
   `verifyContinuity` (name unchanged, owner/controller unchanged, execution record equals expected, version equals expected).
4. Smoke: `scripts/smoke.ts` resolves both names and prints records; a dry-run of `setExecutionRecords` against Atlas.
5. Optional (only if everything above works): ENSIP-25 `agent-registration[...]` if an ERC-8004 registry exists on Sepolia.

## Acceptance
Real names resolve on Sepolia; a customer agent discovers Continuum via ENS; execution record changes after recovery
while the name stays the same; demo reads live data. Report names, resolver addresses, tx links.
If Sepolia ETH has not arrived, finish all code and dry-runs, and say so in the report.
