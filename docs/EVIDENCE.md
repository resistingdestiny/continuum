# Evidence manifest

Generated: 2026-12-05T10:04:46.919Z by `scripts/evidence.ts` (all inputs read live).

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
| HCS attestation topic | `0.0.11743343` (3 messages on mirror node) | [topic](https://hashscan.io/testnet/topic/0.0.11743343) |

## Identity (Sepolia testnet)

| Item | Value | Links |
|---|---|---|
| ERC8004_IDENTITY_REGISTRY | `0x8004A818BFB912233c491871b3d84c89A494BD9e` ([Sepolia Etherscan](https://sepolia.etherscan.io/address/0x8004A818BFB912233c491871b3d84c89A494BD9e)) | |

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
