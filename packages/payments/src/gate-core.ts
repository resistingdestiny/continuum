/**
 * Server side of the x402 gate: builds requirements (with the facilitator's
 * fee payer filled in), answers 402 challenges, verifies and settles payments,
 * and confirms settlement on the mirror node before the API fulfils anything.
 *
 * Safety rules encoded here:
 * - The Hedera transaction id inside the signed payload is the payment id.
 *   `store.insertOnce` runs only AFTER the facilitator has verified the payload,
 *   so garbage payloads and facilitator transport failures never burn a tx id.
 * - A settled-but-unconfirmed payment stays "pending": the tx id is not burned,
 *   a background poller keeps checking the mirror node, and the client may
 *   retry with the SAME payment header; once confirmed, the retry fulfils.
 * - A payment that already fulfilled a request can never fulfil twice: replay
 *   gets a fresh 402 challenge.
 * - The payment is bound to the resource: scheme, network, asset, amount and
 *   payTo must match the requirements, and the payload's resource URL must be
 *   this request's URL, so a header is not replayable across routes.
 * - Client-facing error messages are static; facilitator error text is logged,
 *   never echoed (only categorical reason codes travel).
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
import { waitForTransaction, type MirrorTransaction } from "./mirror.ts";

/** SDK transaction ids pad nanos to 9 digits (`@1700000001.0` -> `@1700000001.000000000`). */
export function canonicalTxId(txId: string): string {
  return txId.replace(/@(\d+)\.(\d+)$/, (_m, s: string, n: string) => `@${s}.${n.padStart(9, "0")}`);
}

export type GatedService = Exclude<ServiceType, "external_input">;

const SERVICE_DESCRIPTIONS: Record<GatedService, string> = {
  security_assessment: "Security posture assessment of a protected agent's treasury, execution authority and identity.",
  recovery_exercise: "Controlled credential-compromise exercise with autonomous rotation, independent verification and an HCS-anchored attestation.",
  attestation_verification: "Independent verification of a Continuum recovery attestation against on-chain evidence.",
};

export type GateOutcome =
  | { kind: "paid"; payment: PaymentRecord; paymentResponseHeader: string }
  | { kind: "reject"; status: number; body: Record<string, unknown>; headers: Record<string, string> };

/**
 * Runs after a payment is decoded and verified (or recognised from a previous
 * verify) but before anything is settled or fulfilled. Returning an outcome
 * vetoes the request: nothing is settled and no fulfilment is claimed.
 */
export type BeforeSettleHook = (info: { txId: string }) => GateOutcome | undefined;

/** Gate-managed extra fields on the stored payment doc (beyond PaymentRecord). */
interface StoredPayment extends PaymentRecord {
  fulfilled?: boolean;
  /** transport-level failures may be retried with the same payment header */
  retryable?: boolean;
  /** encoded PAYMENT-RESPONSE from the settle, for the fulfil-after-retry path */
  responseHeader?: string;
}

type ConfirmFn = (txId: string, timeoutMs: number) => Promise<MirrorTransaction | undefined>;

/** In-process lock so two concurrent requests cannot settle the same payment. */
const inFlight = new Set<string>();

/** Compare resource URLs ignoring a trailing slash. */
export function resourceUrlsMatch(presented: string | undefined, expected: string): boolean {
  const a = (presented ?? "").replace(/\/+$/, "");
  const b = expected.replace(/\/+$/, "");
  return a !== "" && a === b;
}

export class X402PaymentGate {
  readonly cfg: GateConfig & { backgroundConfirmTimeoutMs: number };
  private readonly server: x402ResourceServer;
  private readonly confirmFn: ConfirmFn;
  private initialized: Promise<void> | null = null;

