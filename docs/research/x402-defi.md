# Continuum research: x402 on Hedera, DeFi on Hedera testnet, Hedera Agent Kit

Researched 2026-12-05. "VERIFIED" means checked live today (curl against facilitators, mirror node, or `cast call` against hashio). Anything else is marked.

Sources cloned to `/tmp/claude-1000/s/463358439360/scratchpad/research/src/`:
- `x402-inference-pay-per-request-poc` (hedera-dev, HEAD a56ad60, 2026-07-15)
- `hedera-agent-kit-js` (HEAD 81bd43a, 2026-11-04)
- `hedera-skills` (2026-09-03)
- `npm/` holds the unpacked tarballs of `@x402/hedera`, `@x402/core`, `@x402/express`, `@x402/hono` and `@x402/fetch` at 2.33.0
- `../web/hedera_spec.md` is the x402 spec `specs/schemes/exact/scheme_exact_hedera.md` (x402-foundation/x402)

---

## PART A: x402 on Hedera

### A1. Packages and versions

Hedera support is **native in the official x402 v2 packages**. They use the `@x402/*` scope (repo moved to `x402-foundation/x402`). The old v1 packages `x402`, `x402-express` and `x402-fetch` (1.2.0, April 2026) are the legacy line. **Do not use them**: they have no Hedera support.

| Package | POC pins | Latest on npm today |
|---|---|---|
| `@x402/core` | ^2.18.0 (lock 2.18.0) | 2.33.0 (2026-12-01) |
| `@x402/hedera` | ^2.18.0 | 2.33.0 |
| `@x402/express` | ^2.18.0 | 2.33.0 |
| `@x402/fetch` | ^2.18.0 | 2.33.0 |
| `@x402/hono` | n/a | 2.33.0 |
| `@x402/axios` | n/a | 2.32.0 |
| `@hiero-ledger/sdk` | ^2.85.0 | 2.91.0. `@x402/hedera@2.33.0` pins **2.90.1** exactly |
| `@hashgraph/hedera-agent-kit` | ^4.0.0 | 4.2.0 |
| `@hashgraph/hedera-agent-kit-ai-sdk` | ^1.0.0 | 2.1.0 |

- Network ids are CAIP-2: **`hedera:testnet`** and **`hedera:mainnet`**.
- The scheme is `exact`, from `@x402/hedera/exact/{client,server,facilitator}`.
- The POC has **no custom scheme code**. It only calls `ExactHederaScheme` and `createClientHederaSigner`.
- Version gotcha: `@x402/hedera` re-exports the SDK (`PrivateKey`, `Client`, `TokenAssociateTransaction`, `TransferTransaction`, ...). Import those from `@x402/hedera`, or pin `@hiero-ledger/sdk@2.90.1`.
  - If two SDK copies are installed, `instanceof` checks fail with `t.startsWith is not a function` (from the package README).
  - Note that `@hashgraph/hedera-agent-kit@4.2.0` also pins `@hiero-ledger/sdk` 2.90.1, so the two line up.

### A2. Payment flow

Source: spec `hedera_spec.md` lines 55-200, and `@x402/hedera` dist `createClientHederaSigner`.

1. The client calls a protected route and the server replies **HTTP 402**.
   - The `PAYMENT-REQUIRED` header carries base64 JSON.
   - v2 headers: `PAYMENT-REQUIRED`, `PAYMENT-SIGNATURE`, `PAYMENT-RESPONSE`. Legacy `X-PAYMENT` and `X-PAYMENT-RESPONSE` are also accepted.
   - The requirements look like this:
     ```json
     {
       "scheme": "exact",
       "network": "hedera:testnet",
       "amount": "100000",
       "asset": "0.0.0",
       "payTo": "0.0.<service>",
       "maxTimeoutSeconds": 300,
       "extra": { "feePayer": "0.0.7162784" }
     }
     ```
   - `asset` is `"0.0.0"` for HBAR, where `amount` is in tinybars (1 HBAR = 1e8). Otherwise it is an HTS token id, with `amount` in the token's smallest units (USDC has 6 decimals).
   - `extra.feePayer` is copied by the resource server from the facilitator's `GET /supported` when it initializes.
