# Workstream 9: experimental post-quantum identity statements (branch ws/pq)

Optional and isolated. You own `packages/pq-identity/**` only (create it: `@continuum/pq-identity`, same package
layout as the others). If anything here gets hard, cut scope; it must never block the core demo.

## Idea
The agent's persistent identity key signs short, versioned **credential statements** that say which execution account is
currently authorised for which vault on which network. Counterparties verify the statement before trusting a payment
or a counterparty. The identity key is an ML-DSA (FIPS 204) key, so these statements stay verifiable if classical
signatures are broken later. This does NOT make Hedera or Ethereum accounts quantum-safe; say so plainly.

## Build
1. Use an established implementation: `@noble/post-quantum` (`ml_dsa65`). No custom cryptography.
2. `src/statement.ts`: zod schema `CredentialStatement { v: 1, agentId, ensName, network: "hedera-testnet", vault,
   executionAccount, credentialVersion, issuedAt, expiresAt, revokes: string[] /* previous execution accounts */,
   nonce }`, canonical JSON (use `canonicalJson` from `@continuum/shared`), `sign(statement, secretKey)` and
   `verify(signed, { trustedPublicKey, expectedVault, expectedNetwork, minCredentialVersion, now })` returning each
   check: signature valid, trusted key, credential version >= min (stale statements rejected), not expired, binding to
   vault + network, executionAccount not in a revocation set the verifier passes in.
3. `scripts/keygen.ts`: generates an ML-DSA-65 keypair into `data/keystore/pq-identity.json` (git-ignored, mode 600) and
   prints ONLY the public key hash (sha256) and a base64 public key file path. Public key goes to
   `packages/pq-identity/keys/atlas.pub.b64` (public, committed).
4. `src/publish.ts`: helper to publish the sha256 of the public key and of the latest signed statement to HCS
   (`CONTINUUM_HCS_TOPIC_ID`, payer `CONTINUUM_ACCOUNT_*`, `@hiero-ledger/sdk` 2.90.1) so a counterparty can check the
   statement was published at a time. Keep messages under 1 KB (ML-DSA signatures are ~3.3 KB, so publish hashes, not
   the signature itself).
5. Tests: sign/verify round trip; tampered field rejected; wrong key rejected; older version rejected; expired rejected;
   wrong vault/network rejected; revoked executor rejected.
6. `packages/pq-identity/README.md`: what it does, what it does not claim, how a counterparty verifies.
7. Export `issueCredentialStatement(...)` and `verifyCredentialStatement(...)` from `src/index.ts` so the security agent can
   call it after a rotation (the lead wires it).

## Acceptance
Typecheck passes, tests pass, one statement signed and its hash published to HCS on testnet (print the HashScan link).
