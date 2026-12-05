# @continuum/identity

ENS identity for Continuum on **Sepolia ENSv2** (the v1 registrar no longer registers on
Sepolia). Live reads only; no fixtures.

## Name layout (decision)

- Parent name: **`continuum-security.eth`**, owned by `CONTINUUM_ENS_CONTROLLER_PK`
  (Continuum's cold ENS key). Registered through the ENSv2 `ETHRegistrar`, paid in MockUSDC
  (commit, wait 60 s, reveal).
- Subname fleet: a `UserRegistry` subregistry is deployed for the parent and
  **`atlas.continuum-security.eth`** is issued from it, owned by `ATLAS_ENS_CONTROLLER_PK`.
  ENSv2 subregistries let each subname have a different owner, so Atlas owns its identity
  while staying inside Continuum's namespace.
- Each owner deploys their own **PermissionedResolver** ("OwnedResolver") through the
  ENSv2 `VerifiableFactory` at a deterministic CREATE2 address
  (`keccak256(abi.encode(keccak256("OwnedResolver"), owner, 0))` salt, deployer-bound).

## Records

Continuum (`continuum-security.eth`):

| Record | Type | Value |
|---|---|---|
| `description`, `url` | text | service description, public API base |
| `agent-context` | text (ENSIP-26) | what the agent does and how to interact |
| `agent-endpoint[web]` | text (ENSIP-26) | `<PUBLIC_API_BASE>/api/services` (service manifest) |
| `continuum.attestation-signer` | text | EIP-191 attestation signer address |
| `addr` coinType 60 | address | controller's Sepolia address |
| `addr` coinType `evmCoinType(296)` | address | Continuum business account EVM address (Hedera testnet) |
| `payment-preference` | data (ENSIP-24/31, ERC-7930) | HBAR on Hedera testnet, then USDC on Hedera testnet |

Atlas (`atlas.continuum-security.eth`):

| Record | Type | Value |
|---|---|---|
| `continuum.treasury` | text | vault contract (Hedera testnet EVM address) |
| `continuum.execution` | text | currently authorised execution account |
| `continuum.credential-version` | text | integer, bumped on every rotation |
| `continuum.guardian` | text | Continuum guardian (Hedera testnet EVM address) |
| `continuum.status` | text | `protected` / `recovering` / ... |
| `continuum.attestation` | text | latest attestation reference |
| `agent-context`, `agent-endpoint[web]` | text (ENSIP-26) | discovery metadata |
| `addr` coinType 60 / `evmCoinType(296)` | address | Atlas controller / Atlas executor |

Record keys live in `packages/shared/src/ens-records.ts` and follow ENSIP-25/26/28/31
where those define keys.

## Delegation (Enhanced Access Control)

Atlas's controller grants Continuum's ENS operator (`CONTINUUM_ENS_OPERATOR_PK`)
`ROLE_SET_TEXT` on exactly these per-key resources of Atlas's resolver, via
`grantSetterRoles(setter, operator)`:

- `continuum.execution`
- `continuum.credential-version`
- `continuum.status`
- `continuum.attestation`

The operator **can** update those four keys after a verified key rotation. It **cannot**
change the name's ownership, the resolver, the treasury/guardian records, address records,
or any other text key; `setText` on a non-delegated key reverts with
`EACUnauthorizedAccountRoles`. Text-key grants are resolver-scoped (not name-scoped), which
is safe here because each owner has a dedicated resolver. See `scripts/smoke.ts` for a live
negative check.

## Usage

```sh
pnpm exec tsx packages/identity/scripts/fund.ts    # top up ENS keys from ENS_FUNDER_PK (idempotent)
pnpm exec tsx packages/identity/scripts/setup.ts   # full setup, idempotent, prints Etherscan links
pnpm exec tsx packages/identity/scripts/smoke.ts   # live reads + dry-run + EAC negative check
```

`identity` (from `src/index.ts`) implements `IdentityService` from `@continuum/shared`:
`resolve`, `discoverService`, `setExecutionRecords` (operator-signed, returns a confirmed
`TxRef`), `verifyContinuity`.