2. The client builds a native **`TransferTransaction`**. It is **not** an EVM transaction or an allowance.
   - Transfers: `-amount` from the payer and `+amount` to `payTo`, using `addHbarTransfer`, or `addTokenTransfer` for HTS tokens.
   - `transactionId = TransactionId.generate(feePayer)`, so **the facilitator's account is the transaction payer and pays all network fees**.
   - The client freezes and signs the transaction with its own key only, which leaves it partially signed.
   - It sends the transaction base64-encoded as `payload.transaction` inside a `PaymentPayload`: `{ x402Version: 2, accepted: <requirements>, payload: { transaction } }`. This goes in the `PAYMENT-SIGNATURE` header.
3. The resource server's middleware calls the facilitator `POST /verify`, then `POST /settle`. Both take `{ x402Version: 2, paymentPayload, paymentRequirements }`.
   - Verify checks the following:
     - it is a pure `TransferTransaction`
     - `txId.accountId == feePayer`
     - net amounts are zero
     - exactly `amount` goes to `payTo`
     - the fee payer is never debited
     - the payer's signature matches its on-chain key
     - **preflight**: the payer's balance comes from the mirror node, and `payTo` must be associated with the token
   - Settle co-signs as fee payer, submits, and returns `{ success, transaction: "0.0.<feePayer>@<secs>.<nanos>", network, payer }`.
   - The middleware returns that response base64-encoded in `PAYMENT-RESPONSE`.
4. **Who pays fees:** the facilitator, through the fee-payer account. The payer needs **no HBAR for fees** on a USDC payment. It only needs the asset and, for HTS tokens, the association.

### Facilitators (all VERIFIED with `GET /supported` today)

| Facilitator | URL | Hedera kinds | Fee payer | Key |
|---|---|---|---|---|
| **Blocky402 testnet** | `https://api.testnet.blocky402.com` | `hedera:testnet` exact. `assetTransferMethods: ["cryptoTransfer","transferExecutor"]`, executors `0.0.11141171, 0.0.11223704, 0.0.11426068, 0.0.11712913` | `0.0.7162784` | none ("open access, no API key", per blocky402.com) |
| Blocky402 mainnet | `https://api.blocky402.com` | `hedera:mainnet` only | `0.0.10571514` | not stated |
| x402.org (Coinbase/Foundation) | `https://x402.org/facilitator` | `hedera:testnet` exact (this is what the POC uses for testnet) | `0.0.9185802` | none |

Endpoints are `GET /supported`, `POST /verify` and `POST /settle`. **Use Blocky402 testnet as the primary facilitator and keep x402.org as a fallback**; switching is a one-line URL change.

**`transferExecutor`**, which is relevant to the treasury vault:
- Since `@x402/hedera` 2.3x, a payer whose funds sit in a **smart contract** can pay x402. The facilitator calls `executeTransfer(address from, address asset, address to, uint256 amount, bytes authorization)` (selector `0xea8f19fd`) on an **admitted executor contract**.
- Blocky402 testnet admits only the 4 executor ids above. These are presumably the Hedera "Agentic Accounts PaymentRouter" diamond, the reference executor in the spec annex. **UNVERIFIED** which contract is which.
- Your own vault contract will **not** be admitted unless Blocky402 adds it, so for the hackathon **do not depend on this**.
- Pragmatic design: the vault funds an agent EOA (ECDSA) with a capped allowance or top-up, and the EOA pays x402 through `cryptoTransfer`.
- Mention `transferExecutor` in the pitch as the roadmap: "vault pays directly via `executeTransfer` adapter".

### A3. Minimal snippets (adapted from the POC and the Blocky402 quickstart)

Server (Express). Adapted from POC `packages/service/src/x402.ts` and `packages/service/src/server.ts`:

