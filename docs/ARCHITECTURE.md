# Continuum architecture (build contract)

Continuum is an autonomous security agent that other agents hire. It separates an agent's
**identity** (ENS on Sepolia), **capital** (a vault contract on Hedera testnet) and
**execution authority** (a replaceable hot key), so a leaked hot key costs a rotation, not the business.

## Components and owners

| Path | What | Owner |
|---|---|---|
| `packages/shared` | Zod schemas, package interfaces, network constants, SQLite doc store, env loader | integration lead |
| `packages/contracts` | `ContinuumVault.sol` (Foundry), deploy scripts, typed viem client (`ts/`), deployments JSON | Kimi 1 |
| `packages/security-agent` | posture assessment, incident state machine, LLM decision + deterministic policy, recovery orchestration | Kimi 2 |
| `packages/identity` | ENS registration/config scripts, live resolution, discovery, record updates, continuity checks | Kimi 3 |
| `packages/payments` | x402 server middleware + payer client on Hedera, ledger, autonomous purchase of an input | Kimi 4 |
| `packages/recovery` | compromise exercise harness, chain-reading verifier, attestation schema/hash/sign, HCS publish + verify | Kimi 5 |
| `packages/customer-agent` | "Atlas", the protected demo agent: its own keystore, executor actions, replacement key provisioning | Kimi 5 |
| `packages/defi` | DeFi decision + execution through the vault (SaucerSwap or similar on Hedera testnet) | Kimi 7 |
| `apps/api` | Express API, job runner, wiring of all packages | integration lead + Kimi 4 (payment gate) |
| `apps/web` | Next.js landing + live dashboard | Kimi 6 |

## Key separation (never collapse these)

| Key | Network | Held by | Can |
|---|---|---|---|
| Atlas recovery authority | Hedera | Atlas owner, offline; never on Continuum's machines | everything on the vault: policy, allowlist, guardian, sweep HBAR and tokens |
| Atlas executor (rotates) | Hedera | Atlas runtime keystore (in this demo, on Continuum's host: the harness plays Atlas) | `pay` allowlisted recipients within limits; DeFi actions |
| Continuum guardian | Hedera | Continuum | `freeze`, `revokeExecutor`, `rotateExecutor` only. Cannot move funds directly, but an executor it installs can, within the vault's limits |
| Continuum business account | Hedera | Continuum | receives x402 revenue, pays for inputs, publishes HCS (also the attestation topic's admin key); owns ERC-8004 agent 330 on Hedera |
| Continuum attester | none (signing only) | Continuum | signs attestation evidence hashes (EIP-191) |
| Atlas ENS controller | Sepolia + Hedera | Atlas owner (demo: script-only key on Continuum's host) | owns `atlas` ENS name; approves Continuum's ENS operator as a record delegate; owns ERC-8004 agent 331 on Hedera and 11730 on Sepolia |
| Continuum ENS controller | Sepolia | Continuum owner (script-only key) | owns Continuum's ENS name; can register new subnames, but has given up on chain any control of existing ones such as `atlas`, while `atlas` and `continuum-security.eth` are renewed; owns ERC-8004 agent 11728 on Sepolia |
| Continuum ENS operator | Sepolia | Continuum | sets execution records on names that approved it as delegate |

Deploy and ENS setup keys live in a separate git-ignored `.env.owner`, loaded only by scripts with
`CONTINUUM_OWNER_ENV=1`; the API refuses to start if any of them is in its environment.

The LLM never sees a private key and never signs. It proposes one of
`monitor | restrict_execution | rotate_credentials | require_approval`; `policy.ts` checks it
deterministically (allowed actions for this agent's subscription, target vault matches registry,
guardian is the vault's guardian, replacement address is fresh, network is hedera-testnet,
rate limits) before any signer is touched.

## The demo workflow (must run on real testnet transactions)

1. Atlas resolves Continuum's ENS name on Sepolia, reads `agent.endpoint`, fetches `/api/services`.
2. Atlas calls `POST /api/recovery-exercises` → HTTP 402 → pays with x402 on Hedera testnet → job id.
3. Continuum assesses Atlas: reads vault state on Hedera + ENS records on Sepolia → posture.
4. Exercise: Atlas's harness marks the current executor as leaked and, using that key, attempts a
   withdrawal to a non-allowlisted address → vault reverts (real failed tx on HashScan).
5. Continuum's monitor sees the failed tx (mirror node) + leak report → incident.
   LLM classifies, proposes action; policy validates.
6. Guardian `rotateExecutor(replacement)` where `replacement` came from Atlas's
   `provisionReplacementExecutor()` (Atlas generates the key; Continuum only sees the address).
7. Old key tries `pay` → reverts `NotExecutor`. 8. New key `pay`s an allowlisted recipient → succeeds.
9. Continuum's ENS operator updates Atlas's `continuum.execution` + `continuum.credential-version`.
10. Verifier (independent code path, reads chain itself) checks: old executor rejected, new
    executor succeeded, vault balance before - permitted outflows == after, ENS name unchanged and
    resolves to the new executor.
11. Attestation built → canonical JSON → sha256 → signed by attester → hash + refs submitted to HCS topic.
12. Dashboard shows the timeline, tx links, ENS records, revenue/expense ledger.

## Configuration hashes

`configurationHash` and `postRecoveryConfigurationHash` are the same preimage, read before
the exercise and again after recovery:

```
sha256( canonicalJson({ vault, policy }) )
```

`canonicalJson` (`packages/shared/src/util.ts`) sorts object keys recursively, drops
`undefined`, and writes bigints as decimal strings. `sha256Hex` prefixes the digest with `0x`.

`vault` is a `VaultState`: `address`, `network` (`"hedera-testnet"`), `balance` (tinybars,
decimal string), `executor`, `guardian`, `recoveryAuthority`, `credentialVersion` (number),
`frozen`, `perTxLimit`, `dailyLimit`, `spentToday` (tinybar decimal strings),
`allowlistedRecipients` (address array, contract order), `readAt` (ISO-8601).

`policy` is the agent's subscribed policy: `allowedActions` (string array) and
`maxRotationsPerDay` (number).

Anyone recomputing the hash must use that encoding. A later read of the same vault will not
match, because `balance`, `spentToday` and `readAt` are part of the preimage.

## Runtime layout

Single Node process (`apps/api`, Express, port 8790, tsx, no build step) hosts Continuum's API,
the job runner and the Atlas demo agent routes (`/demo-agents/atlas/*`, logically separate
keystore). `apps/web` (Next.js) reads the API. SQLite at `data/continuum.db` via `@continuum/shared` store.

## API

```
GET  /api/health
GET  /api/services                 manifest: capabilities, prices, payTo, networks
GET  /api/agents/:id               protected agent identity + vault state
GET  /api/security/:id             latest posture
POST /api/assessments              x402-gated → { jobId }
POST /api/recovery-exercises       x402-gated → { jobId }  (only for agents registered as exercise-eligible test environments)
GET  /api/jobs/:id                 job with timeline
GET  /api/attestations/:id
GET  /api/attestations/:id/verify  (x402-gated, small fee; there is no free preview, it stays paid)
GET  /api/ledger
GET  /api/events                   recent timeline events (dashboard polling)
```
