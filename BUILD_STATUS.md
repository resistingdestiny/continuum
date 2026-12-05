# Build status

Deadline: submit by 2026-12-06 14:00 UTC (hard close 17:00 UTC).

| Component | Owner | Status | Blocker | Branch |
|---|---|---|---|---|
| Shared interfaces, root config, API wiring, go-live | lead (Claude) | 13:46Z: att_283164d8e49d488b passes 11/11 under the current verifier (95 s live run; HCS seq 25 binds the refused call). Earlier attestations predate the vault and refused-call fields and do not re-verify. 11:35Z: definition of done met on the public URL with the windowed verifier: att_a5af7906c2424f61 passed 10/10 checks then (102 s run, all real txs), posture after recovery 100/100; final vault 0xaa371836a5af0f049e32be72ddeb81a865610b4a; Kimi quota out 10:41-14:35Z, workstreams continue on Grok | external revenue needs outside teams | main |
| Hedera accounts + funding + HCS topic | lead | done 09:50Z: 7 ECDSA accounts (0.0.11743329-35), topic 0.0.11743343 | | main |
| Vault contract + deploy + TS client | Kimi 1 | done: vault 0x077128e0f8ac3c09e3a54352f9c86ab0446870c8 funded 40 HBAR, smoke passed, 20 forge tests green | none | ws/contracts |
| Security agent (LLM + policy + orchestration) | Kimi 2 | paid route checks chain id 296 and the vault executor before any charge; older pq match labelled as recorded at issue; package tests green | none | ws/security-agent |
| ENS identity | Kimi 3 | done 10:15Z: continuum-security.eth + atlas.continuum-security.eth live on Sepolia ENSv2 (resolvers 0x742391c65D06E5d98E78164e34A573f8bc15572F / 0xBBEb038416A96EC628BeA3196b07EC81Ca576f19), records + EAC delegation set, discoverService verified against live API | none | ws/identity |
| x402 payments + ledger + purchase | Kimi 4 | done: gate live (remote+local facilitator), 402/settle/replay verified on testnet, ledger + mirror reconcile green, external input bought via bazaar, docs/INTEGRATION.md; chain revenue external only when a recorded payment matches, else unrecorded | none | ws/payments |
| Recovery exercise, verifier, attestation, HCS, Atlas | Kimi 5 | verifier reads public chain only, including from the browser check page; re-run script loads a published attestation | none | ws/recovery |
| x402 payments + ledger + purchase | Kimi 4 | done: gate live (remote+local facilitator), 402/settle/replay verified on testnet, ledger + mirror reconcile green, external input bought via bazaar, docs/INTEGRATION.md; review round 3 payment boundaries covered by tests | none | ws/payments |
| Recovery exercise, verifier, attestation, HCS, Atlas | Kimi 5 | older documents take the vault from the rotation and report a legacy outcome for the missing refused-call field; re-run script checks the digest and signer itself | none | ws/recovery |
| Frontend + deploy | Kimi 6 | live: judge page, hot-key comparison, be-a-customer page, browser check page; diagram polish, times from the leaked key, owner row | none | ws/web |
| Old-key try (API + component) | api-oldkey | live: POST /api/demo/try-old-key mounted on /judges; sends only on a NotExecutor dry run, fees counted per sent attempt, 3 per visitor, 30 and 3 HBAR per day | live send happens after merge, this box holds no keys | ws/api-oldkey |
| Browser attestation check | web-check | check page lists every host, suggestion is on request, a cleared name stays empty | none | ws/web-check |
| DeFi execution | Kimi 7 | done: final vault 0x8eea840badea6049e5161079515c22669c5356a9 live, swaps both directions + HCS audit confirmed, runTreasuryCycle exported for the recovery flow, 23 forge tests green | none | ws/defi |
| Independent QA | Kimi 8 | running since 09:43Z | | ws/review |
| PQ identity statements (optional) | Kimi 9 | done 10:00Z: ML-DSA-65 statements + verify + tests; hashes published to HCS topic 0.0.11743343 seq 2 | | ws/pq |
| Web replay | web-replay | captions follow step status, replay settles the last row, home recovery time uses a passed run only | none | ws/web-replay |

## Integration checklist (definition of done)

- [x] External agent discovers Continuum via ENS (customer.discover resolves continuum-security.eth live)
- [x] Genuine paid x402 request succeeds (Hedera testnet)
- [x] Continuum autonomously buys an operating input (HBAR-USD snapshot from an outside x402 seller)
- [x] Controlled compromise of Atlas executor
- [x] Continuum decides (LLM + policy) how to respond
- [x] Old executor revoked; old key's attempt rejected on chain
- [x] Replacement executor performs a permitted payment
- [x] Treasury reconciles (independent verifier), DeFi outflows included, swap output retained in the vault
- [x] Same ENS name resolves to new executor
- [x] Attestation published to HCS and independently verifiable (att_283164d8e49d488b: 11/11 checks, HCS seq 25, re-checkable at /check)
- [x] Revenue and costs reconcile with real transactions (demo revenue, paid inputs, network fees)
- [ ] External revenue from other teams' agents (outreach out; classification fails closed)
- [x] Public URL live

## Go-live plan (lead)

- Public URL: https://continuum.benedictaltier.com (tunnel up; web 127.0.0.1:3795, API 127.0.0.1:8795 on the host).
- Test vault on the box: 0x077128e0f8ac3c09e3a54352f9c86ab0446870c8 (smoke tests rotate its executor; keys live only in the box keystore).
- DONE 10:22Z: the host deployed the final ContinuumVaultDefi 0xaa371836a5af0f049e32be72ddeb81a865610b4a with its own Atlas keystore,
  and Atlas's ENS records point at it. Box agents keep the test vault. Never share one vault between two keystores.