```ts
import express from 'express';
import { paymentMiddleware } from '@x402/express';
import { x402ResourceServer, HTTPFacilitatorClient } from '@x402/core/server';
import { ExactHederaScheme } from '@x402/hedera/exact/server';

const facilitator = new HTTPFacilitatorClient({
  url: process.env.X402_FACILITATOR_URL ?? 'https://api.testnet.blocky402.com', // fallback: https://x402.org/facilitator
});
// The default ExactHederaScheme maps "$x" prices to testnet USDC 0.0.429274 (6 dp).
const rs = new x402ResourceServer(facilitator).register('hedera:testnet', new ExactHederaScheme());

const PAY_TO = process.env.CONTINUUM_SERVICE_ACCOUNT_ID!; // 0.0.x, must be associated with USDC if you accept USDC

const app = express();
app.use(express.json());
app.use(paymentMiddleware({
  'POST /v1/scan': {
    accepts: [
      // List the USDC entry first. Clients only pay HBAR if they opted in via spend controls.
      { scheme: 'exact', network: 'hedera:testnet', payTo: PAY_TO, price: '$0.01' },                          // 10000 units of 0.0.429274
      { scheme: 'exact', network: 'hedera:testnet', payTo: PAY_TO, price: { asset: '0.0.0', amount: '10000000' } }, // 0.1 HBAR
    ],
    description: 'Continuum security scan',
    mimeType: 'application/json',
  },
}, rs));
app.post('/v1/scan', (req, res) => res.json({ ok: true /* ... */ }));
app.listen(4021);
```

Hono uses the same route config. Signature: `paymentMiddleware(routes, server, paywallConfig?, paywall?, syncFacilitatorOnStart=true)`.

```ts
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { paymentMiddleware, x402ResourceServer } from '@x402/hono';
import { HTTPFacilitatorClient } from '@x402/core/server';
import { ExactHederaScheme } from '@x402/hedera/exact/server';
const rs = new x402ResourceServer(new HTTPFacilitatorClient({ url: 'https://api.testnet.blocky402.com' }))
  .register('hedera:testnet', new ExactHederaScheme());
const app = new Hono();
app.use(paymentMiddleware({ 'POST /v1/scan': { accepts: [/* same as above */], description: '...' } }, rs));
app.post('/v1/scan', c => c.json({ ok: true }));
serve({ fetch: app.fetch, port: 4021 });
```

Client (the buying agent). Adapted from POC `packages/agent/src/x402-client.ts` and the Blocky402 quickstart:

```ts
import { wrapFetchWithPayment } from '@x402/fetch';
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { ExactHederaScheme } from '@x402/hedera/exact/client';
import { createClientHederaSigner, PrivateKey } from '@x402/hedera';

const signer = createClientHederaSigner(
  process.env.HEDERA_ACCOUNT_ID!,                               // 0.0.x payer
  PrivateKey.fromStringECDSA(process.env.HEDERA_PRIVATE_KEY!),  // 0x-hex ECDSA
  { network: 'hedera:testnet' },
);
const client = new x402Client()
  .register('hedera:testnet', new ExactHederaScheme(signer))
  // In 2.3x, only default assets (USDC) are allowed, with a $1 cap. HBAR must be opted in:
  .setSpendControls({
    maxAmountPerPayment: '$1',
    allowedAssets: [{ network: 'hedera:testnet', asset: '0.0.0', maxAmountPerPayment: '100000000' }], // <= 1 HBAR
  });
const fetchWithPayment = wrapFetchWithPayment(fetch, client);
const res = await fetchWithPayment('http://localhost:4021/v1/scan', { method: 'POST', body: JSON.stringify({ target: '...' }), headers: { 'content-type': 'application/json' } });
const settle = new x402HTTPClient(client).getPaymentSettleResponse(n => res.headers.get(n));
console.log(settle?.transaction); // "0.0.7162784@1796....": link it on hashscan.io/testnet/transaction/<id>
```

A manual verify/settle flow without middleware, from the Blocky402 quickstart: `scheme.createPaymentPayload(2, requirements)`, then POST `{x402Version:2, paymentPayload:{x402Version:2, accepted:requirements, payload}, paymentRequirements}` to `/verify`, then to `/settle`. Use this if you want the server to settle the payment explicitly, for example to log the tx id to HCS.

### A4. Which asset on testnet

- **USDC `0.0.429274`**. VERIFIED on the mirror node: name "USD Coin", 6 decimals, treasury 0.0.5176, no custom fees, not deleted. This is the default `$` asset in `@x402/hedera`. Mainnet USDC is `0.0.456858`.
  - How a fresh account gets it:
    1. Create an **ECDSA** account at portal.hedera.com and get testnet HBAR there.
    2. Run `TokenAssociateTransaction` for 0.0.429274 (see POC `scripts/associate-token.ts`).
    3. Claim at **faucet.circle.com**, choosing "Hedera Testnet". The faucet amount and rate limit are UNVERIFIED (historically 10-20 USDC per request, about every 2 hours).
  - Both payer **and** `payTo` must be associated, or have auto-association slots. Otherwise preflight fails with `pay_to_not_associated` and settlement fails with `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT`.
