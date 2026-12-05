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

Additionally:

- **ENSIP-25**: both names are registered in the canonical ERC-8004 IdentityRegistry
  (`0x8004A818BFB912233c491871b3d84c89A494BD9e`, the same CREATE2 address on Sepolia and
  Hedera testnet) and linked via
  `agent-registration[<erc-7930 registry>][<agentId>] = 1`. A companion text record
  `continuum.erc8004-agent-id` holds the id so readers can find the key. Agent ids are
  assigned at registration time and printed by the script. See `scripts/erc8004-register.ts`.
- **ENSIP-28**: `accounts[11155111]` lists the Sepolia accounts each name operates with,
  each with an EIP-712 signed consent proof at `accounts[11155111][0x<addr>]`.
  See `scripts/owned-accounts.ts`.

## Delegation (Enhanced Access Control)

Atlas's controller grants Continuum's ENS operator (`CONTINUUM_ENS_OPERATOR_PK`)
`ROLE_SET_TEXT` on exactly these per-key resources of Atlas's resolver, via
`grantSetterRoles(setter, operator)`:

- `continuum.execution`
- `continuum.credential-version`
- `continuum.status`
- `continuum.attestation`

The operator also holds `ROLE_SET_ADDRESS` on the Hedera testnet coin type, so a rotation
can keep the coinType address record in step with `continuum.execution`.

The operator **can** update those four keys, and that one address record, after a verified
key rotation. It **cannot** change the name's ownership, the resolver, the treasury or
guardian records, any other coin type, or any other text key; a write outside that scope
reverts with `EACUnauthorizedAccountRoles`. Text-key grants are resolver-scoped (not
name-scoped), which is safe here because each owner has a dedicated resolver. See
`scripts/smoke.ts` for a live negative check.

`continuum.execution`, `continuum.credential-version`, `continuum.status` and
`continuum.treasury` are init-only in `scripts/setup.ts`: a re-run writes them only when
empty. After the first write the recovery flow owns them. Do not set `ENS_SETUP_FORCE`.

## Usage

```sh
CONTINUUM_OWNER_ENV=1 pnpm exec tsx packages/identity/scripts/fund.ts   # top up ENS keys from ENS_FUNDER_PK (.env.owner; idempotent)
CONTINUUM_OWNER_ENV=1 pnpm exec tsx packages/identity/scripts/setup.ts             # full setup, idempotent, prints Etherscan links
CONTINUUM_OWNER_ENV=1 pnpm exec tsx packages/identity/scripts/owned-accounts.ts    # ENSIP-28 owned accounts + consent proofs
CONTINUUM_OWNER_ENV=1 pnpm exec tsx packages/identity/scripts/erc8004-register.ts  # ERC-8004 registration + ENSIP-25 link
pnpm exec tsx packages/identity/scripts/smoke.ts [--live]    # live reads + dry-run + EAC negative check
```

`identity` (from `src/index.ts`) implements `IdentityService` from `@continuum/shared`:
`resolve`, `discoverService`, `setExecutionRecords` (operator-signed, returns a confirmed
`TxRef`), `verifyContinuity`.
