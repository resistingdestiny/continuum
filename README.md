# Continuum

**The security layer for the autonomous agent economy.**

Autonomous agents now hold money, sign transactions and buy services on their own. Most of them keep
everything behind one hot key: if that key leaks, the agent loses its treasury, its identity and its business
in one go.

Continuum is an autonomous security agent that other agents hire. It separates an agent into three parts
that fail independently:

| Part | Where it lives | What happens on compromise |
|---|---|---|
| **Identity** | an ENS name on Sepolia (ENSv2) | stays the same, records update |
| **Capital** | a vault contract on Hedera testnet | stays protected by limits and an allowlist |
| **Execution authority** | a replaceable hot key | revoked and replaced in one transaction |

Agents discover Continuum through ENS, pay it over x402 on Hedera, and get back a security assessment or a
full controlled recovery exercise, ending in an attestation anchored on Hedera Consensus Service that any
counterparty can check before it transacts with them.

> Live demo: https://continuum.benedictaltier.com
> Status: hackathon prototype on testnets. Not production custody infrastructure. See [Limitations](#limitations).

## Live on testnet

| What | Where |
|---|---|
| Continuum's ENS name | [`continuum-security.eth`](https://sepolia.app.ens.domains/continuum-security.eth) (Sepolia, ENSv2) |
| Protected demo agent | [`atlas.continuum-security.eth`](https://sepolia.app.ens.domains/atlas.continuum-security.eth) |
| Atlas's vault (ContinuumVaultDefi) | [`0xb0506ef4a755e37dbe77951530b8e633fb9de5f7`](https://hashscan.io/testnet/contract/0xb0506ef4a755e37dbe77951530b8e633fb9de5f7) (Hedera testnet, [source verified on Sourcify](https://sourcify.dev/#/lookup/0xb0506ef4a755e37dbe77951530b8e633fb9de5f7)). Its recovery authority is `0xCebb8CdDbBcc40298857DCf5f4dd24619eDc09b0`, a key held by an independent reviewer outside the team: Continuum and the team never hold it |
| Attestation topic (HCS) | [`0.0.11743343`](https://hashscan.io/testnet/topic/0.0.11743343), published on ENS as `continuum.attestation-topic`; the signer is `continuum.attestation-signer` |
| Continuum's business account | [`0.0.11743330`](https://hashscan.io/testnet/account/0.0.11743330) |
| ERC-8004 identities | Sepolia (canonical registry `0x8004A818BFB912233c491871b3d84c89A494BD9e`): Continuum agent 11728, Atlas agent 11730, each linked from its ENS name with an ENSIP-25 `agent-registration` record. Hedera testnet registry: Continuum 330, Atlas 331 |
| Service manifest | https://continuum.benedictaltier.com/api/services |

Every step of an exercise is a real transaction; the dashboard links each one. A full run (discovery,
payment, compromise, decision, rotation, rejection of the old key, permitted payment, treasury step, ENS
update, attestation) takes about 90 seconds. Attestations issued before 2026-12-05 19:30 UTC name the earlier vault
`0xaa371836a5af0f049e32be72ddeb81a865610b4a`, whose funds moved to the current one; checked with Atlas's
name, they show INCOMPLETE with "the name has since moved", because the name now points at the current vault. [docs/EVIDENCE.md](docs/EVIDENCE.md) is generated from live
chain data and lists every contract, transaction and attestation.

## What the demo shows

1. **Atlas**, a protected trading agent, resolves Continuum's ENS name and reads its service endpoint.
2. Atlas asks for a recovery exercise, receives `HTTP 402`, and pays in HBAR over x402. Continuum only
   starts work after the payment settles on Hedera.
3. Continuum inspects Atlas's vault and ENS records.
4. In an isolated testnet exercise, Atlas's execution key is marked as leaked and the "attacker" tries to
   withdraw to an address that is not on the allowlist. The vault rejects it on chain.
5. Continuum's monitor turns the failed transaction and the leak report into an incident. An LLM classifies it
   and proposes a response. A deterministic policy engine decides whether that response is allowed.
6. Continuum's guardian key rotates the vault's executor to a new key that Atlas generated itself.
   Continuum's policy, guardian and verifier code never use Atlas's keys. Four post-rotation demo steps, the
   retired key's retry, the new key's permitted payment, the treasury swap and the post-quantum statement,
   are signed with Atlas's keys by the harness that plays Atlas. That harness runs inside the same API process, so the process holds Atlas's executor, funder and
   demo-customer keys next to Continuum's own (see Limitations).
7. The old key tries again and is rejected. The new key makes a permitted payment and succeeds.
8. A treasury step reads the market and an oracle, the model proposes a small swap, a deterministic guard
   checks it against the vault's limits and allowlists, and the new key executes it through the vault on
   SaucerSwap. The output stays in the vault.
9. Continuum updates Atlas's ENS execution records. The name does not change, and Continuum's ENS operator
   is only delegated those execution records: it cannot change Atlas's treasury record.
10. A verifier that trusts nothing the exercise reports re-reads Hedera and ENS state itself: the rotation
    was signed by Continuum's guardian, the leaked key's withdrawal and its retry after the rotation were
    both refused, the new key's payment moved funds, between the rotation and that payment the vault moved
    nothing else, and the ENS records name the new key. It is our code, but anyone can re-run it
    against the chain. See [Re-running the verifier](#re-running-the-verifier).
11. Continuum signs an attestation that names the vault, with configuration hashes before and after, and
    publishes its hash and evidence references to an HCS topic. A job only succeeds with a passed
    attestation. As an experiment the harness also signs, with Atlas's post-quantum (ML-DSA-65) key, a
    statement of Atlas's new credential: the statement is served at `/api/pq/statements/:hash` with its hash on HCS, and its
    signature and fields are checked, but its key is not anchored yet, so it is not part of the result.
12. The dashboard shows the timeline, every transaction link, and Continuum's revenue and costs.

Assessments are not limited to registered agents: any agent can pay 1 HBAR for a posture report on its own
Hedera account (`{ "hederaAccountId": "0.0.x" }`). To enrich assessments, Continuum buys market data from
other agents over x402 and records it as an expense.

## Architecture

```
 customer agent ──ENS (Sepolia)──▶ finds Continuum's endpoint; its manifest gives prices and payTo
       │
       └──x402 (Hedera testnet)──▶ Continuum API ──▶ job runner
                                        │
          ┌─────────────────────────────┼──────────────────────────────┐
          ▼                             ▼                              ▼
   security agent                 recovery package                identity package
   posture, incidents,            exercise harness,               ENS resolution,
   LLM proposal + policy          independent verifier,           delegated record
          │                       attestations ──▶ HCS            updates
          ▼
   guardian key ──▶ ContinuumVault (Hedera EVM): freeze / revoke / rotate only
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for components, key separation and the API.

### Key separation

| Key | Can | Cannot |
|---|---|---|
| Recovery authority (agent owner, offline) | set limits and allowlist; nominate the guardian; sweep HBAR and tokens; rotate | |
| Executor (agent, hot, replaceable) | pay allowlisted recipients within per-tx and daily limits; swap along allowlisted paths within the same limits, output to the vault | change anything, pay anyone else |
| Guardian (Continuum) | freeze, revoke, rotate executor | move funds directly, change limits or allowlist, lift a freeze the owner set |
| ENS operator (Continuum) | update the agent's execution records | transfer or change ownership of the name |
| Atlas ENS controller (Atlas owner, script-only key) | own `atlas.continuum-security.eth` and Atlas's ERC-8004 identities (Hedera 331, Sepolia 11730) | anything on the vault |
| Continuum business account (Continuum) | receive revenue, pay for inputs and fees, publish to HCS, own Continuum's ERC-8004 identity (Hedera 330) | anything on Atlas's vault or name |

The LLM never holds or sees a key. It proposes one of `monitor`, `restrict_execution`, `rotate_credentials`
or `require_approval`, and deterministic policy code checks the proposal before any signer is touched.

The guardian cannot move funds itself, but it can install an executor that can: a compromised guardian
means capped payments to pre-approved recipients, and swaps within the same caps, until the owner freezes
the vault (see Limitations). Continuum's API process holds Continuum's service keys plus the demo harness's
Atlas keys (executor, funder, demo customer, post-quantum identity); deploy, owner and ENS controller keys are loaded only by scripts, and the owner's recovery key never touches our machines. Live service
keys are held only by the service host; the coding agents that built Continuum get none, and its unit tests
never sign or pay.

## Economic model

Continuum is a business with its own Hedera account.

| Service | Price | Endpoint |
|---|---|---|
| Security assessment | see `/api/services` | `POST /api/assessments` |
| Recovery exercise + attestation | see `/api/services` | `POST /api/recovery-exercises` |
| Attestation verification | see `/api/services` | `GET /api/attestations/:id/verify` |

Revenue arrives as x402 payments to Continuum's account. Costs are the inputs Continuum buys autonomously
and the Hedera fees it pays (guardian transactions, HCS messages). The ledger at `/api/ledger` reconciles
every entry against the mirror node and separates revenue from external agents from demo revenue paid by
agents the builders control. A reconciliation pass runs every five minutes; its latest report is public at
`/api/ledger/reconcile`. A payer counts as external only when its funding history (first funder, up to
three hops on the mirror node) has no link to a builder account; anything unclear is not counted.

Not every input purchase on chain was a business decision. Until 2026-12-05 the exercise unit tests ran real
assessments, and each one bought inputs from the live seller with the business account: most of the account's paid inputs that
day were test runs, not demand. They are still real outflows, so they stay in the costs, which understates
profit. The tests no longer reach the live seller.

## Running locally

```bash
pnpm install
cp .env.example .env   # fill in testnet accounts and service keys
cp .env.owner.example .env.owner   # deploy and ENS setup keys, for scripts only
pnpm --filter @continuum/api start      # API on 127.0.0.1:8790 (API_PORT)
pnpm --filter @continuum/web dev        # dashboard on 127.0.0.1:3790
pnpm exec tsx scripts/e2e.ts http://127.0.0.1:8790   # full exercise against your own deployment
```

Keys are split by who needs them. The API process gets Continuum's service keys, plus the demo
harness's Atlas keys (executor, funder, demo customer, post-quantum identity), from `.env`, and no deploy, owner or ENS
controller key. Deploy and ENS setup keys live in `.env.owner` and are loaded only when a script
runs with `CONTINUUM_OWNER_ENV=1`; the API refuses to start if any of them is in its
environment. The vault's recovery authority belongs to the agent's owner and its key is in
neither file: deploys take only its address.

## Re-running the verifier

The verifier reads public endpoints only. From a fresh clone, with no keys and no `.env`:

```bash
pnpm install
pnpm exec tsx packages/recovery/scripts/reverify.ts
```

That loads attestation `att_3b339923ca6148c7` from
`https://continuum.benedictaltier.com/api/attestations/att_3b339923ca6148c7`, then re-reads
the vault, the transactions and ENS on Hedera testnet and Sepolia. The guardian address
comes from the `continuum.guardian` text record on `atlas.continuum-security.eth` (Sepolia);
the script prints where it came from. A check that cannot run is printed as `SKIP`, never
`PASS`. Exit codes: `0` for a current document that passed, `3` for a consistent legacy
document (a legacy document is never a pass), `4` when nothing failed but a check could not
run, `1` for any failure. Attestations on the earlier vault end with `4`: Atlas's name now
points at the current vault (`continuum.treasury`), so `identity_continuity` is a `SKIP` for them.

```bash
# another published attestation (issued on the earlier vault)
pnpm exec tsx packages/recovery/scripts/reverify.ts --id att_bd1876b4703b4aa1

# override the guardian, or the refused-call transaction
pnpm exec tsx packages/recovery/scripts/reverify.ts --id att_3b339923ca6148c7 --guardian 0x17db64b032fc5371bb09ef5b1b76ee288f9b0ccb
pnpm exec tsx packages/recovery/scripts/reverify.ts --id att_3b339923ca6148c7 --attack 0x16acf0ed644aebbbdd7f4e25ae714ddc2c096fa3fa9b7af739dd30114772cf64
```

`postRecoveryConfigurationHash` is documented in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
(preimage fields and encoding), so the hash can be recomputed from a vault read and the
agent's policy.

## Integrate your agent

See [docs/INTEGRATION.md](docs/INTEGRATION.md).

## Deployed contracts and evidence

See [docs/EVIDENCE.md](docs/EVIDENCE.md) for every contract address, topic, ENS name and transaction.

## Limitations

- Testnets only (Hedera testnet, Sepolia). Not audited.
- An attestation describes one controlled exercise of one scenario against the configuration at that time.
  It is not a general security certification.
- A compromised guardian key can rotate the executor to an attacker key. That key is still bound by the
  allowlist and the per-transaction and daily limits, but it can also swap within those limits at a bad
  price, so value can leave to whoever moved the pool. Until the owner freezes the vault the exposure is up
  to one day's limit per day. The off-chain quote floor only protects an honest executor; an owner-cancellable
  rotation delay or an oracle-based floor is the next step.
- The recovery authority is a single owner key held offline. A multisig or threshold key is the obvious next
  step. Recovering tokens with it costs about 1.6 HBAR of gas, so the owner account needs a little HBAR.
- In this demo a harness plays Atlas inside Continuum's API process: Atlas's executor keystore, post-quantum
  identity key, funder and demo-customer keys sit in the same process and environment as Continuum's own
  keys, and the harness signs Atlas's transactions, including the treasury swap and the post-quantum
  statement after a rotation. A real customer agent signs on its own infrastructure; Continuum's policy,
  guardian and verifier code never use its keys.
- An exercise covers the vault it names. Other vaults the same key controls are not checked.
- `atlas.continuum-security.eth` is a subname of Continuum's own name. Continuum's ENS controller, as the
  parent, has given up on chain the power to reassign, remove or re-point it, for as long as both names are
  renewed: it dropped every root role on the subregistry except registering new names ([tx](https://sepolia.etherscan.io/tx/0x4ad65fd14ac9e4903afc9039a9e1a18bb34548ff877b056c62eead1d5b50ed1d)), then the right
  to grant that role to anyone ([tx](https://sepolia.etherscan.io/tx/0x38fcb009ff9144d45c905f1b31a058d58037026c18043a5ceefe3c40b33ac61d)), and its right to replace
  `continuum-security.eth`'s subregistry ([tx](https://sepolia.etherscan.io/tx/0x76fffc82a423e957b4d1908faf8337718e46765717151bb07626110d11a0bdad)). Only the ENS registry's own administrators sit above
  it. The trade-off: Continuum's name keeps this subregistry until it expires in December 2027. The parent
  kept only the right to register new names, so it could take `atlas` if Atlas ever let it expire; Atlas's
  own controller holds the renew role. A protected
  agent can also use its own `.eth` name; the operator's per-record delegation works the same way there.
- Failed paid jobs are not refunded automatically yet.
- The HCS attestation topic's admin key is Continuum's business account key. Attestations stay verifiable
  by their signature even if the topic changes.
- The vault's daily limit resets at midnight UTC, so up to twice the limit can leave across the boundary.
  A rolling window is the fix.
- For token-to-HBAR swaps the on-chain limit counts token units; the agent-side guard enforces HBAR value.
- "External revenue" only counts payers whose funding history on the mirror node has no link to our own
  accounts; anything unverifiable is counted as demo. Payments between our own accounts are always demo.
- The post-quantum statement is an experiment. It is Atlas's statement about its new credential, signed for
  Atlas by the demo harness. It does not
  make Hedera or Ethereum accounts quantum-safe, it has no domain or context string yet, and its public key
  is not anchored on chain or in ENS.

## How this was built

Built during ETHGlobal Agentic Markets. The design and decisions are the team's; the code was written
with AI coding agents: Claude Code as integration lead and reviewer, and Kimi K3 agents for the parallel
workstreams (contracts, security agent, identity, payments, recovery, web, DeFi, post-quantum statements,
independent QA). When Kimi's usage quota ran out, xAI Grok agents (grok-4.7) continued the same
workstreams from the same briefs, and the lead reviewed their commits before merging. The briefs each agent worked from are in [docs/agents](docs/agents) and
research notes in [docs/research](docs/research). One piece was not new: the payments workstream adapted reference code
from one of the team's earlier projects (a Hedera x402 server gate, an in-process facilitator and a payer client), as its
brief ([docs/agents/04-payments.md](docs/agents/04-payments.md)) records.