- **HBAR (`0.0.0`)** needs no association and works today with both facilitators. **Recommended for the demo**: zero setup beyond faucet HBAR.
  - Price with an explicit `{ asset:'0.0.0', amount: '<tinybars>' }`.
  - Buyer clients on @x402/core 2.3x must opt in to HBAR with `setSpendControls` (above), or the client refuses to pay.
  - Offer both entries, and buyers on default settings will pay USDC.

### A5. Gotchas

- **Use ECDSA (secp256k1) keys everywhere.**
  - The POC, Blocky402 docs, hedera-skills and the `@x402/hedera` live tests all assume `0x`-hex ECDSA via `PrivateKey.fromStringECDSA`.
  - For cryptoTransfer the facilitator checks the payer's signature against the on-chain key (KeyLists supported), so ED25519 would probably verify. That is UNTESTED.
  - ECDSA is mandatory anyway for EVM/JSON-RPC DeFi (Part B). Use one ECDSA key for both.
- **`payTo` = the vault contract is UNVERIFIED.**
  - Facilitator alias policy defaults to `reject`, so `payTo` must be an existing `0.0.x`.
  - A HBAR CryptoTransfer into a contract id, or HTS into a contract that has no association, may fail.
  - Safe path: `payTo` = a Continuum service EOA (ECDSA, associated with USDC), and the agent sweeps revenue into the vault on chain. That also makes a nice "treasury inflow" event.
  - If you want `payTo` = the vault, test once with a manual `TransferTransaction` to the contract id before relying on it.
