# Evidence manifest

Generated: 2026-12-05T10:09:18.968Z by `scripts/evidence.ts` (all inputs read live).

Networks: **Hedera testnet** (chainId 296) and **Sepolia** (chainId 11155111). Testnets only; no mainnet value is involved anywhere below.

Continuum API: `https://continuum.benedictaltier.com` (reachable)

## Contracts

| Package | Contract (Hedera testnet) | HashScan | Deploy tx | Sourcify |
|---|---|---|---|---|
| contracts (hedera-testnet.json) | `0x077128e0f8ac3c09e3a54352f9c86ab0446870c8` | [contract](https://hashscan.io/testnet/contract/0x077128e0f8ac3c09e3a54352f9c86ab0446870c8) | [tx](https://hashscan.io/testnet/transaction/0x535c575157bca6f43e9d0225c360fc305953182daecf2352305d81a53888f4cb) | [match (match creation)](https://sourcify.dev/#/lookup/0x077128e0f8ac3c09e3a54352f9c86ab0446870c8) |

## Accounts (Hedera testnet)

| Role | Id / address | Link |
|---|---|---|
| Continuum business account (x402 payTo, purchases, HCS) | `0.0.11743330` | [account](https://hashscan.io/testnet/account/0.0.11743330) |
| Continuum guardian (freeze / revoke / rotate only) | `0.0.11743331` | [account](https://hashscan.io/testnet/account/0.0.11743331) |
| HCS attestation topic | `0.0.11743343` (4 messages on mirror node) | [topic](https://hashscan.io/testnet/topic/0.0.11743343) |

## Identity

### ENS names (Sepolia testnet)

| Item | Value | Links |
|---|---|---|

### ERC-8004 agents (Hedera testnet registry)

IdentityRegistry: `0x8004A818BFB912233c491871b3d84c89A494BD9e` = Hedera contract `0.0.7919997` ([HashScan](https://hashscan.io/testnet/contract/0.0.7919997))

| Agent | agentId | Owner | Registration tx |
|---|---|---|---|
| Continuum | 330 | `0x4795cdd6c3933ad406fb246700f0563d865f46a3` | [tx](https://hashscan.io/testnet/transaction/0x564ee4dd3f5d626a687a3329733e6aee0700a22c9773f39e4e3d036389ca5a81) |
| Atlas | 331 | `0x317b775c4f851445fe5eef5d0c2da3b6753be555` | [tx](https://hashscan.io/testnet/transaction/0xfa3aea0870a41e64d55955b9a0463d3671dc71d53b2bd18e70221f8f0f201f76) |


## Recovery exercises

No recovery exercise jobs returned by the API yet.

Executor rotation and revocation events (mirror node contract logs, Hedera testnet):

| Vault | Event | Account | Transaction |
|---|---|---|---|
| `0x077128e0f8ac3c09e3a54352f9c86ab0446870c8` | ExecutorRotated (new: 0xb09a02245c6dac81513e0f6d8ba63aed9fefe78f) | `0xc6fc8e13c08d040c910eff1d63c17367926b06aa` | [tx](https://hashscan.io/testnet/transaction/0x76cbd449252e4736ed7ecd9296662142de4fe698e2c45b5f84db3e685a35f74e) |

## Attestations (HCS, Hedera testnet)

No attestations returned by the API yet.

## Revenue and costs

Ledger endpoint returned nothing.

## DeFi actions (Hedera testnet)

No DefiAction events on any deployed vault yet.
