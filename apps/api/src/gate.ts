/**
 * x402 payment gate (OWNER: payments workstream). Real Hedera testnet x402:
 * no PAYMENT-SIGNATURE header -> 402 with requirements; with a header ->
 * verify, settle, confirm on the mirror node, then fulfil. The settled Hedera
 * transaction id becomes res.locals.paymentId and a revenue PaymentRecord.
 * Replay protection lives in the gate core (store.insertOnce on the tx id).
 *
 * `precheck` validates the request BEFORE any money moves: a request that the
 * handler would reject (unknown agent, ineligible for exercises) is answered
 * with a plain 4xx and never reaches a facilitator.
 */
import type { Request, RequestHandler } from "express";
import { env, type ServiceType } from "@continuum/shared";
import { getGate, type GatedService } from "@continuum/payments";

export function paymentGate(
  service: ServiceType,
  precheck?: (req: Request) => string | null,
): RequestHandler {
  const gated = service as GatedService;
  return async (req, res, next) => {
    try {
      const invalid = precheck?.(req);
      if (invalid) {
        res.status(400).json({ error: invalid });
        return;
      }
      const gate = getGate();
      const resourceUrl = `${env.publicApiBase()}${req.originalUrl}`;
      const signatureHeader = req.header("PAYMENT-SIGNATURE") ?? req.header("X-PAYMENT");
      if (!signatureHeader) {
        const challenge = await gate.challenge(gated, resourceUrl);
        if (challenge.kind === "reject") {
          res.status(challenge.status).set(challenge.headers).json(challenge.body);
          return;
        }
      }
      const outcome = await gate.settle(gated, signatureHeader!, resourceUrl);
      if (outcome.kind === "reject") {
        res.status(outcome.status).set(outcome.headers).json(outcome.body);
        return;
      }
      res.setHeader("PAYMENT-RESPONSE", outcome.paymentResponseHeader);
      res.locals.paymentId = outcome.payment.paymentId;
      res.locals.payment = outcome.payment;
      next();
    } catch (e) {
      next(e);
    }
  };
}
