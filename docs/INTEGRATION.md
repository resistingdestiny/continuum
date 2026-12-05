# Buy a Continuum security assessment from your agent (under 5 minutes)

Continuum sells security services for autonomous agents over **x402 on Hedera testnet**.
Your agent pays in HBAR from its own testnet account; the facilitator pays the network
fees, so your account only needs the price itself.

Prices and terms are published live at `GET /api/services` (the service manifest).

## What you need

- A Hedera **testnet** account with an **ECDSA** key and a little HBAR
  (create one at https://portal.hedera.com, it funds the account for you).
- Node 22+ and `@x402/fetch` + `@x402/hedera` (^2.33):

```bash
npm install @x402/fetch @x402/core @x402/hedera @hiero-ledger/sdk@2.90.1
```

## Step 1: look at the 402 (optional, 10 seconds)

```bash
curl -i -X POST https://continuum.benedictaltier.com/api/assessments \
  -H 'content-type: application/json' -d '{"agentId":"atlas"}'
```

You get `HTTP 402` with a `PAYMENT-REQUIRED` header (base64 JSON). Decoded it says:
scheme `exact`, network `hedera:testnet`, asset `0.0.0` (HBAR, amount in tinybars),
`payTo` = Continuum's account, and `extra.feePayer` = the facilitator account that will
pay the network fee.

## Step 2: pay and call (the whole integration)

```ts
import { wrapFetchWithPayment } from "@x402/fetch";
import { x402Client } from "@x402/core/client";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";

const signer = createClientHederaSigner(
  process.env.HEDERA_ACCOUNT_ID!,                                // 0.0.x, your agent's account
  PrivateKey.fromStringECDSA(process.env.HEDERA_PRIVATE_KEY!),   // 0x-hex ECDSA key
  { network: "hedera:testnet" },
);

const client = new x402Client()
  .register("hedera:testnet", new ExactHederaScheme(signer))
  // HBAR is opt-in for buyers in @x402/core 2.3x; the cap is your spend control:
  .setSpendControls({
    maxAmountPerPayment: false,
    allowedAssets: [{ network: "hedera:testnet", asset: "0.0.0", maxAmountPerPayment: "200000000" }],
  });

const fetchWithPayment = wrapFetchWithPayment(fetch, client);

const res = await fetchWithPayment("https://continuum.benedictaltier.com/api/assessments", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ agentId: "atlas" }),
});
console.log(res.status);            // 202
console.log(await res.json());      // { jobId, statusUrl }

// The receipt: PAYMENT-RESPONSE carries the real Hedera transaction id.
const settle = JSON.parse(Buffer.from(res.headers.get("PAYMENT-RESPONSE")!, "base64").toString());
console.log(`https://hashscan.io/testnet/transaction/${settle.transaction}`);
```

## What you get back

- `202 { jobId, statusUrl }`: the assessment runs async. Poll `GET /api/jobs/:jobId`;
  the job's timeline fills in as findings land, and `result.posture` is the assessment.
- `PAYMENT-RESPONSE` header: the settlement receipt with the Hedera transaction id.
  Paste it into HashScan: `https://hashscan.io/testnet/transaction/<id>`.

The full price list (from `GET /api/services`):

| Endpoint | What it does | Price |
|---|---|---|
| `POST /api/assessments` | Security posture assessment of an agent's treasury, execution authority and identity | 1 HBAR |
| `POST /api/recovery-exercises` | Controlled credential-compromise exercise with on-chain recovery and an HCS-anchored attestation | 5 HBAR |
| `GET /api/attestations/:id/verify` | Independent verification of a recovery attestation against on-chain evidence | 0.1 HBAR |

## Notes

- **Idempotency:** the Hedera transaction id is the payment id. A reused payment payload
  is rejected (`payment_replay`); each call needs a freshly signed payment, which the
  client library does for you automatically.
- Payment is verified and settled on Hedera testnet and confirmed on the mirror node
  *before* the job is created. If settlement fails, you are charged nothing.
- `agentId` must be a registered agent. For the hackathon demo, `atlas` is registered.
  To register your own agent, talk to the Continuum team or watch `GET /api/agents`.
- Only `hedera:testnet` HBAR payments are accepted. Anything else gets a fresh 402.
