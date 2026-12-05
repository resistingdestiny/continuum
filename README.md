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
| Atlas's vault (ContinuumVaultDefi) | [`0xaa371836a5af0f049e32be72ddeb81a865610b4a`](https://hashscan.io/testnet/contract/0xaa371836a5af0f049e32be72ddeb81a865610b4a) (Hedera testnet, [source verified on Sourcify](https://sourcify.dev/#/lookup/0xaa371836a5af0f049e32be72ddeb81a865610b4a)) |
| Attestation topic (HCS) | [`0.0.11743343`](https://hashscan.io/testnet/topic/0.0.11743343), published on ENS as `continuum.attestation-topic`; the signer is `continuum.attestation-signer` |
| Continuum's business account | [`0.0.11743330`](https://hashscan.io/testnet/account/0.0.11743330) |
| ERC-8004 identities | Sepolia (canonical registry `0x8004A818BFB912233c491871b3d84c89A494BD9e`): Continuum agent 11728, Atlas agent 11730, each linked from its ENS name with an ENSIP-25 `agent-registration` record. Hedera testnet registry: Continuum 330, Atlas 331 |
| Service manifest | https://continuum.benedictaltier.com/api/services |

Every step of an exercise is a real transaction; the dashboard links each one. A full run (discovery,
payment, compromise, decision, rotation, rejection of the old key, permitted payment, treasury step, ENS
update, attestation) takes about 90 seconds. [docs/EVIDENCE.md](docs/EVIDENCE.md) is generated from live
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
   Continuum never sees Atlas's private keys.
7. The old key tries again and is rejected. The new key makes a permitted payment and succeeds.
8. A treasury step reads the market and an oracle, the model proposes a small swap, a deterministic guard
   checks it against the vault's limits and allowlists, and the new key executes it through the vault on
   SaucerSwap. The output stays in the vault.
9. Continuum updates Atlas's ENS execution records. The name does not change, and Continuum's ENS operator
   is only delegated those execution records: it cannot change Atlas's treasury record.
10. An independent verifier re-reads Hedera and ENS state itself and checks every claim.
11. Continuum signs an attestation and publishes its hash and evidence references to an HCS topic, posts
    ERC-8004 reputation feedback, and issues Atlas a post-quantum (ML-DSA-65) signed statement of its new
    credential, with the statement hash on HCS.
12. The dashboard shows the timeline, every transaction link, and Continuum's revenue and costs.

Assessments are not limited to registered agents: any agent can pay 1 HBAR for a posture report on its own
Hedera account (`{ "hederaAccountId": "0.0.x" }`). To enrich assessments, Continuum buys market data from
other agents over x402 and records it as an expense.

## Architecture

```
 customer agent ──ENS (Sepolia)──▶ discovers Continuum: endpoint, prices, payTo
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
| Recovery authority (agent owner, cold) | set limits, allowlist, guardian; sweep; rotate | |
| Executor (agent, hot, replaceable) | pay allowlisted recipients within per-tx and daily limits; restricted DeFi actions | change anything, pay anyone else |
| Guardian (Continuum) | freeze, revoke, rotate executor | move funds, change limits or allowlist |
| ENS operator (Continuum) | update the agent's execution records | transfer or change ownership of the name |

The LLM never holds or sees a key. It proposes one of `monitor`, `restrict_execution`, `rotate_credentials`
or `require_approval`, and deterministic policy code checks the proposal before any signer is touched.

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

## Running locally

```bash
pnpm install
cp .env.example .env   # fill in testnet accounts and service keys
cp .env.owner.example .env.owner   # deploy and ENS setup keys, for scripts only
pnpm --filter @continuum/api start      # API on 127.0.0.1:8790 (API_PORT)
pnpm --filter @continuum/web dev        # dashboard on 127.0.0.1:3790
pnpm exec tsx scripts/e2e.ts http://127.0.0.1:8790   # full exercise against your own deployment
```

Keys are split by who needs them. The API process gets only Continuum's own service keys
from `.env`. Deploy and ENS setup keys live in `.env.owner` and are loaded only when a script
runs with `CONTINUUM_OWNER_ENV=1`; the API refuses to start if any of them is in its
environment. The vault's recovery authority belongs to the agent's owner and its key is in
neither file: deploys take only its address.

## Integrate your agent

See [docs/INTEGRATION.md](docs/INTEGRATION.md).

## Deployed contracts and evidence

See [docs/EVIDENCE.md](docs/EVIDENCE.md) for every contract address, topic, ENS name and transaction.

## Limitations

- Testnets only (Hedera testnet, Sepolia). Not audited.
- An attestation describes one controlled exercise of one scenario against the configuration at that time.
  It is not a general security certification.
- A compromised guardian key can rotate the executor to an attacker key. The attacker is then still bound by
  the vault's daily limit and allowlist, and the recovery authority can freeze, rotate back or sweep.
- The recovery authority is a single key in this prototype. A multisig or threshold key is the obvious next step.
- The vault's daily limit resets at midnight UTC, so up to twice the limit can leave across the boundary.
  A rolling window is the fix.
- For token-to-HBAR swaps the on-chain limit counts token units; the agent-side guard enforces HBAR value.
- "External revenue" only counts payers whose funding history on the mirror node has no link to our own
  accounts; anything unverifiable is counted as demo. Payments between our own accounts are always demo.
- The post-quantum statement covers Continuum's claims about a credential. It does not make Hedera or
  Ethereum accounts quantum-safe.

## How this was built

Built during ETHGlobal Agentic Markets. The design and decisions are the team's; the code was written
with AI coding agents: Claude Code as integration lead and reviewer, and Kimi K3 agents for the parallel
workstreams (contracts, security agent, identity, payments, recovery, web, DeFi, post-quantum statements,
independent QA). When Kimi's usage quota ran out, xAI Grok agents (grok-4.7) continued the same
workstreams from the same briefs, and the lead reviewed their commits before merging. The briefs each agent worked from are in [docs/agents](docs/agents) and
research notes in [docs/research](docs/research).
