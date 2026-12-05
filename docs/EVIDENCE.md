# Evidence manifest

Generated: 2026-12-05T10:53:17.436Z by `scripts/evidence.ts` (all inputs read live).

Networks: **Hedera testnet** (chainId 296) and **Sepolia** (chainId 11155111). Testnets only; no mainnet value is involved anywhere below.

Continuum API: `https://continuum.benedictaltier.com` (reachable)

## Contracts

| Package | Contract (Hedera testnet) | HashScan | Deploy tx | Sourcify |
|---|---|---|---|---|
| contracts (hedera-testnet-defi.json) | `0x8eea840badea6049e5161079515c22669c5356a9` | [contract](https://hashscan.io/testnet/contract/0x8eea840badea6049e5161079515c22669c5356a9) | [tx](https://hashscan.io/testnet/transaction/0xe7080dc0d1888a129c6c7c9a1333ff7add70c1a1f3a357bfe3097256da1a0cc8) | not verified |
| contracts (hedera-testnet-final.json) | `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | [contract](https://hashscan.io/testnet/contract/0xaa371836a5af0f049e32be72ddeb81a865610b4a) | [tx](https://hashscan.io/testnet/transaction/0xe2f2a3dfc1f21acede3c660eb691e019f7cab396cdf5ff8e92a0d17a5b0added) | [match (match creation)](https://sourcify.dev/#/lookup/0xaa371836a5af0f049e32be72ddeb81a865610b4a) |
| contracts (hedera-testnet.json) | `0x077128e0f8ac3c09e3a54352f9c86ab0446870c8` | [contract](https://hashscan.io/testnet/contract/0x077128e0f8ac3c09e3a54352f9c86ab0446870c8) | [tx](https://hashscan.io/testnet/transaction/0x535c575157bca6f43e9d0225c360fc305953182daecf2352305d81a53888f4cb) | [match (match creation)](https://sourcify.dev/#/lookup/0x077128e0f8ac3c09e3a54352f9c86ab0446870c8) |
| defi (defi-vault.json) | `0xfb5995f10ba5e4307e9a6b381cdd710573b9d439` | [contract](https://hashscan.io/testnet/contract/0xfb5995f10ba5e4307e9a6b381cdd710573b9d439) | [tx](https://hashscan.io/testnet/transaction/0x3cc714df015e0c6b41df5c609e2c363688e6fae9e6007f9421cf7ad2d2cb7040) | not verified |

Sourcify status (Hedera testnet, chain 296) for every deployment file:

| Deployment | Contract | Match | Creation | Runtime |
|---|---|---|---|---|
| contracts/hedera-testnet-defi.json | `0x8eea840badea6049e5161079515c22669c5356a9` | not verified | - | - |
| contracts/hedera-testnet-final.json | `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | match | match | match |
| contracts/hedera-testnet.json | `0x077128e0f8ac3c09e3a54352f9c86ab0446870c8` | match | match | match |
| defi/defi-vault.json | `0xfb5995f10ba5e4307e9a6b381cdd710573b9d439` | not verified | - | - |

## Accounts (Hedera testnet)

| Role | Id / address | Link |
|---|---|---|
| Continuum business account (x402 payTo, purchases, HCS) | `0.0.11743330` | [account](https://hashscan.io/testnet/account/0.0.11743330) |
| Continuum guardian (freeze / revoke / rotate only) | `0.0.11743331` | [account](https://hashscan.io/testnet/account/0.0.11743331) |
| HCS attestation topic | `0.0.11743343` (12 messages on mirror node) | [topic](https://hashscan.io/testnet/topic/0.0.11743343) |

## Identity

### ENS names (Sepolia testnet)

| Item | Value | Links |
|---|---|---|
| ENS name (Continuum) | `continuum-security.eth` | [app.ens.domains](https://app.ens.domains/continuum-security.eth?chain=sepolia), [Etherscan](https://sepolia.etherscan.io/enslookup-search?search=continuum-security.eth) |
| ENS name (Atlas) | `atlas.continuum-security.eth` | [app.ens.domains](https://app.ens.domains/atlas.continuum-security.eth?chain=sepolia), [Etherscan](https://sepolia.etherscan.io/enslookup-search?search=atlas.continuum-security.eth) |

Continuum's ENS controller gave up its parent powers over existing subnames such as `atlas`
(2026-12-05): every root role on the subregistry `0xBB68d7F2041CC9bAA105ad693B0D98FC281c9fC4` except
registering new names ([tx](https://sepolia.etherscan.io/tx/0x4ad65fd14ac9e4903afc9039a9e1a18bb34548ff877b056c62eead1d5b50ed1d)),
and the right to replace `continuum-security.eth`'s subregistry in the `.eth` registry
([tx](https://sepolia.etherscan.io/tx/0x76fffc82a423e957b4d1908faf8337718e46765717151bb07626110d11a0bdad)).
Check with `roles(0, 0x7e65bE9732cb6623ebb832767c5F363486c63E9c)` on the subregistry.

### ERC-8004 agents (Hedera testnet registry)

IdentityRegistry: `0x8004A818BFB912233c491871b3d84c89A494BD9e` = Hedera contract `0.0.7919997` ([HashScan](https://hashscan.io/testnet/contract/0.0.7919997))

| Agent | agentId | Owner | Registration tx |
|---|---|---|---|
| Continuum | 330 | `0x4795cdd6c3933ad406fb246700f0563d865f46a3` | [tx](https://hashscan.io/testnet/transaction/0x564ee4dd3f5d626a687a3329733e6aee0700a22c9773f39e4e3d036389ca5a81) |
| Atlas | 331 | `0xbee4632b0b05a9bcd80a7e76254f96c34c86591c` (Atlas's ENS controller, since 2026-12-05; [transfer](https://hashscan.io/testnet/transaction/0x5aea14efba0793481e1705799e29b715fa2afad9081fa6edc948cf7661110c45)) | [tx](https://hashscan.io/testnet/transaction/0xfa3aea0870a41e64d55955b9a0463d3671dc71d53b2bd18e70221f8f0f201f76) |


## Recovery exercises

Latest exercise job `job_4c978c43e8a0422c` (agent `atlas`, status **succeeded**):

| Step | Status | Title | Transaction |
|---|---|---|---|
| `customer.discover` | success | Atlas resolved continuum-security.eth on Sepolia ENS and found Continuum's service endpoint | - |
| `customer.pay` | success | Atlas received HTTP 402 and paid 5 HBAR over x402 on Hedera | [success](https://hashscan.io/testnet/transaction/0.0.7162784@1796467265.461665658) |
| `assess.start` | running | Assessing atlas.continuum-security.eth | - |
| `assess.done` | success | Assessment complete: score 88/100 (at_risk) | - |
| `exercise.leak` | running | Harness marks executor 0x4C6BCFeAeb766780fD106C11a308Fef67973ddf4 as leaked | - |
| `exercise.attack` | warning | Leaked key attempted a non-permitted withdrawal; the vault rejected it | [reverted](https://hashscan.io/testnet/transaction/0x964a4a15c1e1dcbf694b74368190c24dc8fdcf9931c8f72f6fdff7432d83d8b2) |
| `monitor.incident` | warning | Incident inc_56c280e33e9046ca: credential compromise reported | - |
| `decide.done` | success | Decision: rotate_credentials (grok-4.5, policy allowed) | - |
| `exercise.provision` | running | Atlas provisions a fresh replacement executor key | - |
| `exercise.provision` | success | Replacement executor 0x79254e9e3216AC831043151D846932Ce7CE490Ba provisioned by Atlas | [success](https://hashscan.io/testnet/transaction/0.0.11743410@1796467289.677491569) |
| `policy.revalidate` | success | Policy approved the concrete replacement key | - |
| `guardian.rotate` | running | Guardian rotates the executor on the vault | - |
| `guardian.rotate` | success | Executor rotated: 0x4C6BCFeAeb766780fD106C11a308Fef67973ddf4 replaced by 0x79254e9e3216AC831043151D846932Ce7CE490Ba | [success](https://hashscan.io/testnet/transaction/0xa320f681b30615eac288dba252558284479b1ca44acbdf9dd1d689bdc44dc2b1) |
| `exercise.retired_key` | running | Retired key attempts a vault call (must revert) | - |
| `exercise.retired_key` | success | Vault rejected the retired key | [reverted](https://hashscan.io/testnet/transaction/0x250da49a9d510d29b45b71e419bdc528b722eb17c6b1c45692daaae6b6cc5f17) |
| `exercise.permitted_payment` | running | New executor performs a permitted payment (0.1 HBAR) | - |
| `exercise.permitted_payment` | success | Permitted payment succeeded under the new key | [success](https://hashscan.io/testnet/transaction/0x63f2404097c6ad9a2eaaad72139b3a6f0a4b6d8c9ad892df527d33cfa239dac8) |
| `defi.read-market` | success | Read vault, 1 pool(s) and the HBAR/USD oracle | - |
| `defi.decide` | success | LLM proposed swap_hbar_to_token (confidence 0.82) | - |
| `defi.guard` | success | Guard approved the swap | - |
| `defi.execute` | success | Swap executed through the vault (swap_hbar_to_token) | [success](https://hashscan.io/testnet/transaction/0xb304ec9acedf2c9e99d41bb36e73bedac4df48e189d8c245f3ad4caa6300eeee) |
| `defi.treasury` | success | Treasury cycle completed after recovery | - |
| `ens.update` | running | Updating ENS records on atlas.continuum-security.eth | - |
| `ens.update` | success | ENS execution record now names the new executor | [success](https://sepolia.etherscan.io/tx/0xf135753bcbb7c955dd957d203e1af955338639f159e58c0ce990999051ccebb0) |
| `pq.statement` | success | PQ credential statement issued for the new executor; hashes on HCS (seq 11) | [success](https://hashscan.io/testnet/transaction/0.0.11743330@1796467330.621023825) |
| `verify` | running | Independent verifier re-checks the chain | - |
| `verify` | success | Verification passed | - |
| `attest` | running | Issuing recovery attestation | - |
| `attest` | success | Attestation att_2628dfd5068f4fb8 issued | [success](https://hashscan.io/testnet/topic/0.0.11743343) |
| `ens.attestation` | success | ENS now points at the recovery attestation | [success](https://sepolia.etherscan.io/tx/0x22a8b22a22364bedc61100566abe9bd791f8e91a2f2211a0be9b413e6a66f7fc) |
| `assess.start` | running | Assessing atlas.continuum-security.eth | - |
| `assess.done` | success | Assessment complete: score 88/100 (at_risk) | - |
| `assess.after` | info | Posture after recovery: score 88/100 (at_risk) | - |

Executor rotation and revocation events (mirror node contract logs, Hedera testnet):

| Vault | Event | Account | Transaction |
|---|---|---|---|
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | ExecutorRotated (new: 0x617bb52d9697032fbc95ad449f3965d799f70038) | `0xc6fc8e13c08d040c910eff1d63c17367926b06aa` | [tx](https://hashscan.io/testnet/transaction/0x8230377492de47d1b8edf365c26ac073d8054504a5a6d0d45b54f5c5a70be7d4) |
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | ExecutorRotated (new: 0x4c6bcfeaeb766780fd106c11a308fef67973ddf4) | `0x617bb52d9697032fbc95ad449f3965d799f70038` | [tx](https://hashscan.io/testnet/transaction/0x2e88934c3598341855f0307e90896df35bfe1443d3a6d387770d6780e7b7e859) |
| `0xaa371836a5af0f049e32be72ddeb81a865610b4a` | ExecutorRotated (new: 0x79254e9e3216ac831043151d846932ce7ce490ba) | `0x4c6bcfeaeb766780fd106c11a308fef67973ddf4` | [tx](https://hashscan.io/testnet/transaction/0xa320f681b30615eac288dba252558284479b1ca44acbdf9dd1d689bdc44dc2b1) |
| `0x077128e0f8ac3c09e3a54352f9c86ab0446870c8` | ExecutorRotated (new: 0xb09a02245c6dac81513e0f6d8ba63aed9fefe78f) | `0xc6fc8e13c08d040c910eff1d63c17367926b06aa` | [tx](https://hashscan.io/testnet/transaction/0x76cbd449252e4736ed7ecd9296662142de4fe698e2c45b5f84db3e685a35f74e) |
| `0x077128e0f8ac3c09e3a54352f9c86ab0446870c8` | ExecutorRotated (new: 0x9baa908b2168e3d33eb46a68a04084fe15a74d83) | `0xb09a02245c6dac81513e0f6d8ba63aed9fefe78f` | [tx](https://hashscan.io/testnet/transaction/0x5357fe63ed455dc40ad2436b4690451fb39518b76ccd08bae51782d12bc88679) |

## Attestations (HCS, Hedera testnet)

### `att_2628dfd5068f4fb8` (agent `atlas`, result **passed**, issued 2026-12-05T10:42:20.252Z)

| Evidence | Link |
|---|---|
| HCS message | [topic 0.0.11743343 seq 12](https://hashscan.io/testnet/topic/0.0.11743343) |
| Revocation tx | [success](https://hashscan.io/testnet/transaction/0xa320f681b30615eac288dba252558284479b1ca44acbdf9dd1d689bdc44dc2b1) |
| Replacement tx | [success](https://hashscan.io/testnet/transaction/0xa320f681b30615eac288dba252558284479b1ca44acbdf9dd1d689bdc44dc2b1) |
| Verification tx (permitted action by replacement) | [success](https://hashscan.io/testnet/transaction/0x63f2404097c6ad9a2eaaad72139b3a6f0a4b6d8c9ad892df527d33cfa239dac8) |
| Rejected old-authority tx | [reverted](https://hashscan.io/testnet/transaction/0x250da49a9d510d29b45b71e419bdc528b722eb17c6b1c45692daaae6b6cc5f17) |
| ENS update tx (Sepolia) | [success](https://sepolia.etherscan.io/tx/0xf135753bcbb7c955dd957d203e1af955338639f159e58c0ce990999051ccebb0) |

### `att_7602f8f7f25a4285` (agent `atlas`, result **failed**, issued 2026-12-05T10:29:17.681Z)

| Evidence | Link |
|---|---|
| HCS message | [topic 0.0.11743343 seq 9](https://hashscan.io/testnet/topic/0.0.11743343) |
| Revocation tx | [success](https://hashscan.io/testnet/transaction/0x2e88934c3598341855f0307e90896df35bfe1443d3a6d387770d6780e7b7e859) |
| Replacement tx | [success](https://hashscan.io/testnet/transaction/0x2e88934c3598341855f0307e90896df35bfe1443d3a6d387770d6780e7b7e859) |
| Verification tx (permitted action by replacement) | [success](https://hashscan.io/testnet/transaction/0xa857aacc19cdf2bd1c3936e89b3d1911a953fd9c297383096ff1007dfa3cc9f7) |
| Rejected old-authority tx | [reverted](https://hashscan.io/testnet/transaction/0x742c6cd78d1c32342f5033e94180dfb5fae52eaa8dbf37f06f3035e3076f6442) |
| ENS update tx (Sepolia) | [success](https://sepolia.etherscan.io/tx/0x9013f531b360a7b7120c0b30d26611fa2d6f49273fae763be40c7b4c992b1fdf) |

## Revenue and costs

As of 2026-12-05T10:53:16.963Z. Revenue: external **0 HBAR**, demo **17 HBAR**. Expenses: paid inputs **0.02 HBAR**, network fees **0.78922148 HBAR**.

| Direction | Service | Amount | Counterparty | Settlement | Transaction |
|---|---|---|---|---|---|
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
| `0xfb5995f10ba5e4307e9a6b381cdd710573b9d439` | `SWAP_HBAR_FOR_TOKENS` | USDC (`0x0000000000000000000000000000000000068cda`) | 2 HBAR | 6354 (token base units) | [tx](https://hashscan.io/testnet/transaction/0x85ca3bc79c3ce501ea6d344baa7d46deaee411f6f17a1a029ddb06196be77c9f) |
| `0xfb5995f10ba5e4307e9a6b381cdd710573b9d439` | `SWAP_TOKENS_FOR_HBAR` | USDC (`0x0000000000000000000000000000000000068cda`) | 3000 (token base units) | 0.93981792 HBAR | [tx](https://hashscan.io/testnet/transaction/0xec819c7f0a850f0dc33867bc9ba380f47ed4fe71d37c8fec30f5b72ecf222882) |
| `0xfb5995f10ba5e4307e9a6b381cdd710573b9d439` | `SWAP_HBAR_FOR_TOKENS` | USDC (`0x0000000000000000000000000000000000068cda`) | 2 HBAR | 6337 (token base units) | [tx](https://hashscan.io/testnet/transaction/0x0f3aeed7713496559aface39ec39a8584359919d6c6855368f1895cf8386e517) |
