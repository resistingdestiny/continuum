/**
 * Shared helpers for the paid-route HTTP tests: a structurally valid
 * PAYMENT-SIGNATURE header (an unsigned, never-submitted transfer encoding)
 * and an X402PaymentGate with a scripted facilitator and mirror confirmation.
 * No keys, no network.
 */
import { AccountId, Hbar, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import { HBAR_ASSET, X402PaymentGate } from "@continuum/payments";

export const TEST_PAY_TO = "0.0.1234";
export const TEST_PAYER = "0.0.7777";
export const TEST_AMOUNT = "500000000"; // PRICE_RECOVERY default
export const TEST_RESOURCE = "http://127.0.0.1:8790/api/recovery-exercises";

export function makePaymentHeader(txId: string, opts?: { amount?: string; payTo?: string; resource?: string }): string {
  const amount = opts?.amount ?? TEST_AMOUNT;
  const payTo = opts?.payTo ?? TEST_PAY_TO;
  const transfer = new TransferTransaction()
    .setTransactionId(TransactionId.fromString(txId))
    .setNodeAccountIds([AccountId.fromString("0.0.3")])
    .addHbarTransfer(TEST_PAYER, Hbar.fromTinybars((BigInt(amount) * -1n).toString()))
    .addHbarTransfer(payTo, Hbar.fromTinybars(amount))
    .freeze();
  return encodePaymentSignatureHeader({
    x402Version: 2,
    resource: { url: opts?.resource ?? TEST_RESOURCE, description: "test", mimeType: "application/json" },
    accepted: {
      scheme: "exact",
      network: "hedera:testnet",
      asset: HBAR_ASSET,
      amount,
      payTo,
      maxTimeoutSeconds: 120,
      extra: { feePayer: "0.0.7162784" },
    },
    payload: { transaction: Buffer.from(transfer.toBytes()).toString("base64") },
  });
}

export interface ScriptedGateOpts {
  /** Milliseconds the facilitator takes to settle. */
  settleDelayMs?: number;
  settleSuccess?: boolean;
  /** Which transfer encodings verify as valid; others get isValid:false. */
  validTransactions?: Set<string>;
  /** Runs inside settle, e.g. to inject a job mid-flight. */
  onSettle?: () => void;
}

export function makeScriptedGate(opts: ScriptedGateOpts = {}): X402PaymentGate {
  const payTo = TEST_PAY_TO;
  const amount = TEST_AMOUNT;
  const facilitator = {
    getSupported: async () => ({
      kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet" as const, extra: { feePayer: "0.0.7162784" } }],
      extensions: [],
      signers: {},
    }),
    verify: async (payload: { payload?: { transaction?: string } }) => {
      const tx = payload.payload?.transaction ?? "";
      const valid = opts.validTransactions ? opts.validTransactions.has(tx) : true;
      return valid ? { isValid: true, payer: TEST_PAYER } : { isValid: false, invalidReason: "scripted invalid", payer: undefined };
    },
    settle: async (payload: { payload?: { transaction?: string } }) => {
      if (opts.settleDelayMs) await new Promise((r) => setTimeout(r, opts.settleDelayMs));
      opts.onSettle?.();
      if (opts.settleSuccess === false) {
        return { success: false, transaction: "", errorReason: "scripted rejection", network: "hedera:testnet" as const };
      }
      return { success: true, transaction: "", network: "hedera:testnet" as const, payer: TEST_PAYER };
    },
  };
  const confirm = async () => ({
    transaction_id: "0.0.7777@1.0",
    result: "SUCCESS",
    nonce: 0,
    charged_tx_fee: 0,
    transfers: [
      { account: TEST_PAYER, amount: -Number(amount) },
      { account: payTo, amount: Number(amount) },
    ],
  });
  return new X402PaymentGate(
    {
      network: "hedera:testnet",
      payTo,
      facilitatorMode: "remote",
      facilitatorUrl: "http://facilitator.test",
      facilitatorTimeoutMs: 5_000,
      confirmTimeoutMs: 1_000,
      prices: { security_assessment: "100000000", recovery_exercise: amount, attestation_verification: "10000000" },
      maxTimeoutSeconds: 120,
    },
    facilitator,
    confirm,
  );
}
