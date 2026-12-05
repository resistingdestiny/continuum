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
 *
 * When the route's overall deadline has already answered, nothing new starts:
 * no settle call, and a settle that completes late has its fulfilment claim
 * released so the same header can fulfil on retry.
 */
import type { Request, RequestHandler } from "express";
import { env, type ServiceType } from "@continuum/shared";
import { getGate, type GatedService } from "@continuum/payments";
import { releaseExerciseReservation } from "./exercise-precheck.ts";

function alreadyAnswered(res: Parameters<RequestHandler>[1]): boolean {
  return res.headersSent || Boolean(res.locals?.exerciseDeadlineFired);
}

export function paymentGate(
  service: ServiceType,
  precheck?: (req: Request) => string | null,
  /** Runs after the payment verifies, before anything settles (e.g. reserve a slot). */
  beforeSettle?: (req: Request, res: Parameters<RequestHandler>[1]) => { status: number; body: Record<string, unknown> } | undefined,
): RequestHandler {
  const gated = service as GatedService;
  return async (req, res, next) => {
    try {
      const invalid = precheck?.(req);
      if (invalid) {
        res.status(400).json({ error: invalid });
        return;
      }
      if (alreadyAnswered(res)) return;
      const gate = getGate();
      const resourceUrl = `${env.publicApiBase()}${req.originalUrl}`;
      const signatureHeader = req.header("PAYMENT-SIGNATURE") ?? req.header("X-PAYMENT");
      if (!signatureHeader) {
        const challenge = await gate.challenge(gated, resourceUrl);
        if (challenge.kind === "reject") {
          // The route deadline may have answered while the challenge was built.
          if (alreadyAnswered(res)) return;
          res.status(challenge.status).set(challenge.headers).json(challenge.body);
          return;
        }
      }
      const outcome = await gate.settle(gated, signatureHeader!, resourceUrl, {
        beforeSettle: beforeSettle
          ? () => {
              const veto = beforeSettle(req, res);
              return veto ? { kind: "reject", status: veto.status, body: veto.body, headers: {} } : undefined;
            }
          : undefined,
      });
      if (outcome.kind === "reject") {
        // The route deadline may have answered while the payment was settling.
        if (alreadyAnswered(res)) return;
        res.status(outcome.status).set(outcome.headers).json(outcome.body);
        return;
      }
      // The route answered while this payment was settling: release the
      // fulfilment claim so a retry with the same header still gets the job.
      if (alreadyAnswered(res)) {
        gate.releaseFulfillment(outcome.payment.paymentId, "route answered before fulfilment");
        console.warn(`[gate] settled payment ${outcome.payment.paymentId} ended with no job; fulfilment released`);
        return;
      }
      res.setHeader("PAYMENT-RESPONSE", outcome.paymentResponseHeader);
      res.locals.paymentId = outcome.payment.paymentId;
      res.locals.payment = outcome.payment;
      next();
    } catch (e) {
      next(e);
    } finally {
      // The precheck hold ends when the gate is done with this request, whatever
      // happened (challenge, refusal, paid, or a late finish after the deadline).
      const token = res.locals?.exerciseHold as string | undefined;
      const agentId = res.locals?.exerciseHoldAgent as string | undefined;
      if (token && agentId) releaseExerciseReservation(agentId, token);
    }
  };
}
