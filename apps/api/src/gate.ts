/**
 * x402 payment gate. OWNER: Kimi 4 (payments). Replace this stub with the real
 * @x402 Hedera middleware. Contract: on success set res.locals.paymentId to the
 * recorded PaymentRecord id and call next(); otherwise answer 402 with requirements.
 */
import type { RequestHandler } from "express";
import type { ServiceType } from "@continuum/shared";

export function paymentGate(service: ServiceType): RequestHandler {
  return (_req, res) => {
    res.status(501).json({ error: `payment gate for ${service} not implemented yet` });
  };
}
