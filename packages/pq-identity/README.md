# @continuum/pq-identity

Experimental post-quantum identity statements for Continuum agents. Optional and isolated;
nothing in the core demo depends on this package.

## What it does

The agent's persistent identity key (an ML-DSA-65 key, FIPS 204, via `@noble/post-quantum`;
no custom cryptography) signs short, versioned **credential statements**:

```
{ v: 1, agentId, ensName, network: "hedera-testnet", vault, executionAccount,
  credentialVersion, issuedAt, expiresAt, revokes: [...], nonce }
```

The statement says: "this execution account is currently authorised for this vault on this
network, at this credential version". The statement is canonical JSON (via `canonicalJson`
from `@continuum/shared`) signed with ML-DSA-65. The sha256 of the statement and of the
public key are published to the Continuum HCS topic so a counterparty can confirm the
statement existed, unmodified, at a specific consensus time. Only hashes go on HCS:
an ML-DSA-65 signature is ~3.3 KB and would not fit comfortably in a 1 KB message.

## What it does NOT claim

- This does NOT make Hedera or Ethereum accounts quantum-safe. The vault and execution
  accounts still rely on classical ECDSA; if that is broken, the on-chain assets are
  exposed regardless of these statements.
- The statement only proves that whoever holds the PQ identity key authorised a given
  execution account at a given time. It does not move funds and grants no on-chain power.
- HCS timestamps prove when the hashes were published, not that the authorisation was
  legitimate.

## How a counterparty verifies

```ts
import { verifyCredentialStatement } from "@continuum/pq-identity";

const result = verifyCredentialStatement(signed, {
  trustedPublicKey,          // the agent's published PQ public key (see keys/atlas.pub.b64)
  expectedVault,             // the vault you intend to interact with
  expectedNetwork: "hedera-testnet",
  minCredentialVersion,      // reject stale statements
  revokedExecutionAccounts,  // your own revocation view (e.g. from chain state)
});
// result.checks: signatureValid, trustedKey, credentialVersionFresh, notExpired,
// issuedInPast, vaultBinding, networkBinding, executionAccountNotRevoked
```

Optionally compare `statementHash(signed.statement)` and `publicKeyHash(publicKey)`
against the hashes published on the HCS topic to pin the statement to a consensus time.

## Usage

```bash
pnpm --filter @continuum/pq-identity exec tsx scripts/keygen.ts
# secret key -> <repo>/data/keystore/pq-identity.json (mode 600, git-ignored)
# public key -> packages/pq-identity/keys/atlas.pub.b64 (committed)

pnpm --filter @continuum/pq-identity exec tsx scripts/publish-statement.ts
# signs one statement for the Atlas vault and publishes the hashes to HCS testnet
```

`issueCredentialStatement(...)` and `verifyCredentialStatement(...)` are exported from
`src/index.ts` so the security agent can issue a fresh statement after a key rotation.

## Checks

```bash
pnpm --filter @continuum/pq-identity typecheck
pnpm --filter @continuum/pq-identity test
```
