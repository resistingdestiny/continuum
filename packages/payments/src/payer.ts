/**
 * x402 payer (customer side). One Hedera account key in, one fetch out that
 * answers HTTP 402 challenges by signing a TransferTransaction on Hedera
 * testnet. The flow is driven explicitly (probe -> 402 -> sign -> retry) so
 * the spend cap is enforced locally before anything is signed, and so the
 * returned PaymentRecord carries the exact requirement that was paid.
 */
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import type { Network, PaymentRequired, PaymentRequirements, SettleResponse } from "@x402/core/types";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { hashscanTxUrl, nowIso, type PaidFetch, type PaymentRecord } from "@continuum/shared";
import { EXACT_SCHEME, HBAR_ASSET, HBAR_DECIMALS, HEDERA_NETWORK, X402_VERSION } from "./config.ts";
import { classifyCounterparty } from "./classify.ts";

export interface PaidFetchOptions {
  /** Payer Hedera account id, 0.0.x form. */
  accountId: string;
  /** Payer ECDSA private key (hex, 0x prefix optional). */
  privateKey: string;
  /** Local spend cap per request, in the paid asset's base units. Refuses above this before signing. */
  maxPerRequest: bigint;
  network?: Network;
  fetchImpl?: typeof globalThis.fetch;
}

export class PaymentRefusedError extends Error {}

/** Choose the exact/hedera requirement, preferring HBAR (asset 0.0.0). */
export function chooseRequirement(
  required: PaymentRequired,
  network: Network = HEDERA_NETWORK,
): PaymentRequirements | undefined {
  const candidates = required.accepts.filter((r) => r.network === network && r.scheme === EXACT_SCHEME);
  return candidates.find((r) => r.asset === HBAR_ASSET) ?? candidates[0];
}

async function readPaymentRequired(res: Response): Promise<PaymentRequired | null> {
  const header = res.headers.get("PAYMENT-REQUIRED");
  if (header) return decodePaymentRequiredHeader(header);
  // Some servers put the challenge in the JSON body.
  try {
    const body = (await res.clone().json()) as { x402Version?: number; accepts?: PaymentRequirements[] };
    if (body && body.x402Version === X402_VERSION && Array.isArray(body.accepts)) {
      return body as unknown as PaymentRequired;
    }
  } catch {
    /* not a json challenge */
  }
  return null;
}

function decodeSettleResponse(res: Response): SettleResponse | null {
  const header = res.headers.get("PAYMENT-RESPONSE");
  if (!header) return null;
  try {
    return decodePaymentResponseHeader(header);
  } catch {
    return null;
  }
}

export function createPaidFetch(opts: PaidFetchOptions): PaidFetch {
  const network = opts.network ?? HEDERA_NETWORK;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const signer = createClientHederaSigner(
    opts.accountId,
    PrivateKey.fromStringECDSA(opts.privateKey.trim().replace(/^0x/i, "")),
    { network },
  );
  const scheme = new ExactHederaScheme(signer);

  return async (url: string, init?: RequestInit) => {
    const first = await fetchImpl(url, init);
    if (first.status !== 402) return { response: first };

    const required = await readPaymentRequired(first);
    if (!required) {
      return { response: first };
    }
    const requirement = chooseRequirement(required, network);
    if (!requirement) {
      throw new PaymentRefusedError(`no payable requirement for ${network}/${EXACT_SCHEME} on ${url}`);
    }
    if (BigInt(requirement.amount) > opts.maxPerRequest) {
      throw new PaymentRefusedError(
        `price ${requirement.amount} of ${requirement.asset} exceeds the local cap of ${opts.maxPerRequest} per request`,
      );
    }

    const created = await scheme.createPaymentPayload(X402_VERSION, requirement);
    const paymentPayload = {
      x402Version: X402_VERSION,
      resource: required.resource,
      accepted: requirement,
      payload: created.payload,
      ...(created.extensions ? { extensions: created.extensions } : {}),
    };

    const headers = new Headers(init?.headers);
    headers.set("PAYMENT-SIGNATURE", encodePaymentSignatureHeader(paymentPayload));
    const response = await fetchImpl(url, { ...init, headers });

    const settle = decodeSettleResponse(response);
    if (response.status === 402 || (settle && !settle.success)) {
      throw new PaymentRefusedError(
        `payment rejected: ${settle?.errorReason ?? "no settlement"} ${settle?.errorMessage ?? ""}`.trim(),
      );
    }
    if (!settle || !settle.transaction) {
      // Paid retry returned no receipt: report the response without a payment
      // rather than inventing one.
      return { response };
    }

    const counterparty = await classifyCounterparty(requirement.payTo);
    const payment: PaymentRecord = {
      paymentId: settle.transaction,
      customerAccount: opts.accountId,
      serviceProviderAccount: requirement.payTo,
      direction: "expense",
      serviceType: "external_input",
      amount: settle.amount ?? requirement.amount,
      asset: requirement.asset === HBAR_ASSET ? "HBAR" : requirement.asset,
      assetDecimals: requirement.asset === HBAR_ASSET ? HBAR_DECIMALS : 6,
      network: "hedera-testnet",
      transactionId: settle.transaction,
      txUrl: hashscanTxUrl(settle.transaction),
      settlementStatus: "settled",
      timestamp: nowIso(),
      externalCounterparty: counterparty.external,
      counterpartyLabel: counterparty.reason,
      memo: `x402 payment for ${url}`,
    };
    return { response, payment };
  };
}