- The **mirror node lag** (about 3-5 s) affects preflight: a just-funded or just-associated payer can briefly get `insufficient_balance` or `pay_to_not_associated`. Wait a few seconds after funding.
- `maxTimeoutSeconds` / validity: a Hedera transaction's valid duration is at most 180 s. Sign right before sending; the middleware does this.
- Errors you will see: `pay_to_not_associated`, `insufficient_balance`, `invalid_exact_hedera_payload_signature_invalid` (wrong key type or account), and `feePayer is required` (the server's facilitator does not support the network).
- **Do not mix SDK copies.** See A1.
- With `paymentMiddleware` defaults, settlement happens after verify in the same request, and the POC notes settlement as "async" from the user's viewpoint. Grab `PAYMENT-RESPONSE` for the tx id.

---

## PART B: Genuine DeFi on Hedera testnet

### B1. SaucerSwap testnet (VERIFIED live today)

The contract IDs below come from docs.saucerswap.finance/developerx/contract-deployments. All EVM addresses are long-zero (`0x` + 40-hex of the entity num).

| Contract | Hedera ID | EVM address |
|---|---|---|
| SaucerSwapV1Factory | 0.0.9959 | `0x00000000000000000000000000000000000026E7` |
| **SaucerSwapV1RouterV3 (current V1 router)** | **0.0.19264** | **`0x0000000000000000000000000000000000004b40`** |
| SaucerSwapV1RouterWithFee | 0.0.4652955 | `0x000000000000000000000000000000000046ff9b` |
| WHBAR contract | 0.0.15057 | `0x0000000000000000000000000000000000003aD1` |
| WHBAR token | 0.0.15058 | `0x0000000000000000000000000000000000003aD2` |
| WhbarHelper | 0.0.5286055 | `0x000000000000000000000000000000000050a8a7` |
| SAUCE token (6 dp) | 0.0.1183558 | `0x0000000000000000000000000000000000120f46` |
| xSAUCE | 0.0.1418651 | `0x000000000000000000000000000000000015a59b` |
| USDC (6 dp) | 0.0.429274 | `0x0000000000000000000000000000000000068cDa` |
| SaucerSwapV2Factory | 0.0.1197038 | `0x00000000000000000000000000000000001243ee` |
| SaucerSwapV2SwapRouter | 0.0.1414040 | `0x0000000000000000000000000000000000159398` |
| SaucerSwapV2QuoterV2 | 0.0.1390002 | `0x00000000000000000000000000000000001535b2` |
| V2 NonfungiblePositionManager | 0.0.1308184 | `0x000000000000000000000000000000000013f618` |

Live checks (`cast call --rpc-url https://testnet.hashio.io/api`, read-only):
- V1 factory `allPairsLength()` = 873. Router `factory()` = 0x26E7 and `WHBAR()` = 0x3aD1. Both are consistent.
- **V1 WHBAR/USDC pair `0xF25a66c45C9bc839127eF51Fb157180aFCCde45f`**: reserves are 820.48 WHBAR and 2.620936 USDC. The last sync was **today, 2026-12-05 08:32 UTC**.
  - It is thin: `getAmountsOut(1 HBAR)` = 0.003180 USDC.
- **V1 WHBAR/SAUCE pair `0xfE7CC3cEb7b1128bfC3889184E2d5561BF74bfb3`**: reserves are 76,031 WHBAR and 4,261,137 SAUCE. The last sync was today at 09:24 UTC.
  - It is deep: 10 HBAR gives 558.67 SAUCE.
- V2 pools with liquidity:
  - HBAR/USDC, fee 1500: `0x80A50F005517fF37550A9315FD8Cd790B2bD1860`, L=4.23e9
  - HBAR/SAUCE, fee 3000: `0x37814eDc1ae88cf27c0C346648721FB04e7E0AE7`, L=1.32e12
- The router bytecode contains these selectors:
  - `swapExactETHForTokens` `0x7ff36ab5`
  - `swapExactTokensForETH` `0x18cbafe5`
  - `swapExactTokensForTokens` `0x38ed1739`
  - `addLiquidityETH` `0xf305d719`
  - The function names are ETH-named, not HBAR-named.
- **A full swap simulation succeeded**: `eth_call swapExactETHForTokens(0,[WHBAR,SAUCE],to,deadline)` with value 1e18 weibar (= 1 HBAR) returned `[1e8, 56006255]` (56.0 SAUCE). `eth_estimateGas` = **154,444**. The HBAR→USDC simulation also succeeded and returned 3180.

### B2. Bonzo Finance testnet: NOT usable (VERIFIED)

- The LendingPool `0xf67DBe9bD1B331cA379c44b5562EAa1CE831EbC2` (0.0.4999355; AddressesProvider `0x873575d4AeeBe015AcF3BB17AAa9DD248cc76D68`) exists, is not paused, and lists reserves:
  - xSAUCE, USDC 0.0.5449, KARATE, HBARX 0.0.2231533, SAUCE, WHBAR
- **But every reserve has `lastUpdateTimestamp = 0` and aToken `totalSupply = 0`.**
- Every recent `deposit` call on the mirror node reverts with one of: `"1"`, `"2"`, `CALLER_NOT_AUTHORIZED`, or "Failed to send tokens to the aToken contract". The most recent was today.
- `https://testnet-data.bonzo.finance/info` and `/market` return HTTP 500.
- The plugin `@bonzofinancelabs/hak-bonzo-plugin@1.0.1` (Nov 2025) exists but targets mainnet in practice.
- **Do not plan on Bonzo testnet.**

### B3. Stader HBARX testnet: no documented deployment

The HBARX token 0.0.2231533 exists on testnet, but Stader docs list mainnet contracts only (staking 0.0.1027588). Skip it.

### B4. Recommendation: SaucerSwap V1 swap HBAR → SAUCE, or HBAR → USDC

This is the fastest reliable genuine DeFi action: a real AMM, liquid pools touched today, a Uniswap-V2 ABI, about 155k gas, and a single call.
- **HBAR→SAUCE** has deep liquidity, so it reads as a sensible "treasury diversification" demo.
- **HBAR→USDC** is thematically better (rebalancing into the x402 payment asset), but the pool holds only 2.6 USDC. Keep swaps tiny, for example 0.5-2 HBAR.

From the vault contract (Solidity, inside the EVM, where `value` is in **tinybars**):

```solidity
interface ISaucerV1Router {
    function swapExactETHForTokens(uint amountOutMin, address[] calldata path, address to, uint deadline)
        external payable returns (uint[] memory amounts);
    function getAmountsOut(uint amountIn, address[] calldata path) external view returns (uint[] memory amounts);
}
interface IHederaTokenService { function associateToken(address account, address token) external returns (int64); }

address constant ROUTER = 0x0000000000000000000000000000000000004b40;
address constant WHBAR  = 0x0000000000000000000000000000000000003aD2; // the TOKEN address goes in the path
address constant SAUCE  = 0x0000000000000000000000000000000000120f46;
address constant USDC   = 0x0000000000000000000000000000000000068cDa;
address constant HTS    = 0x0000000000000000000000000000000000000167;

function associate(address token) external onlyAgent {           // one-time per token
    int64 rc = IHederaTokenService(HTS).associateToken(address(this), token);
    require(rc == 22 || rc == 194, "assoc"); // 22 SUCCESS, 194 TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT
}

function swapHbarFor(address tokenOut, uint256 tinybars, uint256 minOut) external onlyAgent returns (uint256 out) {
    require(tinybars <= maxSwapPerCall, "cap");                    // policy guard
    address[] memory path = new address[](2);
    path[0] = WHBAR; path[1] = tokenOut;
    uint[] memory a = ISaucerV1Router(ROUTER).swapExactETHForTokens{value: tinybars}(minOut, path, address(this), block.timestamp + 300);
    out = a[1];
    emit Swapped(tokenOut, tinybars, out);
}
```

Agent side: compute `minOut` from `getAmountsOut` minus slippage (for example 1-3%).

From an EOA (ethers v6 over `https://testnet.hashio.io/api`, chainId 296):

```ts
const router = new ethers.Contract('0x0000000000000000000000000000000000004b40', [
  'function getAmountsOut(uint,address[]) view returns (uint[])',
  'function swapExactETHForTokens(uint,address[],address,uint) payable returns (uint[])',
], wallet);
const path = ['0x0000000000000000000000000000000000003aD2', '0x0000000000000000000000000000000000120f46'];
const q = await router.getAmountsOut(100_000_000n, path);            // 1 HBAR in TINYBARS for the quote
const tx = await router.swapExactETHForTokens(q[1] * 97n / 100n, path, wallet.address,
  Math.floor(Date.now()/1000) + 300,
  { value: ethers.parseEther('1'), gasLimit: 300_000 });            // value in WEIBAR (18 dp) over JSON-RPC
```

Gotchas for B:
- **Units:**
  - Through the JSON-RPC relay, `value` uses 18 decimals ("weibar"); the relay divides by 1e10.
  - Inside contracts, and in `getAmountsOut`, amounts are tinybars (8 dp).
  - VERIFIED: a value of 1e18 shows up as amountIn 1e8 in the simulation.
- **Token association:** the recipient (vault or EOA) must be associated with SAUCE or USDC before the swap, or the swap reverts. There are three ways to do it:
  - vault: HTS precompile `0x167.associateToken(address(this), token)`
  - EOA: `TokenAssociateTransaction`
  - HIP-719: call `IHRC719(token).associate()` from the account
  - Give the one-time association a generous gas limit (around 1M, UNVERIFIED exact cost), or create the contract with `maxAutomaticTokenAssociations` set.
- **Path:** the first hop is the WHBAR **token** `0x...3aD2`, not the WHBAR contract `0x...3aD1`. The router wraps internally.
- **Gas:** Hedera charges at least 80% of `gasLimit`, so do not set 15M. About 300k is safe for a V1 swap (estimate 154k).
- The **hashio relay is rate-limited**. Fine for a demo; for retries, Validation Cloud or another testnet relay works too.
- `msg.value` forwarding from the vault requires the vault to hold HBAR. Fund it with `eth_sendTransaction` value to a payable `receive()`/`deposit()`, which always works, or with a CryptoTransfer to the contract id (UNVERIFIED whether that needs `receive()`).

---

## PART C: Hedera Agent Kit JS and hedera-skills

- **Packages (v4 monorepo):**
  - `@hashgraph/hedera-agent-kit@4.2.0` (core, peer-depends on `@hiero-ledger/sdk ^2.90.1`)
  - `@hashgraph/hedera-agent-kit-ai-sdk@2.1.0` (Vercel AI SDK)
  - `@hashgraph/hedera-agent-kit-langchain@2.1.0`
  - `@hashgraph/hedera-agent-kit-adk@2.1.0`
  - `@hashgraph/hedera-agent-kit-mcp@1.2.0`
  - an ElizaOS adapter
  - `create-hedera-agent@0.1.8`
  - Node ^22.23.4, ^24.22.1, or >=26.12.1.
- **Core tools** (in `packages/core/src/plugins/*`):
  - **Accounts:** `transfer_hbar_tool`, `create_account_tool`, `update_account_tool`, `delete_account_tool`, HBAR/token/NFT allowance approve and delete, `transfer_hbar_with_allowance_tool`, `sign_schedule_transaction_tool`, `schedule_delete_tool`.
  - **Consensus:** `create_topic_tool`, `submit_topic_message_tool`, `update_topic_tool`, `delete_topic_tool`, plus queries `get_topic_info_query_tool` and `get_topic_messages_query_tool`.
  - **Tokens:** create fungible and NFT tokens, mint, `transfer_fungible_token_tool`, `airdrop_fungible_token_tool`, `associate_token_tool`, `dissociate_token_tool`, `update_token_tool`, `transfer_non_fungible_token_tool`, `get_pending_airdrop_tool`.
  - **EVM:** `create_erc20_tool`, `transfer_erc20_tool`, `create_erc721_tool`, `mint_erc721_tool`, `transfer_erc721_tool`.
  - **Queries:** account, HBAR balance, token balances, token info, contract info, exchange rate, transaction record.
  - **Hooks and policies:**
    - `HcsAuditTrailHook` logs tool executions to an existing HCS topic, a neat "agent audit trail".
    - `MaxRecipientsPolicy` and `RejectToolPolicy` limit what the agent can do.
  - **Modes:** `AUTONOMOUS`, `RETURN_BYTES` (human-in-the-loop), and the custom execute and return-bytes variants.
- **Third-party plugins listed** (docs/PLUGINS.md):
  - `saucer-swap-plugin@0.3.1` from SaucerSwap Labs: V2 quote and swap
  - `hak-saucerswap-plugin@2.1.1`: quote, swap, pools, liquidity, farms
  - `@bonzofinancelabs/hak-bonzo-plugin@1.0.1`
  - `@buidlerlabs/hak-memejob-plugin`
  - UNVERIFIED whether the SaucerSwap plugins handle testnet correctly.
- **Verdict:** for an agent whose core loop is "publish findings to HCS + pay or receive HBAR + call the vault", **use `@hiero-ledger/sdk` directly** for the deterministic paths: `TopicCreateTransaction`, `TopicMessageSubmitTransaction`, `TransferTransaction`, and `ContractExecuteTransaction` or ethers.
  - This is fewer moving parts and has no LLM in the money path.
  - Add Agent Kit **only** if you want an LLM tool-calling layer (for example the AI SDK toolkit, like the POC's `model.ts`) or the `HcsAuditTrailHook` for judges' "Hedera-native" checklist.
  - It is cheap to add, because it shares the same SDK version (2.90.1) as `@x402/hedera`.
  - Judges reward using it, so a thin integration such as `HederaAIToolkit` with the consensus plugin plus the audit hook is worth about 30 minutes if time allows.
- **hedera-skills** (`hedera-dev/hedera-skills`): a Claude Code plugin marketplace (`/plugin marketplace add hedera-dev/hedera-skills`). Plugins:
  - `agent-kit-plugin` (plugin, hook and policy authoring; v4 migration)
  - `system-contracts` (HTS `0x167`, HSS `0x16b`)
  - `native-services-js` (HTS, HCS, **x402-payments**: native-HBAR pay-per-use with a self-hosted facilitator)
  - `oracles` (Chainlink, Supra, Pyth)
  - `cross-chain` (Axelar, LayerZero, CCIP)
  - `hackathon-helper` (PRD generator and **`validate-submission` scorecard against Hedera judging criteria**: worth running on the repo before submitting)
  - `hiero-cli`, `hedera-harness`, `dev-intelligence`
  - The x402 skill's snippets match the official packages; it adds nothing new beyond what is above.

---

## Unverified or open items

1. Whether `payTo` can be a contract id (the vault) with these facilitators. Test once, or use a service EOA and sweep.
2. ED25519 payer keys with x402 cryptoTransfer. Expected to work, but untested; use ECDSA.
3. Circle faucet amounts and rate limits for Hedera testnet USDC.
4. The identity of Blocky402's 4 testnet executors (presumably PaymentRouter instances), and whether Blocky402 would admit a custom executor.
5. The exact gas for HTS precompile `associateToken` from a contract (use about 1M once).
6. Whether the SaucerSwap Agent Kit plugins work on testnet.
