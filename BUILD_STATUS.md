# Build status

Deadline: submit by 2026-12-06 14:00 UTC (hard close 17:00 UTC).

| Component | Owner | Status | Blocker | Branch |
|---|---|---|---|---|
| Shared interfaces, root config, API wiring | lead (Claude) | done; API wiring continues at integration | | main |
| Hedera accounts + funding + HCS topic | lead | done 09:50Z: 7 ECDSA accounts (0.0.11743329-35), topic 0.0.11743343 | | main |
| Vault contract + deploy + TS client | Kimi 1 | done: vault 0x077128e0f8ac3c09e3a54352f9c86ab0446870c8 funded 40 HBAR, smoke passed, 20 forge tests green | none | ws/contracts |
| Security agent (LLM + policy + orchestration) | Kimi 2 | core done: assess/decide/policy/exercise; decide+policy verified against real vault; awaiting identity+payments deps for full e2e | ATLAS_ENS_NAME unset; @continuum/identity and @continuum/payments still stubs | ws/security-agent |
| ENS identity | Kimi 3 | done 10:15Z: continuum-security.eth + atlas.continuum-security.eth live on Sepolia ENSv2 (resolvers 0x742391c65D06E5d98E78164e34A573f8bc15572F / 0xBBEb038416A96EC628BeA3196b07EC81Ca576f19), records + EAC delegation set, discoverService verified against live API | none | ws/identity |
| x402 payments + ledger + purchase | Kimi 4 | done 10:15Z: gate live (remote+local facilitator), 402/settle/replay verified on testnet, ledger + mirror reconcile green, external input bought via bazaar, docs/INTEGRATION.md | none | ws/payments |
| Recovery exercise, verifier, attestation, HCS, Atlas | Kimi 5 | running since 09:43Z | | ws/recovery |
| Frontend + deploy | Kimi 6 | in progress: all pages live, build passes | waiting on API integration (ledger, demo endpoint) | ws/web |
| DeFi execution | Kimi 7 | done: final vault 0x8eea840badea6049e5161079515c22669c5356a9 live, swaps both directions + HCS audit confirmed, runTreasuryCycle exported for the recovery flow, 23 forge tests green | none | ws/defi |
| Independent security review | Kimi 8 | running since 09:43Z | | ws/review |
| PQ identity statements (optional) | Kimi 9 | done 10:00Z: ML-DSA-65 statements + verify + tests; hashes published to HCS topic 0.0.11743343 seq 2 | | ws/pq |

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
