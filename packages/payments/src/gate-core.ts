/**
 * Server side of the x402 gate: builds requirements (with the facilitator's
 * fee payer filled in), answers 402 challenges, verifies and settles payments,
 * and confirms settlement on the mirror node before the API fulfils anything.
 *
 * Idempotency / replay protection: the Hedera transaction id inside the signed
 * payload is the payment id. `store.insertOnce("payment", txId, ...)` runs
 * before settlement, so a reused payment payload can never fulfil twice.
 */
import { x402ResourceServer, type FacilitatorClient } from "@x402/core/server";
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import type { Network, PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { inspectHederaTransaction } from "@x402/hedera";
import {
  formatHbar,
  hashscanTxUrl,
  nowIso,
  store,
  type PaymentRecord,
  type ServiceType,
} from "@continuum/shared";
import {
  EXACT_SCHEME,
  HBAR_ASSET,
  HBAR_DECIMALS,
  loadGateConfig,
  X402_VERSION,
  type GateConfig,
} from "./config.ts";
import { createFacilitatorClient, withTimeout } from "./facilitator.ts";
import { classifyCounterparty } from "./classify.ts";
import { waitForTransaction } from "./mirror.ts";

export type GatedService = Exclude<ServiceType, "external_input">;

const SERVICE_DESCRIPTIONS: Record<GatedService, string> = {
  security_assessment: "Security posture assessment of a protected agent's treasury, execution authority and identity.",
  recovery_exercise: "Controlled credential-compromise exercise with autonomous rotation, independent verification and an HCS-anchored attestation.",
  attestation_verification: "Independent verification of a Continuum recovery attestation against on-chain evidence.",
};

export type GateOutcome =
  | { kind: "paid"; payment: PaymentRecord; paymentResponseHeader: string }
  | { kind: "reject"; status: number; body: Record<string, unknown>; headers: Record<string, string> };

export class X402PaymentGate {
  readonly cfg: GateConfig;
  private readonly server: x402ResourceServer;
  private initialized: Promise<void> | null = null;

  constructor(cfg?: GateConfig, facilitatorClient?: FacilitatorClient) {
    this.cfg = cfg ?? loadGateConfig();
    this.server = new x402ResourceServer(
      facilitatorClient ?? createFacilitatorClient(this.cfg),
    ).register(this.cfg.network as Network, new ExactHederaScheme());
  }

  /** Fetch the facilitator's supported kinds once (fills extra.feePayer). */
  async initialize(): Promise<void> {
    this.initialized ??= this.server.initialize();
    try {
      await this.initialized;
    } catch (e) {
      this.initialized = null; // a failed sync must not be cached as success
      throw e;
    }
  }

  async requirements(service: GatedService): Promise<PaymentRequirements[]> {
    await this.initialize();
    return this.server.buildPaymentRequirements({
      scheme: EXACT_SCHEME,
      payTo: this.cfg.payTo,
      price: { amount: this.cfg.prices[service], asset: HBAR_ASSET },
      network: this.cfg.network,
      maxTimeoutSeconds: this.cfg.maxTimeoutSeconds,
    });
  }

  /** The 402 challenge: protocol in the header, human-readable price in the body. */
  async challenge(service: GatedService, resourceUrl: string, error?: string): Promise<GateOutcome> {
    const accepts = await this.requirements(service);
    const paymentRequired = {
      x402Version: X402_VERSION,
      ...(error ? { error } : {}),
      resource: {
        url: resourceUrl,
        description: SERVICE_DESCRIPTIONS[service],
        mimeType: "application/json",
        serviceName: "Continuum",
      },
      accepts,
    };
    const price = this.cfg.prices[service];
    return {
      kind: "reject",
      status: 402,
      headers: {
        "PAYMENT-REQUIRED": encodePaymentRequiredHeader(paymentRequired),
        "Cache-Control": "no-store",
      },
      body: {
        error: "payment_required",
        message: `This endpoint is paid. Send ${formatHbar(price)} with the PAYMENT-SIGNATURE header and retry.`,
        service,
        price: { amount: price, asset: "HBAR", decimals: HBAR_DECIMALS, display: formatHbar(price) },
        scheme: EXACT_SCHEME,
        network: this.cfg.network,
        payTo: this.cfg.payTo,
        x402Version: X402_VERSION,
        accepts,
      },
    };
  }

  private reject(status: number, body: Record<string, unknown>, headers: Record<string, string> = {}): GateOutcome {
    return { kind: "reject", status, body, headers };
  }

  /**
   * Verify, settle, confirm and record a payment presented in a
   * PAYMENT-SIGNATURE header. Fulfillment is the caller's job and must only
   * happen when this returns `{ kind: "paid" }`.
   */
  async settle(service: GatedService, signatureHeader: string, resourceUrl: string): Promise<GateOutcome> {
    let payload: PaymentPayload;
    try {
      payload = decodePaymentSignatureHeader(signatureHeader);
    } catch {
      return this.reject(402, { error: "invalid_payment", message: "PAYMENT-SIGNATURE is not a valid x402 v2 payment payload" });
    }

    // Match the client-accepted requirements against the ones we issue, field
    // by field. Unsupported network/asset/amount/payTo never reaches a
    // facilitator; it is rejected here.
    const ours = await this.requirements(service).catch(() => null);
    if (!ours) {
      return this.reject(503, { error: "facilitator_unavailable", message: "payment facilitator could not be reached; retry shortly" });
    }
    const requirement = ours.find(
      (r) =>
        r.scheme === payload.accepted?.scheme &&
        r.network === payload.accepted?.network &&
        r.asset === payload.accepted?.asset &&
        r.amount === payload.accepted?.amount &&
        r.payTo === payload.accepted?.payTo,
    );
    if (!requirement) {
      return this.challenge(service, resourceUrl, "payment requirements do not match this service (scheme, network, asset, amount or payTo)");
    }

    // Replay protection: the transaction id inside the signed payload is the
    // payment id. First presenter wins; a reused payload is rejected before it
    // can settle twice.
    let txId: string;
    let inspectedPayer: string | undefined;
    try {
      const txBase64 = (payload.payload as { transaction?: unknown }).transaction;
      if (typeof txBase64 !== "string") throw new Error("no transaction in payload");
      const inspected = inspectHederaTransaction(txBase64);
      txId = inspected.transactionId;
      inspectedPayer = inspected.hbarTransfers.find((t) => BigInt(t.amount) < 0n)?.accountId ?? undefined;
    } catch (e) {
      return this.reject(402, {
        error: "invalid_payment",
        message: `payment payload does not contain a parseable Hedera transaction: ${e instanceof Error ? e.message : String(e)}`,
      });
    }

    const pendingRecord: PaymentRecord = {
      paymentId: txId,
      customerAccount: inspectedPayer ?? "unknown",
      serviceProviderAccount: requirement.payTo,
      direction: "revenue",
      serviceType: service,
      amount: requirement.amount,
      asset: requirement.asset === HBAR_ASSET ? "HBAR" : requirement.asset,
      assetDecimals: requirement.asset === HBAR_ASSET ? HBAR_DECIMALS : 6,
      network: "hedera-testnet",
      transactionId: txId,
      txUrl: hashscanTxUrl(txId),
      settlementStatus: "pending",
      timestamp: nowIso(),
      // Fail closed: unclassified is never counted as external revenue.
      externalCounterparty: false,
      counterpartyLabel: "unclassified",
      memo: `x402 ${service}`,
    };
    if (!store.insertOnce("payment", txId, pendingRecord)) {
      return this.reject(402, {
        error: "payment_replay",
        message: `payment ${txId} was already presented; each request needs a freshly signed payment`,
      });
    }

    const fail = (status: number, body: Record<string, unknown>): GateOutcome => {
      store.put("payment", txId, { ...pendingRecord, settlementStatus: "failed", memo: `${pendingRecord.memo}; ${String(body.error)}` });
      return this.reject(status, body);
    };

    // Verify with the facilitator (signature, balances, pure transfer, fee payer).
    let payer: string | undefined = inspectedPayer;
    try {
      const v = await withTimeout(
        this.server.verifyPayment(payload, requirement),
        this.cfg.facilitatorTimeoutMs,
        "facilitator verify",
      );
      if (!v.isValid) {
        return fail(402, { error: "payment_invalid", reason: v.invalidReason, message: v.invalidMessage ?? "payment verification failed" });
      }
      if (typeof v.payer === "string" && v.payer) payer = v.payer;
    } catch (e) {
      return fail(502, { error: "facilitator_verify_failed", message: e instanceof Error ? e.message : String(e) });
    }

    // Settle: the facilitator co-signs as fee payer and submits to Hedera.
    let settleResponse;
    try {
      settleResponse = await withTimeout(
        this.server.settlePayment(payload, requirement),
        this.cfg.facilitatorTimeoutMs,
        "facilitator settle",
      );
    } catch (e) {
      return fail(502, { error: "facilitator_settle_failed", message: e instanceof Error ? e.message : String(e) });
    }
    const settledTxId = settleResponse.transaction || txId;
    if (!settleResponse.success || !settledTxId) {
      return fail(402, {
        error: "settlement_failed",
        reason: settleResponse.errorReason,
        message: settleResponse.errorMessage ?? "the facilitator did not settle the payment",
      });
    }

    // Confirm on the mirror node before fulfilling anything.
    const confirmed = await waitForTransaction(settledTxId, this.cfg.confirmTimeoutMs);
    if (!confirmed) {
      return fail(503, {
        error: "settlement_unconfirmed",
        message: `payment ${settledTxId} settled but is not visible on the mirror node yet; check ${hashscanTxUrl(settledTxId)}`,
        transactionId: settledTxId,
      });
    }
    if (confirmed.result !== "SUCCESS") {
      return fail(402, {
        error: "settlement_failed_onchain",
        message: `payment transaction ${settledTxId} reached consensus as ${confirmed.result}`,
        transactionId: settledTxId,
      });
    }

    // Classify the payer before writing the final record: builder-controlled
    // accounts (env, marked, or builder-funded by provenance) are demo revenue.
    const classification = payer ? await classifyCounterparty(payer) : { external: false, reason: "unverified: no payer in settlement" };

    const payment: PaymentRecord = {
      ...pendingRecord,
      customerAccount: payer ?? "unknown",
      externalCounterparty: classification.external,
      counterpartyLabel: classification.reason,
      transactionId: settledTxId,
      txUrl: hashscanTxUrl(settledTxId),
      settlementStatus: "settled",
      timestamp: nowIso(),
    };
    store.put("payment", txId, payment);
    if (settledTxId !== txId) store.put("payment", settledTxId, payment);

    return { kind: "paid", payment, paymentResponseHeader: encodePaymentResponseHeader(settleResponse) };
  }
}

let singleton: X402PaymentGate | undefined;
/** One gate per process (shares the facilitator kind cache). */
export function getGate(): X402PaymentGate {
  singleton ??= new X402PaymentGate();
  return singleton;
}

/** Convenience for the API: current prices in tinybars. */
export function priceOf(service: GatedService): string {
  return getGate().cfg.prices[service];
}
