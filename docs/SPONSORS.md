# Sponsor qualification checklist

Partner prizes entered (maximum three; both Hedera tracks count as one):
1. Hedera: Most Profitable Agent + Smartest DeFi Agent
2. ENS: Best Integration of AI Agents with ENSv2

Each line links to the evidence. Status is updated before submission; anything not met says why.

## Hedera: Most Profitable Agent

| Requirement | How Continuum meets it | Evidence | Status |
|---|---|---|---|
| Agent has its own Hedera account that earns and spends | Continuum business account receives x402 revenue and pays for inputs and fees | account on HashScan, `/api/ledger` | met: x402 revenue settles to 0.0.11743330; inputs bought from an outside seller |
| Revenue and cost ledger viewable on HashScan | every ledger entry carries its Hedera transaction id and HashScan link; `reconcile()` re-checks each against the mirror node | `/economics` page, `/api/ledger` | met |
| Revenue from counterparties other than the builder | external payments are labelled `externalCounterparty: true`; builder-controlled accounts are listed and excluded | ledger "external" column | waiting on outside teams; classification by mirror-node funding provenance, fails closed |
| Public repo, README with setup, architecture, economic model | README sections "Running locally", "Architecture", "Economic model" | README | met |
| Video, 5 minutes or less | 2 to 4 minute video | submission | script in docs/VIDEO_SCRIPT.md; recording pending |
| Bonus: HCS ledger | recovery attestations published to an HCS topic | topic on HashScan | met: topic 0.0.11743343 |
| Bonus: other teams' agents paying it | onboarding guide + outreach | docs/INTEGRATION.md, docs/OUTREACH.md | guide verified end to end from a clean install; any Hedera testnet account can buy an assessment; outside payments show up as external in `/api/ledger` |
| Bonus: ERC-8004 / HCS-14 identity | Continuum is agent 330 and Atlas agent 331 in the ERC-8004 IdentityRegistry on Hedera testnet; on Sepolia, Continuum is agent 11728 and Atlas agent 11730 in the canonical registry `0x8004A818BFB912233c491871b3d84c89A494BD9e` | registry 0.0.7919997; Sepolia registry | met; each ENS name links its Sepolia agent id with an ENSIP-25 `agent-registration` record |

## Hedera: Smartest DeFi Agent

| Requirement | How Continuum meets it | Evidence | Status |
|---|---|---|---|
| AI agent decides on and executes at least one DeFi action on Hedera | DeFi agent reads live pool reserves, quotes and the treasury's security posture, the LLM proposes, deterministic guard checks, the vault executes a SaucerSwap swap | packages/defi/README.md, swap tx | met: runs inside every recovery exercise (e.g. https://hashscan.io/testnet/transaction/0x9e1674f634184b656e8685fc00862bd2fc556f742e56aff8fae166ac94c04f82) |
| README explains how the agent decides | packages/defi/README.md | | met |
| Bonus: live data, guardrails, HCS audit trail, x402 data purchase, ERC-8004 identity | vault limits + allowlist, min-out from fresh quote, Chainlink HBAR/USD with staleness check, HCS audit line, x402 market data purchase | | met |

## ENS: Best Integration of AI Agents with ENSv2

| Requirement | How Continuum meets it | Evidence | Status |
|---|---|---|---|
| Obvious how ENS improves identity or discoverability | customer agents find Continuum's endpoint and prices through its ENS name; a protected agent keeps its name while its execution key is replaced, and the name's records always show the live executor | demo step 1 and 9 | met |
| Names registered on Sepolia or Mainnet and resolve | ENSv2 on Sepolia | Etherscan links in docs/EVIDENCE.md | met: continuum-security.eth, atlas.continuum-security.eth |
| No hard-coded values; functional demo | all identity data in the dashboard is resolved live | dashboard | met (resolved in the browser from Sepolia, block number shown) |
| Working live demo link | https://continuum.benedictaltier.com | | met |
| Bonus: subnames, per-record delegated edit rights, ENSIP-25/26/28/31 | Continuum's ENS operator may edit only the execution records of a protected agent; ENSIP-26 agent endpoint, ENSIP-25 ERC-8004 link, ENSIP-31 payment preference | | met: subname via UserRegistry, per-key EAC roles (an operator write to the treasury record reverts on chain); outside verifiers pin the attestation signer and HCS topic from ENS records `continuum.attestation-signer` and `continuum.attestation-topic` |

## General ETHGlobal rules

| Rule | Status |
|---|---|
| Video 2 to 4 minutes, 720p+, not sped up, human narration (no TTS) | |
| AI use attributed; prompts, specs and planning docs in repo | met: README "How this was built", docs/agents, docs/research, AGENTS.md |
| Incremental commit history (no giant single commit) | met |
| Submitted before 2026-12-06 17:00 UTC | |
