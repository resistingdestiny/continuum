# Sponsor qualification checklist

Partner prizes entered (maximum three; both Hedera tracks count as one):
1. Hedera: Most Profitable Agent + Smartest DeFi Agent
2. ENS: Best Integration of AI Agents with ENSv2

Each line links to the evidence. Status is updated before submission; anything not met says why.

## Hedera: Most Profitable Agent

| Requirement | How Continuum meets it | Evidence | Status |
|---|---|---|---|
| Agent has its own Hedera account that earns and spends | Continuum business account receives x402 revenue and pays for inputs and fees | account on HashScan, `/api/ledger` | |
| Revenue and cost ledger viewable on HashScan | every ledger entry carries its Hedera transaction id and HashScan link; `reconcile()` re-checks each against the mirror node | `/economics` page, `/api/ledger` | |
| Revenue from counterparties other than the builder | external payments are labelled `externalCounterparty: true`; builder-controlled accounts are listed and excluded | ledger "external" column | |
| Public repo, README with setup, architecture, economic model | README sections "Running locally", "Architecture", "Economic model" | README | |
| Video, 5 minutes or less | 2 to 4 minute video | submission | |
| Bonus: HCS ledger | recovery attestations published to an HCS topic | topic on HashScan | |
| Bonus: other teams' agents paying it | onboarding guide + outreach | docs/INTEGRATION.md, docs/OUTREACH.md | |
| Bonus: ERC-8004 / HCS-14 identity | Continuum is agent 330 and Atlas agent 331 in the official ERC-8004 IdentityRegistry on Hedera testnet | registry 0.0.7919997 | |

## Hedera: Smartest DeFi Agent

| Requirement | How Continuum meets it | Evidence | Status |
|---|---|---|---|
| AI agent decides on and executes at least one DeFi action on Hedera | DeFi agent reads live pool reserves, quotes and the treasury's security posture, the LLM proposes, deterministic guard checks, the vault executes a SaucerSwap swap | packages/defi/README.md, swap tx | |
| README explains how the agent decides | packages/defi/README.md | | |
| Bonus: live data, guardrails, HCS audit trail, x402 data purchase, ERC-8004 identity | vault limits + allowlist, min-out from fresh quote, HCS audit line | | |

## ENS: Best Integration of AI Agents with ENSv2

| Requirement | How Continuum meets it | Evidence | Status |
|---|---|---|---|
| Obvious how ENS improves identity or discoverability | customer agents find Continuum's endpoint and prices through its ENS name; a protected agent keeps its name while its execution key is replaced, and the name's records always show the live executor | demo step 1 and 9 | |
| Names registered on Sepolia or Mainnet and resolve | ENSv2 on Sepolia | Etherscan links in docs/EVIDENCE.md | |
| No hard-coded values; functional demo | all identity data in the dashboard is resolved live | dashboard | |
| Working live demo link | https://continuum.benedictaltier.com | | |
| Bonus: subnames, per-record delegated edit rights, ENSIP-25/26/28/31 | Continuum's ENS operator may edit only the execution records of a protected agent; ENSIP-26 agent endpoint, ENSIP-25 ERC-8004 link, ENSIP-31 payment preference | | |

## General ETHGlobal rules

| Rule | Status |
|---|---|
| Video 2 to 4 minutes, 720p+, not sped up, human narration (no TTS) | |
| AI use attributed; prompts, specs and planning docs in repo | docs/agents, docs/research, AGENTS.md |
| Incremental commit history (no giant single commit) | |
| Submitted before 2026-12-06 17:00 UTC | |
