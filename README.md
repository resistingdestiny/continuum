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
8. Continuum updates Atlas's ENS execution records. The name does not change.
9. An independent verifier re-reads Hedera and ENS state itself and checks every claim.
10. Continuum signs an attestation and publishes its hash and evidence references to an HCS topic.
11. The dashboard shows the timeline, every transaction link, and Continuum's revenue and costs.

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
agents the builders control.

## Running locally

```bash
pnpm install
cp .env.example .env   # fill in testnet accounts and keys
pnpm --filter @continuum/api start      # API on 127.0.0.1:8790
pnpm --filter @continuum/web dev        # dashboard on 127.0.0.1:3790
```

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

## How this was built

Built during ETHGlobal Agentic Markets by a human lead with AI coding agents working in parallel
workstreams. The agent briefs and planning documents are in [docs/agents](docs/agents) and
[docs/research](docs/research).
