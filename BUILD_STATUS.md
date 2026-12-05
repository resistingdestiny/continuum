# Build status

Deadline: submit by 2026-12-06 14:00 UTC (hard close 17:00 UTC).

| Component | Owner | Status | Blocker | Branch |
|---|---|---|---|---|
<<<<<<< HEAD
| Shared interfaces, root config, API wiring | lead (Claude) | done; API wiring continues at integration | | main |
| Hedera accounts + funding + HCS topic | lead | done 09:50Z: 7 ECDSA accounts (0.0.11743329-35), topic 0.0.11743343 | | main |
| Vault contract + deploy + TS client | Kimi 1 | done: vault 0x077128e0f8ac3c09e3a54352f9c86ab0446870c8 funded 40 HBAR, smoke passed, 20 forge tests green | none | ws/contracts |
| Security agent (LLM + policy + orchestration) | Kimi 2 | running since 09:43Z | | ws/security-agent |
| ENS identity | Kimi 3 | running since 09:43Z | none: Sepolia ETH received 09:48Z, ENS keys funded 0.1 each | ws/identity |
| x402 payments + ledger + purchase | Kimi 4 | running since 09:43Z | | ws/payments |
| Recovery exercise, verifier, attestation, HCS, Atlas | Kimi 5 | running since 09:43Z | | ws/recovery |
| Frontend + deploy | Kimi 6 | running since 09:43Z | | ws/web |
| DeFi execution | Kimi 7 | running since 09:43Z | | ws/defi |
| Independent security review | Kimi 8 | running since 09:43Z | | ws/review |
=======
| Shared interfaces, root config, API wiring | lead (Claude) | in progress | | main |
| Hedera accounts + funding | lead | in progress | | main |
| Vault contract + deploy + TS client | Kimi 1 | not started | | ws/contracts |
| Security agent (LLM + policy + orchestration) | Kimi 2 | not started | | ws/security-agent |
| ENS identity | Kimi 3 | not started | Sepolia ETH requested from Ben 09:40Z | ws/identity |
| x402 payments + ledger + purchase | Kimi 4 | not started | | ws/payments |
| Recovery exercise, verifier, attestation, HCS, Atlas | Kimi 5 | not started | | ws/recovery |
| Frontend + deploy | Kimi 6 | in progress: all pages live, build passes | waiting on API integration (ledger, demo endpoint) | ws/web |
| DeFi execution | Kimi 7 | not started | | ws/defi |
| Independent security review | reviewer | not started | | ws/review |
>>>>>>> origin/ws/web

## Integration checklist (definition of done)

- [ ] External agent discovers Continuum via ENS
- [ ] Genuine paid x402 request succeeds (Hedera testnet)
- [ ] Continuum autonomously buys an operating input
- [ ] Controlled compromise of Atlas executor
- [ ] Continuum decides (LLM + policy) how to respond
- [ ] Old executor revoked; old key's attempt rejected on chain
- [ ] Replacement executor performs a permitted payment
- [ ] Treasury reconciles (independent verifier)
- [ ] Same ENS name resolves to new executor
- [ ] Attestation published to HCS and independently verifiable
- [ ] Revenue and costs reconcile with real transactions
- [ ] Public URL live

## Go-live plan (lead)

- Public URL: https://continuum.benedictaltier.com (tunnel up; web 127.0.0.1:3795, API 127.0.0.1:8795 on the host).
- Test vault on the box: 0x077128e0f8ac3c09e3a54352f9c86ab0446870c8 (smoke tests rotate its executor; keys live only in the box keystore).
- At go-live the host deploys a FRESH vault (ContinuumVaultDefi if ready) with its own Atlas keystore, and the
  identity scripts repoint Atlas's ENS records to it. Never share one vault between two keystores.
