# Evidence manifest

Generated: 2026-12-05T19:47:20.644Z by `scripts/evidence.ts` (all inputs read live).

Networks: **Hedera testnet** (chainId 296) and **Sepolia** (chainId 11155111). Testnets only; no mainnet value is involved anywhere below.

Continuum API: `https://continuum.benedictaltier.com` (reachable)

## Contracts

| Package | Contract (Hedera testnet) | HashScan | Deploy tx | Sourcify |
|---|---|---|---|---|
| contracts (hedera-testnet-defi.json) | `0x8eea840badea6049e5161079515c22669c5356a9` | [contract](https://hashscan.io/testnet/contract/0x8eea840badea6049e5161079515c22669c5356a9) | [tx](https://hashscan.io/testnet/transaction/0xe7080dc0d1888a129c6c7c9a1333ff7add70c1a1f3a357bfe3097256da1a0cc8) | not verified |
| contracts (hedera-testnet-final-v1.json) | `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | [contract](https://hashscan.io/testnet/contract/0xaa371836a5af0f049e32be72ddeb81a865610b4a) | [tx](https://hashscan.io/testnet/transaction/0xe2f2a3dfc1f21acede3c660eb691e019f7cab396cdf5ff8e92a0d17a5b0added) | [match (match creation)](https://sourcify.dev/#/lookup/0xaa371836a5af0f049e32be72ddeb81a865610b4a) |
| contracts (hedera-testnet-final.json) | `0xb0506ef4a755e37dbe77951530b8e633fb9de5f7` | [contract](https://hashscan.io/testnet/contract/0xb0506ef4a755e37dbe77951530b8e633fb9de5f7) | [tx](https://hashscan.io/testnet/transaction/0x281601518fd113c1dfb9a6e94dedd1a8b4afa689abd59e4bf3b3cb334971a45b) | [exact_match (? creation)](https://sourcify.dev/#/lookup/0xb0506ef4a755e37dbe77951530b8e633fb9de5f7) |
| contracts (hedera-testnet.json) | `0x077128e0f8ac3c09e3a54352f9c86ab0446870c8` | [contract](https://hashscan.io/testnet/contract/0x077128e0f8ac3c09e3a54352f9c86ab0446870c8) | [tx](https://hashscan.io/testnet/transaction/0x535c575157bca6f43e9d0225c360fc305953182daecf2352305d81a53888f4cb) | [match (match creation)](https://sourcify.dev/#/lookup/0x077128e0f8ac3c09e3a54352f9c86ab0446870c8) |
| defi (defi-vault.json) | `0xfb5995f10ba5e4307e9a6b381cdd710573b9d439` | [contract](https://hashscan.io/testnet/contract/0xfb5995f10ba5e4307e9a6b381cdd710573b9d439) | [tx](https://hashscan.io/testnet/transaction/0x3cc714df015e0c6b41df5c609e2c363688e6fae9e6007f9421cf7ad2d2cb7040) | not verified |

Sourcify status (Hedera testnet, chain 296) for every deployment file:

| Deployment | Contract | Match | Creation | Runtime |
|---|---|---|---|---|
| contracts/hedera-testnet-defi.json | `0x8eea840badea6049e5161079515c22669c5356a9` | not verified | - | - |
| contracts/hedera-testnet-final-v1.json | `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | match | match | match |
| contracts/hedera-testnet-final.json | `0xb0506ef4a755e37dbe77951530b8e633fb9de5f7` | exact_match | not verified | exact_match |
| contracts/hedera-testnet.json | `0x077128e0f8ac3c09e3a54352f9c86ab0446870c8` | match | match | match |
| defi/defi-vault.json | `0xfb5995f10ba5e4307e9a6b381cdd710573b9d439` | not verified | - | - |

## Accounts (Hedera testnet)

| Role | Id / address | Link |
|---|---|---|
| Continuum business account (x402 payTo, purchases, HCS) | `0.0.11743330` | [account](https://hashscan.io/testnet/account/0.0.11743330) |
| Continuum guardian (freeze / revoke / rotate only) | `0.0.11743331` | [account](https://hashscan.io/testnet/account/0.0.11743331) |
| HCS attestation topic | `0.0.11743343` (35 messages on mirror node) | [topic](https://hashscan.io/testnet/topic/0.0.11743343) |

## Identity

### ENS names (Sepolia testnet)

| Item | Value | Links |
|---|---|---|
| ENS name (Continuum) | `continuum-security.eth` | [app.ens.domains](https://app.ens.domains/continuum-security.eth?chain=sepolia), [Etherscan](https://sepolia.etherscan.io/enslookup-search?search=continuum-security.eth) |
| ENS name (Atlas) | `atlas.continuum-security.eth` | [app.ens.domains](https://app.ens.domains/atlas.continuum-security.eth?chain=sepolia), [Etherscan](https://sepolia.etherscan.io/enslookup-search?search=atlas.continuum-security.eth) |

Continuum's ENS controller `0x7e65bE9732cb6623ebb832767c5F363486c63E9c` is the parent of `atlas` and gave up its powers over existing subnames on 2026-12-05:
every root role on the subregistry `0xBB68d7F2041CC9bAA105ad693B0D98FC281c9fC4` except registering new names ([tx](https://sepolia.etherscan.io/tx/0x4ad65fd14ac9e4903afc9039a9e1a18bb34548ff877b056c62eead1d5b50ed1d)),
the right to replace `continuum-security.eth`'s subregistry in the `.eth` registry ([tx](https://sepolia.etherscan.io/tx/0x76fffc82a423e957b4d1908faf8337718e46765717151bb07626110d11a0bdad)),
and the right to grant the register role to anyone ([tx](https://sepolia.etherscan.io/tx/0x38fcb009ff9144d45c905f1b31a058d58037026c18043a5ceefe3c40b33ac61d)).
Live check: `roles(0, 0x7e65bE9732cb6623ebb832767c5F363486c63E9c)` on the subregistry = `0x1` (register new names only).

### ERC-8004 agents (Hedera testnet registry)

IdentityRegistry: `0x8004A818BFB912233c491871b3d84c89A494BD9e` = Hedera contract `0.0.7919997` ([HashScan](https://hashscan.io/testnet/contract/0.0.7919997))

| Agent | agentId | Registered by | Current owner (live `ownerOf`) | Registration tx | Transfers |
|---|---|---|---|---|---|
| Continuum | 330 | `0x4795cdd6c3933ad406fb246700f0563d865f46a3` | `0x4795cdd6c3933ad406fb246700f0563d865f46a3` | [tx](https://hashscan.io/testnet/transaction/0x564ee4dd3f5d626a687a3329733e6aee0700a22c9773f39e4e3d036389ca5a81) | none |
| Atlas | 331 | `0x317b775c4f851445fe5eef5d0c2da3b6753be555` | `0xbee4632b0b05a9bcd80a7e76254f96c34c86591c` (Atlas's ENS controller) | [tx](https://hashscan.io/testnet/transaction/0xfa3aea0870a41e64d55955b9a0463d3671dc71d53b2bd18e70221f8f0f201f76) | [transfer 1](https://hashscan.io/testnet/transaction/0x5aea14efba0793481e1705799e29b715fa2afad9081fa6edc948cf7661110c45) |

A transfer clears the token's `agentWallet` (ERC-8004).

Sepolia, same registry address:

| Agent | agentId | Current owner (live `ownerOf`) |
|---|---|---|
| Continuum | 11728 | `0x7e65be9732cb6623ebb832767c5f363486c63e9c` (Continuum's ENS controller) |
| Atlas | 11730 | `0xbee4632b0b05a9bcd80a7e76254f96c34c86591c` (Atlas's ENS controller) |


## Recovery exercises

Latest exercise job `job_09968d3031d842fb` (agent `atlas`, status **succeeded**):

| Step | Status | Title | Transaction |
|---|---|---|---|
| `customer.discover` | success | Atlas resolved continuum-security.eth on Sepolia ENS and found Continuum's service endpoint | - |
| `customer.pay` | success | Atlas received HTTP 402 and paid 5 HBAR over x402 on Hedera | [success](https://hashscan.io/testnet/transaction/0.0.7162784@1796499886.278918147) |
| `assess.start` | running | Assessing atlas.continuum-security.eth | - |
| `assess.done` | success | Assessment complete: score 100/100 (protected) | - |
| `exercise.leak` | running | Harness marks executor 0x4F4D8e9a6333CBfce19DFb0B58CDBAb7E3e20278 as leaked | - |
| `exercise.attack` | warning | Leaked key attempted a non-permitted withdrawal; the vault rejected it | [reverted](https://hashscan.io/testnet/transaction/0x16acf0ed644aebbbdd7f4e25ae714ddc2c096fa3fa9b7af739dd30114772cf64) |
| `monitor.incident` | warning | Incident inc_57d7f46b3ff94f86: credential compromise reported | - |
| `decide.done` | success | Decision: rotate_credentials (grok-4.5, policy allowed) | - |
| `exercise.provision` | running | Atlas provisions a fresh replacement executor key | - |
| `exercise.provision` | success | Replacement executor 0x1dB7eDC90D94d938655F1E3B4b2034f73e83B4E2 provisioned by Atlas | [success](https://hashscan.io/testnet/transaction/0.0.11743410@1796499900.924849543) |
| `policy.revalidate` | success | Policy approved the concrete replacement key | - |
| `guardian.rotate` | running | Guardian rotates the executor on the vault | - |
| `guardian.rotate` | success | Executor rotated: 0x4F4D8e9a6333CBfce19DFb0B58CDBAb7E3e20278 replaced by 0x1dB7eDC90D94d938655F1E3B4b2034f73e83B4E2 | [success](https://hashscan.io/testnet/transaction/0xd00e3af395be16bce84e3e8cf5a33dd765f1633ae4195aad35daa2f0e8919424) |
| `exercise.retired_key` | running | Retired key attempts a vault call (must revert) | - |
| `exercise.retired_key` | success | Vault rejected the retired key | [reverted](https://hashscan.io/testnet/transaction/0xb54ba56b471cdc62e6221ddc0903d76b4bc84e94facd5071451e7182d07783f9) |
| `exercise.permitted_payment` | running | New executor performs a permitted payment (0.1 HBAR) | - |
| `exercise.permitted_payment` | success | Permitted payment succeeded under the new key | [success](https://hashscan.io/testnet/transaction/0x05c8052192c34185c944347e780b6910407f7e88c6e96ced8c9d026700cb72fd) |
| `defi.read-market` | success | Read vault, 1 pool(s) and the HBAR/USD oracle | - |
| `defi.decide` | success | LLM proposed swap_hbar_to_token (confidence 0.72) | - |
| `defi.guard` | success | Guard approved the swap | - |
| `defi.execute` | success | Swap executed through the vault (swap_hbar_to_token) | [success](https://hashscan.io/testnet/transaction/0x315fbabd09da04589da309c27bc15c6211cbf59847f41ace9ea0386ff2fc80b8) |
| `defi.treasury` | success | Treasury cycle completed after recovery | - |
| `ens.update` | running | Updating ENS records on atlas.continuum-security.eth | - |
| `ens.update` | success | ENS execution record now names the new executor | [success](https://sepolia.etherscan.io/tx/0xc095e57fe6e526e98faee68c0e772e47a245784619bb64b8bb2e7550e9c356ef) |
| `pq.statement` | success | PQ credential statement issued for the new executor; hashes on HCS (seq 34) | [success](https://hashscan.io/testnet/transaction/0.0.11743330@1796499942.735846573) |
| `verify` | running | Independent verifier re-checks the chain | - |
| `verify` | success | Verification passed | - |
| `attest` | running | Issuing recovery attestation | - |
| `attest` | success | Attestation att_3b339923ca6148c7 issued | [success](https://hashscan.io/testnet/topic/0.0.11743343) |
| `ens.attestation` | success | ENS now points at the recovery attestation | [success](https://sepolia.etherscan.io/tx/0xd6ecc2a7d6069511dc52ecdfc6ea64e0a921d427b820750882bdfb595ec3754d) |
| `assess.start` | running | Assessing atlas.continuum-security.eth | - |
| `assess.done` | success | Assessment complete: score 100/100 (protected) | - |
| `assess.after` | info | Posture after recovery: score 100/100 (protected) | - |

Executor rotation and revocation events (mirror node contract logs, Hedera testnet):

| Vault | Event | Account | Transaction |
|---|---|---|---|
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | ExecutorRotated (new: 0x617bb52d9697032fbc95ad449f3965d799f70038) | `0xc6fc8e13c08d040c910eff1d63c17367926b06aa` | [tx](https://hashscan.io/testnet/transaction/0x8230377492de47d1b8edf365c26ac073d8054504a5a6d0d45b54f5c5a70be7d4) |
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | ExecutorRotated (new: 0x4c6bcfeaeb766780fd106c11a308fef67973ddf4) | `0x617bb52d9697032fbc95ad449f3965d799f70038` | [tx](https://hashscan.io/testnet/transaction/0x2e88934c3598341855f0307e90896df35bfe1443d3a6d387770d6780e7b7e859) |
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | ExecutorRotated (new: 0x79254e9e3216ac831043151d846932ce7ce490ba) | `0x4c6bcfeaeb766780fd106c11a308fef67973ddf4` | [tx](https://hashscan.io/testnet/transaction/0xa320f681b30615eac288dba252558284479b1ca44acbdf9dd1d689bdc44dc2b1) |
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | ExecutorRotated (new: 0xb7e86a4865504997089f2ee9fa6e0299a2874791) | `0x79254e9e3216ac831043151d846932ce7ce490ba` | [tx](https://hashscan.io/testnet/transaction/0x8d124003798489c2f413e5a4039812c8be18a13788cca007f22ffe4eb939c67d) |
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | ExecutorRotated (new: 0xde0f177333bb1e6cd1971fd583f4c89e58e7a758) | `0xb7e86a4865504997089f2ee9fa6e0299a2874791` | [tx](https://hashscan.io/testnet/transaction/0x8a4c4293a06f735d22bee9c60708d80c290d29180868ac78b91d0f09e54eb9b4) |
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | ExecutorRotated (new: 0xfbbcf8f73782bff4edd4d724a7459f5f8179b4e3) | `0xde0f177333bb1e6cd1971fd583f4c89e58e7a758` | [tx](https://hashscan.io/testnet/transaction/0x687c80357aeb789e09a339acf1ff9f23d68e9ea249e661bda6e883becb635890) |
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | ExecutorRotated (new: 0xeaa97606b81c6c503191fea2737e1fbf5a880f75) | `0xfbbcf8f73782bff4edd4d724a7459f5f8179b4e3` | [tx](https://hashscan.io/testnet/transaction/0xffed3a7e10d725956cfa4b753816775f14763456d6279a34a2c100ebb3874640) |
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | ExecutorRotated (new: 0x123a40b24038d05452317ecc502dfd1b9472a6f8) | `0xeaa97606b81c6c503191fea2737e1fbf5a880f75` | [tx](https://hashscan.io/testnet/transaction/0xf7b07fe4668e36aaadc1bd754666b7e65e4edb0e9ea1408f8d96e12385991595) |
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | ExecutorRotated (new: 0x76f8491192b1aa7fa443ab249e5566115c53e150) | `0x123a40b24038d05452317ecc502dfd1b9472a6f8` | [tx](https://hashscan.io/testnet/transaction/0x53d9554a3702a0b0265614255edb2ba3124c3f4a443a32c07fcb4322279874ce) |
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | ExecutorRotated (new: 0xf21c04e95b472f812a14aef687c151b5a0b47545) | `0x76f8491192b1aa7fa443ab249e5566115c53e150` | [tx](https://hashscan.io/testnet/transaction/0x238a451e6c045bba9e5ce9bf12c6334dab397ca9ff39a349f7975fd6ffc549e2) |
| `0xb0506ef4a755e37dbe77951530b8e633fb9de5f7` | ExecutorRotated (new: 0x4f4d8e9a6333cbfce19dfb0b58cdbab7e3e20278) | `0xf21c04e95b472f812a14aef687c151b5a0b47545` | [tx](https://hashscan.io/testnet/transaction/0x4ea3fbd61f70697ae4512a20547d12216923a3f66331adb6a0068fc7caf8eb79) |
| `0xb0506ef4a755e37dbe77951530b8e633fb9de5f7` | ExecutorRotated (new: 0x1db7edc90d94d938655f1e3b4b2034f73e83b4e2) | `0x4f4d8e9a6333cbfce19dfb0b58cdbab7e3e20278` | [tx](https://hashscan.io/testnet/transaction/0xd00e3af395be16bce84e3e8cf5a33dd765f1633ae4195aad35daa2f0e8919424) |
| `0x077128e0f8ac3c09e3a54352f9c86ab0446870c8` | ExecutorRotated (new: 0xb09a02245c6dac81513e0f6d8ba63aed9fefe78f) | `0xc6fc8e13c08d040c910eff1d63c17367926b06aa` | [tx](https://hashscan.io/testnet/transaction/0x76cbd449252e4736ed7ecd9296662142de4fe698e2c45b5f84db3e685a35f74e) |
| `0x077128e0f8ac3c09e3a54352f9c86ab0446870c8` | ExecutorRotated (new: 0x9baa908b2168e3d33eb46a68a04084fe15a74d83) | `0xb09a02245c6dac81513e0f6d8ba63aed9fefe78f` | [tx](https://hashscan.io/testnet/transaction/0x5357fe63ed455dc40ad2436b4690451fb39518b76ccd08bae51782d12bc88679) |

## Attestations (HCS, Hedera testnet)

The result is the one recorded when the attestation was issued. Attestations issued before the
`vault` and refused-call fields existed are marked: today's verifier needs those fields, so they
do not re-verify as passed. Re-check a current one at /check.

### `att_3b339923ca6148c7` (agent `atlas`, result **passed**, issued 2026-12-05T19:45:54.568Z)

| Evidence | Link |
|---|---|
| HCS message | [topic 0.0.11743343 seq 35](https://hashscan.io/testnet/topic/0.0.11743343) |
| Revocation tx | [success](https://hashscan.io/testnet/transaction/0xd00e3af395be16bce84e3e8cf5a33dd765f1633ae4195aad35daa2f0e8919424) |
| Replacement tx | [success](https://hashscan.io/testnet/transaction/0xd00e3af395be16bce84e3e8cf5a33dd765f1633ae4195aad35daa2f0e8919424) |
| Verification tx (permitted action by replacement) | [success](https://hashscan.io/testnet/transaction/0x05c8052192c34185c944347e780b6910407f7e88c6e96ced8c9d026700cb72fd) |
| Rejected old-authority tx | [reverted](https://hashscan.io/testnet/transaction/0xb54ba56b471cdc62e6221ddc0903d76b4bc84e94facd5071451e7182d07783f9) |
| ENS update tx (Sepolia) | [success](https://sepolia.etherscan.io/tx/0xc095e57fe6e526e98faee68c0e772e47a245784619bb64b8bb2e7550e9c356ef) |
| Refused call by the leaked key | [reverted](https://hashscan.io/testnet/transaction/0x16acf0ed644aebbbdd7f4e25ae714ddc2c096fa3fa9b7af739dd30114772cf64) |

### `att_657868fde92a4784` (agent `atlas`, result **passed**, issued 2026-12-05T19:35:56.127Z)

| Evidence | Link |
|---|---|
| HCS message | [topic 0.0.11743343 seq 32](https://hashscan.io/testnet/topic/0.0.11743343) |
| Revocation tx | [success](https://hashscan.io/testnet/transaction/0x4ea3fbd61f70697ae4512a20547d12216923a3f66331adb6a0068fc7caf8eb79) |
| Replacement tx | [success](https://hashscan.io/testnet/transaction/0x4ea3fbd61f70697ae4512a20547d12216923a3f66331adb6a0068fc7caf8eb79) |
| Verification tx (permitted action by replacement) | [success](https://hashscan.io/testnet/transaction/0x856ffa9af55c3dc1a98be6011348b95a1383a34903e4490b8efa28a7d1f13e0f) |
| Rejected old-authority tx | [reverted](https://hashscan.io/testnet/transaction/0xf2685a373171c7104416f38c6aac95d66f75c3db49c93261603ecd8d6dd131c6) |
| ENS update tx (Sepolia) | [success](https://sepolia.etherscan.io/tx/0x460e4fdbb5fa69d1b87efdb1024b18d2dfc7000c495fbc720ced438abb4c378c) |
| Refused call by the leaked key | [reverted](https://hashscan.io/testnet/transaction/0x1ed7e8351b043b2c8fef8128f7a1aae4ab3e00872943614225f949e1721b7905) |

### `att_cf337c56fe0d4d89` (agent `atlas`, result **passed**, issued 2026-12-05T14:28:20.352Z)

| Evidence | Link |
|---|---|
| HCS message | [topic 0.0.11743343 seq 29](https://hashscan.io/testnet/topic/0.0.11743343) |
| Revocation tx | [success](https://hashscan.io/testnet/transaction/0x238a451e6c045bba9e5ce9bf12c6334dab397ca9ff39a349f7975fd6ffc549e2) |
| Replacement tx | [success](https://hashscan.io/testnet/transaction/0x238a451e6c045bba9e5ce9bf12c6334dab397ca9ff39a349f7975fd6ffc549e2) |
| Verification tx (permitted action by replacement) | [success](https://hashscan.io/testnet/transaction/0x6d05476925d1570548dee3f816d33e7811376de56db9d97e759cc04c34baf999) |
| Rejected old-authority tx | [reverted](https://hashscan.io/testnet/transaction/0x0db7d6bdce1c7e314578c89abff0acacd50dc4646f97ddbf7a55c57fb411cbd7) |
| ENS update tx (Sepolia) | [success](https://sepolia.etherscan.io/tx/0x80350338ff5b8fc869a086863eb986ebd313c5bc53c1c4d467cbdb959fdf328c) |
| Refused call by the leaked key | [reverted](https://hashscan.io/testnet/transaction/0x27aed155431189dca0bf3778d5dc4161a2ccef1c4b56ce2a0226bb2317d1b466) |

### `att_cabd1fd5c4814f26` (agent `atlas`, result **failed**, issued 2026-12-05T14:17:45.960Z)

| Evidence | Link |
|---|---|
| HCS message | [topic 0.0.11743343 seq 27](https://hashscan.io/testnet/topic/0.0.11743343) |
| Revocation tx | [success](https://hashscan.io/testnet/transaction/0x53d9554a3702a0b0265614255edb2ba3124c3f4a443a32c07fcb4322279874ce) |
| Replacement tx | [success](https://hashscan.io/testnet/transaction/0x53d9554a3702a0b0265614255edb2ba3124c3f4a443a32c07fcb4322279874ce) |
| Verification tx (permitted action by replacement) | [success](https://hashscan.io/testnet/transaction/0x2553753f8fe321702be9b79e6a7f860a36ce8c69cbe5b577ceb1f1d52a5b2728) |
| Rejected old-authority tx | [reverted](https://hashscan.io/testnet/transaction/0x2d6bb2590f6f0995ed2d6d761abb65bbaa2ae313ad5f5dcd8e56a281e86c952c) |
| ENS update tx (Sepolia) | [success](https://sepolia.etherscan.io/tx/0xcf5570fbb0bef250e055041dce4d6d775385ed6c9f9191baa80c629f6ddb7e33) |
| Refused call by the leaked key | [reverted](https://hashscan.io/testnet/transaction/0xdd2101a81807705c14b442d9de74b61feb0a4fc19e8703264fa03f0c8c2c65d9) |

### `att_283164d8e49d488b` (agent `atlas`, result **passed**, issued 2026-12-05T13:45:54.371Z)

| Evidence | Link |
|---|---|
| HCS message | [topic 0.0.11743343 seq 25](https://hashscan.io/testnet/topic/0.0.11743343) |
| Revocation tx | [success](https://hashscan.io/testnet/transaction/0xf7b07fe4668e36aaadc1bd754666b7e65e4edb0e9ea1408f8d96e12385991595) |
| Replacement tx | [success](https://hashscan.io/testnet/transaction/0xf7b07fe4668e36aaadc1bd754666b7e65e4edb0e9ea1408f8d96e12385991595) |
| Verification tx (permitted action by replacement) | [success](https://hashscan.io/testnet/transaction/0x1629a3cc3192e0b45c6768bb3bce0c2758dead6ce5eca5423db290384da7ce8c) |
| Rejected old-authority tx | [reverted](https://hashscan.io/testnet/transaction/0x77179b8350e4825b884ff0ab3e7a6d0fbbf2a3521eb068c4237058107dc568f6) |
| ENS update tx (Sepolia) | [success](https://sepolia.etherscan.io/tx/0x275b0948a506946dc956496ab5bee94d4fcc10d786e20b317627c815e9167a60) |
| Refused call by the leaked key | [reverted](https://hashscan.io/testnet/transaction/0xf24e932134b61004739285dc3e2f154181d5ea0c68b9b6346ad4aff6be2d998f) |

### `att_bd1876b4703b4aa1` (agent `atlas`, result **passed**, issued 2026-12-05T12:11:44.989Z)

| Evidence | Link |
|---|---|
| HCS message | [topic 0.0.11743343 seq 23](https://hashscan.io/testnet/topic/0.0.11743343) |
| Revocation tx | [success](https://hashscan.io/testnet/transaction/0xffed3a7e10d725956cfa4b753816775f14763456d6279a34a2c100ebb3874640) |
| Replacement tx | [success](https://hashscan.io/testnet/transaction/0xffed3a7e10d725956cfa4b753816775f14763456d6279a34a2c100ebb3874640) |
| Verification tx (permitted action by replacement) | [success](https://hashscan.io/testnet/transaction/0xe122423728056b9d7298a421a5bda8cfa4ed0d49f802e42735d94396ec5a5062) |
| Rejected old-authority tx | [reverted](https://hashscan.io/testnet/transaction/0xe7ca9dddaa2a29b9dba8b9f0a9e94b7067dbfcb663ccf7184d9f0b5239d1faaa) |
| ENS update tx (Sepolia) | [success](https://sepolia.etherscan.io/tx/0xdbb6eaa56f0990f4a0b18ddf43019ca96cce8bee7849481cdbfe4a592317f884) |
| Refused call by the leaked key | [reverted](https://hashscan.io/testnet/transaction/0x68847c4af5b1c09b534362070f8646bd02177120d5990e6330acff06a4d3c463) |

### `att_a5af7906c2424f61` (agent `atlas`, recorded result **passed**, issued before the vault and refused-call fields, does not re-verify today, issued 2026-12-05T11:35:32.200Z)

| Evidence | Link |
|---|---|
| HCS message | [topic 0.0.11743343 seq 21](https://hashscan.io/testnet/topic/0.0.11743343) |
| Revocation tx | [success](https://hashscan.io/testnet/transaction/0x687c80357aeb789e09a339acf1ff9f23d68e9ea249e661bda6e883becb635890) |
| Replacement tx | [success](https://hashscan.io/testnet/transaction/0x687c80357aeb789e09a339acf1ff9f23d68e9ea249e661bda6e883becb635890) |
| Verification tx (permitted action by replacement) | [success](https://hashscan.io/testnet/transaction/0xe80b49f31da4704a6973161f6f5582e450ed72dbca60796557d26a4aa0279cb0) |
| Rejected old-authority tx | [reverted](https://hashscan.io/testnet/transaction/0xbd5bbb787bcd62b63976cafb096b5c8f96a3f477c4843261499a8bb44af615f2) |
| ENS update tx (Sepolia) | [success](https://sepolia.etherscan.io/tx/0x20d411caee42296c93d987915c002828cf12763dd6f75f89151186ab494e7d55) |

### `att_3699cbc5511c4c6c` (agent `atlas`, recorded result **passed**, issued before the vault and refused-call fields, does not re-verify today, issued 2026-12-05T11:26:19.421Z)

| Evidence | Link |
|---|---|
| HCS message | [topic 0.0.11743343 seq 18](https://hashscan.io/testnet/topic/0.0.11743343) |
| Revocation tx | [success](https://hashscan.io/testnet/transaction/0x8a4c4293a06f735d22bee9c60708d80c290d29180868ac78b91d0f09e54eb9b4) |
| Replacement tx | [success](https://hashscan.io/testnet/transaction/0x8a4c4293a06f735d22bee9c60708d80c290d29180868ac78b91d0f09e54eb9b4) |
| Verification tx (permitted action by replacement) | [success](https://hashscan.io/testnet/transaction/0xd35cd440d2a43a884af27591cb9ca098d7af7d38c398337371b22b8c053e7ba4) |
| Rejected old-authority tx | [reverted](https://hashscan.io/testnet/transaction/0x80c140be78ea278a07501cce1cbb4c2df43080f1ee44bb4146876e55db2304bc) |
| ENS update tx (Sepolia) | [success](https://sepolia.etherscan.io/tx/0xb5d15f140a57aecd43745ca8edaf274233cceaa06c031c3afc3d7f92730084f5) |

### `att_d3d91abe83224e22` (agent `atlas`, recorded result **passed**, issued before the vault and refused-call fields, does not re-verify today, issued 2026-12-05T10:59:55.751Z)

| Evidence | Link |
|---|---|
| HCS message | [topic 0.0.11743343 seq 15](https://hashscan.io/testnet/topic/0.0.11743343) |
| Revocation tx | [success](https://hashscan.io/testnet/transaction/0x8d124003798489c2f413e5a4039812c8be18a13788cca007f22ffe4eb939c67d) |
| Replacement tx | [success](https://hashscan.io/testnet/transaction/0x8d124003798489c2f413e5a4039812c8be18a13788cca007f22ffe4eb939c67d) |
| Verification tx (permitted action by replacement) | [success](https://hashscan.io/testnet/transaction/0x0761f6e86493f97f8e2a36905f63bca5811ae214094c8f6796764f7849c583b0) |
| Rejected old-authority tx | [reverted](https://hashscan.io/testnet/transaction/0xd6854427acb553292dd810bae627a079f4132f1425b0dc287255c169d334e0ec) |
| ENS update tx (Sepolia) | [success](https://sepolia.etherscan.io/tx/0x2f4dc2e4a6da3553f5ee72bc06a3ba1ebf9c5c3fb5836f5f2cc4e6a22d8e1daa) |

### `att_2628dfd5068f4fb8` (agent `atlas`, recorded result **passed**, issued before the vault and refused-call fields, does not re-verify today, issued 2026-12-05T10:42:20.252Z)

| Evidence | Link |
|---|---|
| HCS message | [topic 0.0.11743343 seq 12](https://hashscan.io/testnet/topic/0.0.11743343) |
| Revocation tx | [success](https://hashscan.io/testnet/transaction/0xa320f681b30615eac288dba252558284479b1ca44acbdf9dd1d689bdc44dc2b1) |
| Replacement tx | [success](https://hashscan.io/testnet/transaction/0xa320f681b30615eac288dba252558284479b1ca44acbdf9dd1d689bdc44dc2b1) |
| Verification tx (permitted action by replacement) | [success](https://hashscan.io/testnet/transaction/0x63f2404097c6ad9a2eaaad72139b3a6f0a4b6d8c9ad892df527d33cfa239dac8) |
| Rejected old-authority tx | [reverted](https://hashscan.io/testnet/transaction/0x250da49a9d510d29b45b71e419bdc528b722eb17c6b1c45692daaae6b6cc5f17) |
| ENS update tx (Sepolia) | [success](https://sepolia.etherscan.io/tx/0xf135753bcbb7c955dd957d203e1af955338639f159e58c0ce990999051ccebb0) |

### `att_7602f8f7f25a4285` (agent `atlas`, recorded result **failed**, issued before the vault and refused-call fields, does not re-verify today, issued 2026-12-05T10:29:17.681Z)

| Evidence | Link |
|---|---|
| HCS message | [topic 0.0.11743343 seq 9](https://hashscan.io/testnet/topic/0.0.11743343) |
| Revocation tx | [success](https://hashscan.io/testnet/transaction/0x2e88934c3598341855f0307e90896df35bfe1443d3a6d387770d6780e7b7e859) |
| Replacement tx | [success](https://hashscan.io/testnet/transaction/0x2e88934c3598341855f0307e90896df35bfe1443d3a6d387770d6780e7b7e859) |
| Verification tx (permitted action by replacement) | [success](https://hashscan.io/testnet/transaction/0xa857aacc19cdf2bd1c3936e89b3d1911a953fd9c297383096ff1007dfa3cc9f7) |
| Rejected old-authority tx | [reverted](https://hashscan.io/testnet/transaction/0x742c6cd78d1c32342f5033e94180dfb5fae52eaa8dbf37f06f3035e3076f6442) |
| ENS update tx (Sepolia) | [success](https://sepolia.etherscan.io/tx/0x9013f531b360a7b7120c0b30d26611fa2d6f49273fae763be40c7b4c992b1fdf) |

## Revenue and costs

As of 2026-12-05T19:47:20.095Z. Revenue: external **0 HBAR**, demo **68 HBAR**. Expenses: paid inputs **0.76 HBAR**, network fees **3.40237641 HBAR**.

| Direction | Service | Amount | Counterparty | Settlement | Transaction |
|---|---|---|---|---|---|
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | pending | [0.0.7162784@179649...](https://hashscan.io/testnet/transaction/0.0.7162784@1796499959.860429381) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | pending | [0.0.7162784@179649...](https://hashscan.io/testnet/transaction/0.0.7162784@1796499892.956110768) |
| revenue | recovery_exercise | 5 HBAR | demo (builder account (env)) | settled | [0.0.7162784@179649...](https://hashscan.io/testnet/transaction/0.0.7162784@1796499886.278918147) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179649...](https://hashscan.io/testnet/transaction/0.0.7162784@1796499360.121073459) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179649...](https://hashscan.io/testnet/transaction/0.0.7162784@1796499284.906215011) |
| revenue | recovery_exercise | 5 HBAR | demo (builder account (env)) | settled | [0.0.7162784@179649...](https://hashscan.io/testnet/transaction/0.0.7162784@1796499281.945380759) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179648...](https://hashscan.io/testnet/transaction/0.0.7162784@1796480904.130065850) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179648...](https://hashscan.io/testnet/transaction/0.0.7162784@1796480842.234813694) |
| revenue | recovery_exercise | 5 HBAR | demo (builder account (env)) | settled | [0.0.7162784@179648...](https://hashscan.io/testnet/transaction/0.0.7162784@1796480833.857412891) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179648...](https://hashscan.io/testnet/transaction/0.0.7162784@1796480396.051511827) |
| revenue | recovery_exercise | 5 HBAR | demo (builder account (env)) | settled | [0.0.7162784@179648...](https://hashscan.io/testnet/transaction/0.0.7162784@1796480388.925844392) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179648...](https://hashscan.io/testnet/transaction/0.0.7162784@1796480278.914671356) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179648...](https://hashscan.io/testnet/transaction/0.0.7162784@1796480204.731918455) |
| revenue | recovery_exercise | 5 HBAR | demo (builder account (env)) | settled | [0.0.7162784@179648...](https://hashscan.io/testnet/transaction/0.0.7162784@1796480197.165904747) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179647...](https://hashscan.io/testnet/transaction/0.0.7162784@1796478358.307023606) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179647...](https://hashscan.io/testnet/transaction/0.0.7162784@1796478273.914862309) |
| revenue | recovery_exercise | 5 HBAR | demo (builder account (env)) | settled | [0.0.7162784@179647...](https://hashscan.io/testnet/transaction/0.0.7162784@1796478267.752418919) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179647...](https://hashscan.io/testnet/transaction/0.0.7162784@1796472717.553343024) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179647...](https://hashscan.io/testnet/transaction/0.0.7162784@1796472630.078446602) |
| revenue | recovery_exercise | 5 HBAR | demo (builder account (env)) | settled | [0.0.7162784@179647...](https://hashscan.io/testnet/transaction/0.0.7162784@1796472623.291395784) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179647...](https://hashscan.io/testnet/transaction/0.0.7162784@1796470547.820852349) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179647...](https://hashscan.io/testnet/transaction/0.0.7162784@1796470455.290117965) |
| revenue | recovery_exercise | 5 HBAR | demo (builder account (env)) | settled | [0.0.7162784@179647...](https://hashscan.io/testnet/transaction/0.0.7162784@1796470450.992497117) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179646...](https://hashscan.io/testnet/transaction/0.0.7162784@1796469998.615453369) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179646...](https://hashscan.io/testnet/transaction/0.0.7162784@1796469909.757114218) |
| revenue | recovery_exercise | 5 HBAR | demo (builder account (env)) | settled | [0.0.7162784@179646...](https://hashscan.io/testnet/transaction/0.0.7162784@1796469901.099272042) |
| revenue | security_assessment | 1 HBAR | demo (builder account (env)) | settled | [0.0.7162784@179646...](https://hashscan.io/testnet/transaction/0.0.7162784@1796468977.916043497) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179646...](https://hashscan.io/testnet/transaction/0.0.7162784@1796468398.992700666) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179646...](https://hashscan.io/testnet/transaction/0.0.7162784@1796468335.810670425) |
| revenue | recovery_exercise | 5 HBAR | demo (builder account (env)) | settled | [0.0.7162784@179646...](https://hashscan.io/testnet/transaction/0.0.7162784@1796468324.657027476) |
| revenue | security_assessment | 1 HBAR | demo (builder account (env)) | settled | [0.0.7162784@179646...](https://hashscan.io/testnet/transaction/0.0.7162784@1796467778.345007370) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179646...](https://hashscan.io/testnet/transaction/0.0.7162784@1796467344.134076520) |
| expense | external_input | 0.01 HBAR | external (external: first funded by 0.0.11715199, no builder link (creation sponsored by payer of 0.0.11715199-1796318464-867231311)) | settled | [0.0.7162784@179646...](https://hashscan.io/testnet/transaction/0.0.7162784@1796467269.764705673) |
| revenue | recovery_exercise | 5 HBAR | demo (builder account (env)) | settled | [0.0.7162784@179646...](https://hashscan.io/testnet/transaction/0.0.7162784@1796467265.461665658) |
| revenue | security_assessment | 1 HBAR | demo (demo (builder-controlled account)) | settled | [0.0.7162784@179646...](https://hashscan.io/testnet/transaction/0.0.7162784@1796466876.378622732) |
| revenue | recovery_exercise | 5 HBAR | demo (demo (builder-controlled account)) | settled | [0.0.7162784@179646...](https://hashscan.io/testnet/transaction/0.0.7162784@1796466486.506360599) |
| revenue | recovery_exercise | 5 HBAR | demo (demo (builder-controlled account)) | settled | [0.0.7162784@179646...](https://hashscan.io/testnet/transaction/0.0.7162784@1796466258.491648867) |

## DeFi actions (Hedera testnet)

| Vault | Action | Target | Amount in | Amount out | Transaction |
|---|---|---|---|---|---|
| `0x8eea840badea6049e5161079515c22669c5356a9` | `SWAP_HBAR_FOR_TOKENS` | USDC (`0x0000000000000000000000000000000000068cda`) | 2 HBAR | 6307 (token base units) | [tx](https://hashscan.io/testnet/transaction/0x6726f3a9c64c1585ec5ea7a389eda3fd2d94eae91b0eb12b0e16bc492922b6fa) |
| `0x8eea840badea6049e5161079515c22669c5356a9` | `SWAP_TOKENS_FOR_HBAR` | USDC (`0x0000000000000000000000000000000000068cda`) | 3000 (token base units) | 0.94680301 HBAR | [tx](https://hashscan.io/testnet/transaction/0xaa03d98abab8c763969a7c3a139f866cbef685576772cf3a8d5e9fd9c0b39d10) |
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | `SWAP_HBAR_FOR_TOKENS` | USDC (`0x0000000000000000000000000000000000068cda`) | 2 HBAR | 6291 (token base units) | [tx](https://hashscan.io/testnet/transaction/0x9e1674f634184b656e8685fc00862bd2fc556f742e56aff8fae166ac94c04f82) |
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | `SWAP_HBAR_FOR_TOKENS` | USDC (`0x0000000000000000000000000000000000068cda`) | 2 HBAR | 6260 (token base units) | [tx](https://hashscan.io/testnet/transaction/0xb304ec9acedf2c9e99d41bb36e73bedac4df48e189d8c245f3ad4caa6300eeee) |
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | `SWAP_HBAR_FOR_TOKENS` | USDC (`0x0000000000000000000000000000000000068cda`) | 2 HBAR | 6230 (token base units) | [tx](https://hashscan.io/testnet/transaction/0xd13a4186cac47d7c5cd73ab2416cd19d365450f2d12a797d632818f218e4ac3d) |
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | `SWAP_HBAR_FOR_TOKENS` | USDC (`0x0000000000000000000000000000000000068cda`) | 2 HBAR | 6200 (token base units) | [tx](https://hashscan.io/testnet/transaction/0xb56254f819ed999ec75f06839fd8d33beb5a66334f3eb57b1c00b3f2483370df) |
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | `SWAP_HBAR_FOR_TOKENS` | USDC (`0x0000000000000000000000000000000000068cda`) | 1 HBAR | 3089 (token base units) | [tx](https://hashscan.io/testnet/transaction/0xcea1c9cf6126edbcf844ecc2b191be0bbffb4149970868494fb1d5b1f610aacf) |
| `0xb0506ef4a755e37dbe77951530b8e633fb9de5f7` | `SWAP_HBAR_FOR_TOKENS` | USDC (`0x0000000000000000000000000000000000068cda`) | 1 HBAR | 11240 (token base units) | [tx](https://hashscan.io/testnet/transaction/0x4ef98bbf221b7697fd2c43cabdb82168d0f89df4091198e926b5c308148da02e) |
| `0xb0506ef4a755e37dbe77951530b8e633fb9de5f7` | `SWAP_HBAR_FOR_TOKENS` | USDC (`0x0000000000000000000000000000000000068cda`) | 1 HBAR | 10919 (token base units) | [tx](https://hashscan.io/testnet/transaction/0x315fbabd09da04589da309c27bc15c6211cbf59847f41ace9ea0386ff2fc80b8) |
| `0xfb5995f10ba5e4307e9a6b381cdd710573b9d439` | `SWAP_HBAR_FOR_TOKENS` | USDC (`0x0000000000000000000000000000000000068cda`) | 2 HBAR | 6354 (token base units) | [tx](https://hashscan.io/testnet/transaction/0x85ca3bc79c3ce501ea6d344baa7d46deaee411f6f17a1a029ddb06196be77c9f) |
| `0xfb5995f10ba5e4307e9a6b381cdd710573b9d439` | `SWAP_TOKENS_FOR_HBAR` | USDC (`0x0000000000000000000000000000000000068cda`) | 3000 (token base units) | 0.93981792 HBAR | [tx](https://hashscan.io/testnet/transaction/0xec819c7f0a850f0dc33867bc9ba380f47ed4fe71d37c8fec30f5b72ecf222882) |
| `0xfb5995f10ba5e4307e9a6b381cdd710573b9d439` | `SWAP_HBAR_FOR_TOKENS` | USDC (`0x0000000000000000000000000000000000068cda`) | 2 HBAR | 6337 (token base units) | [tx](https://hashscan.io/testnet/transaction/0x0f3aeed7713496559aface39ec39a8584359919d6c6855368f1895cf8386e517) |