  constructor(cfg?: GateConfig, facilitatorClient?: FacilitatorClient, confirmFn?: ConfirmFn) {
    this.cfg = {
      ...(cfg ?? loadGateConfig()),
      backgroundConfirmTimeoutMs: Number(process.env.X402_BG_CONFIRM_TIMEOUT_MS ?? 180_000),
    };
    this.server = new x402ResourceServer(
      facilitatorClient ?? createFacilitatorClient(this.cfg),
    ).register(this.cfg.network as Network, new ExactHederaScheme());
    this.confirmFn = confirmFn ?? waitForTransaction;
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

  /** Keep polling the mirror node after a settle confirm timed out. */
  private reconfirmInBackground(txId: string): void {
    void this.confirmFn(txId, this.cfg.backgroundConfirmTimeoutMs)
      .then((tx) => {
        const rec = store.get<StoredPayment>("payment", txId);
        if (!rec || rec.settlementStatus !== "pending") return;
        if (tx?.result === "SUCCESS") {
          store.put("payment", txId, { ...rec, settlementStatus: "settled", memo: `${rec.memo}; confirmed in background` });
        } else if (tx) {
          // On-chain failure is terminal. A timeout (no tx) leaves the record
          // pending so reconcile() and a same-header retry can still confirm it.
          store.put("payment", txId, {
            ...rec,
            settlementStatus: "failed",
            retryable: false,
            memo: `${rec.memo}; on-chain result ${tx.result}`,
          });
        }
      })
      .catch(() => {
        /* reconcile() picks the record up later */
      });
  }

  /** Upgrade a pending record when the mirror node confirms it. */
  private async confirmPending(rec: StoredPayment): Promise<StoredPayment> {
    const tx = await this.confirmFn(rec.transactionId, 5_000);
    if (tx?.result === "SUCCESS") {
      const updated: StoredPayment = { ...rec, settlementStatus: "settled", timestamp: nowIso() };
      store.put("payment", rec.paymentId, updated);
      return updated;
    }
    if (tx) {
      const failed: StoredPayment = { ...rec, settlementStatus: "failed", retryable: false };
      store.put("payment", rec.paymentId, failed);
      return failed;
    }
    return rec;
  }

  /**
   * Undo a fulfilment claim when the settled request never produced its fulfilment
   * (for example the route's overall deadline answered first). The payment stays
   * settled, so a retry with the same header fulfils through the normal path.
   */
  releaseFulfillment(paymentId: string, note: string): boolean {
    const rec = store.get<StoredPayment>("payment", paymentId);
    if (!rec?.fulfilled) return false;
    const memo = [rec.memo, `fulfilment released: ${note}`].filter(Boolean).join("; ");
    store.put("payment", paymentId, { ...rec, fulfilled: false, memo });
    return true;
  }

  /**
   * Hand out a paid outcome at most once per payment. The check and the write happen in one
   * synchronous step on the stored record, so two requests that both awaited a confirmation
   * cannot both fulfil.
   */
  private async paidOutcome(rec: StoredPayment, service: GatedService, resourceUrl: string): Promise<GateOutcome> {
    const current = store.get<StoredPayment>("payment", rec.paymentId);
    if (current?.fulfilled) {
      return this.challenge(service, resourceUrl, "payment already used; sign a fresh payment");
    }
    const fulfilled: StoredPayment = { ...(current ?? rec), ...rec, fulfilled: true };
    store.put("payment", rec.paymentId, fulfilled);
    return {
      kind: "paid",
      payment: fulfilled,
      paymentResponseHeader: rec.responseHeader ?? "",
    };
  }

  /**
   * Verify, settle, confirm and record a payment presented in a
   * PAYMENT-SIGNATURE header. Fulfillment is the caller's job and must only
   * happen when this returns `{ kind: "paid" }`.
   */
  async settle(
    service: GatedService,
    signatureHeader: string,
    resourceUrl: string,
    opts?: { beforeSettle?: BeforeSettleHook },
  ): Promise<GateOutcome> {
    let payload: PaymentPayload;
    try {
      payload = decodePaymentSignatureHeader(signatureHeader);
    } catch {
      return this.reject(402, { error: "invalid_payment", message: "PAYMENT-SIGNATURE is not a valid x402 v2 payment payload" });
    }

    const ours = await this.requirements(service).catch(() => null);
    if (!ours) {
      return this.reject(503, { error: "facilitator_unavailable", message: "payment verification is temporarily unavailable; retry shortly" });
    }
    const requirement = ours.find(
      (r) =>
        r.scheme === payload.accepted?.scheme &&
        r.network === payload.accepted?.network &&
        r.asset === payload.accepted?.asset &&
        r.amount === payload.accepted?.amount &&
        r.payTo === payload.accepted?.payTo,
    );
    // Bind the payment to this exact resource as part of the requirement match:
    // a header for another route (or another deployment) must not pay for this one.
    if (!requirement || !resourceUrlsMatch(payload.resource?.url, resourceUrl)) {
      return this.challenge(service, resourceUrl, "payment requirements do not match this service");
    }

    let txId: string;
    let inspectedPayer: string | undefined;
    try {
      const txBase64 = (payload.payload as { transaction?: unknown }).transaction;
      if (typeof txBase64 !== "string") throw new Error("no transaction in payload");
      const inspected = inspectHederaTransaction(txBase64);
      txId = canonicalTxId(inspected.transactionId);
      inspectedPayer = inspected.hbarTransfers.find((t) => BigInt(t.amount) < 0n)?.accountId ?? undefined;
    } catch {
      return this.reject(402, {
        error: "invalid_payment",
        message: "payment payload does not contain a parseable Hedera transaction",
      });
    }

    // One request per payment at a time, for stored records as well as fresh ones.
    if (inFlight.has(txId)) {
      return this.reject(409, { error: "payment_in_progress", message: "this payment is being processed; retry shortly" });
    }
    inFlight.add(txId);
    try {
      return await this.settleLocked(service, resourceUrl, payload, requirement, txId, inspectedPayer, opts);
    } finally {
      inFlight.delete(txId);
    }
  }

  private async settleLocked(
    service: GatedService,
    resourceUrl: string,
    payload: PaymentPayload,
    requirement: PaymentRequirements,
    txId: string,
    inspectedPayer: string | undefined,
    opts?: { beforeSettle?: BeforeSettleHook },
  ): Promise<GateOutcome> {
    // A payment this process has seen before: replay, retryable failure, or a
    // retry of a payment whose confirmation timed out.
    const existing = store.get<StoredPayment>("payment", txId);
    if (existing) {
      // A stored payment only ever pays for the service, amount and payee it was made for.
      if (
        existing.serviceType !== service ||
        existing.amount !== requirement.amount ||
        existing.serviceProviderAccount !== requirement.payTo
      ) {
        return this.challenge(service, resourceUrl, "this payment was made for a different service; sign a fresh payment");
      }
      // The payment was verified before its record existed; the hook runs before fulfilment.
      const veto = opts?.beforeSettle?.({ txId });
      if (veto) return veto;
      if (existing.settlementStatus === "settled") {
        if (existing.fulfilled) {
          // Already bought something with this payment: fresh challenge, never a second fulfilment.
          return this.challenge(service, resourceUrl, "payment already used; sign a fresh payment");
        }
        return this.paidOutcome(existing, service, resourceUrl);
      }
      if (existing.settlementStatus === "pending") {
        const updated = await this.confirmPending(existing);
        if (updated.settlementStatus === "settled") return this.paidOutcome(updated, service, resourceUrl);
        if (updated.settlementStatus === "pending") {
          this.reconfirmInBackground(txId);
          return this.reject(503, {
            error: "settlement_pending",
            message: "payment settled but is not confirmed on the mirror node yet; retry with the same payment header shortly",
            transactionId: txId,
          });
        }
        // failed on chain: fall through to the replay-style challenge
        return this.challenge(service, resourceUrl, "payment failed on chain; sign a fresh payment");
      }
      // failed
      if (!existing.retryable) {
        return this.challenge(service, resourceUrl, "payment already presented and failed; sign a fresh payment");
      }
      // Retryable transport failure. The earlier settle may have landed after all: check the
      // mirror node before settling again, so a landed payment is honoured, not re-submitted.
      const landed = await this.confirmFn(existing.transactionId, this.cfg.confirmTimeoutMs).catch(() => undefined);
      if (landed?.result === "SUCCESS") {
        const settled: StoredPayment = { ...existing, settlementStatus: "settled", retryable: false, timestamp: nowIso() };
        store.put("payment", txId, settled);
        return this.paidOutcome(settled, service, resourceUrl);
      }
      if (landed) {
        store.put("payment", txId, { ...existing, retryable: false });
        return this.challenge(service, resourceUrl, "payment failed on chain; sign a fresh payment");
      }
      // Not on chain: process it again.
    }
    return this.settleFresh(service, resourceUrl, payload, requirement, txId, inspectedPayer, opts);
  }

  private async settleFresh(
    service: GatedService,
    resourceUrl: string,
    payload: PaymentPayload,
    requirement: PaymentRequirements,
    txId: string,
    inspectedPayer: string | undefined,
    opts?: { beforeSettle?: BeforeSettleHook },
  ): Promise<GateOutcome> {
    const baseRecord: StoredPayment = {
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
    const fail = (status: number, body: Record<string, unknown>, opts: { retryable: boolean }): GateOutcome => {
      store.put("payment", txId, {
        ...baseRecord,
        settlementStatus: "failed",
        retryable: opts.retryable,
        memo: `${baseRecord.memo}; ${String(body.error)}`,
      });
      return this.reject(status, body);
    };

    // Verify FIRST: only a facilitator-validated payload earns a store record,
    // so garbage payloads and transport errors never burn a tx id.
    let payer: string | undefined = inspectedPayer;
    try {
      const v = await withTimeout(
        this.server.verifyPayment(payload, requirement),
        this.cfg.facilitatorTimeoutMs,
        "facilitator verify",
      );
      if (!v.isValid) {
        console.warn(`[gate] payment ${txId} failed verification: ${v.invalidReason ?? "unknown"}`);
        return this.reject(402, {
          error: "payment_invalid",
          reason: v.invalidReason,
          message: "payment verification failed",
        });
      }
      if (typeof v.payer === "string" && v.payer) payer = v.payer;
    } catch (e) {
      console.error(`[gate] facilitator verify error for ${txId}:`, e instanceof Error ? e.message : e);
      return this.reject(502, { error: "facilitator_verify_failed", message: "payment verification failed upstream; retry with the same payment header" });
    }

    // Verified but not yet recorded or settled: the hook may still veto cleanly.
    const veto = opts?.beforeSettle?.({ txId });
    if (veto) return veto;

    if (!store.insertOnce("payment", txId, baseRecord)) {
      // Another presenter already holds this tx id. A retryable transport
      // failure may be reclaimed; anything else is a genuine collision.
      const prior = store.get<StoredPayment>("payment", txId);
      if (prior?.retryable && prior.settlementStatus === "failed") {
        store.put("payment", txId, baseRecord);
      } else {
        return this.reject(409, { error: "payment_in_progress", message: "this payment is being processed; retry shortly" });
      }
    }

    let settleResponse;
    try {
      settleResponse = await withTimeout(
        this.server.settlePayment(payload, requirement),
        this.cfg.facilitatorTimeoutMs,
        "facilitator settle",
      );
    } catch (e) {
      console.error(`[gate] facilitator settle error for ${txId}:`, e instanceof Error ? e.message : e);
      // The facilitator may have submitted before the error. Ask the mirror node before
      // treating the payment as unsettled, so a payer is never charged without being served.
      const seen = await this.confirmFn(txId, this.cfg.confirmTimeoutMs).catch(() => undefined);
      if (seen?.result === "SUCCESS") {
        const settled: StoredPayment = { ...baseRecord, settlementStatus: "settled", timestamp: nowIso() };
        store.put("payment", txId, settled);
        return this.paidOutcome(settled, service, resourceUrl);
      }
      if (seen) {
        return fail(402, { error: "settlement_failed", message: "the payment failed on chain" }, { retryable: false });
      }
      return fail(502, { error: "facilitator_settle_failed", message: "settlement failed upstream; retry with the same payment header" }, { retryable: true });
    }
    const settledTxId = canonicalTxId(settleResponse.transaction || txId);
    if (!settleResponse.success || !settledTxId) {
      console.warn(`[gate] settle rejected for ${txId}: ${settleResponse.errorReason ?? "unknown"} ${settleResponse.errorMessage ?? ""}`);
      return fail(402, {
        error: "settlement_failed",
        reason: settleResponse.errorReason,
        message: "the facilitator did not settle the payment",
      }, { retryable: false });
    }
    // Persist the settle receipt on the pending record so a later
    // retry-with-same-header can return it after confirmation.
    store.put("payment", txId, { ...baseRecord, responseHeader: encodePaymentResponseHeader(settleResponse) });

    const confirmed = await this.confirmFn(settledTxId, this.cfg.confirmTimeoutMs);
    if (!confirmed) {
      // Settled on chain (the facilitator says so) but not visible yet: keep the
      // record pending, keep polling in the background, and let the client retry
      // with the same header. The tx id is deliberately NOT burned.
      this.reconfirmInBackground(settledTxId);
      return this.reject(503, {
        error: "settlement_pending",
        message: "payment settled but is not confirmed on the mirror node yet; retry with the same payment header shortly",
        transactionId: settledTxId,
      });
    }
    if (confirmed.result !== "SUCCESS") {
      return fail(402, {
        error: "settlement_failed_onchain",
        message: "the payment transaction failed on chain",
        transactionId: settledTxId,
      }, { retryable: false });
    }

    // Classify the payer before writing the final record: builder-controlled
    // accounts (env, marked, or builder-funded by provenance) are demo revenue.
    const classification = payer ? await classifyCounterparty(payer) : { external: false, kind: "unverified" as const, reason: "unverified: no payer in settlement" };

    const payment: StoredPayment = {
      ...baseRecord,
      customerAccount: payer ?? "unknown",
      externalCounterparty: classification.external,
      counterpartyLabel: classification.reason,
      transactionId: settledTxId,
      txUrl: hashscanTxUrl(settledTxId),
      settlementStatus: "settled",
      responseHeader: encodePaymentResponseHeader(settleResponse),
      timestamp: nowIso(),
    };
    store.put("payment", txId, payment);
    if (settledTxId !== txId) store.put("payment", settledTxId, payment);

    return this.paidOutcome(payment, service, resourceUrl);
  }
}

let singleton: X402PaymentGate | undefined;
/** One gate per process (shares the facilitator kind cache). */
export function getGate(): X402PaymentGate {
  singleton ??= new X402PaymentGate();
  return singleton;
}

/** Test-only: replace the process-wide gate with an injected one. */
export function setGateForTests(gate: X402PaymentGate | undefined): void {
  singleton = gate;
}

/** Convenience for the API: current prices in tinybars. */
export function priceOf(service: GatedService): string {
  return getGate().cfg.prices[service];
}
