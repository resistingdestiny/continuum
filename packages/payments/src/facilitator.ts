/**
 * Facilitator selection. `remote` posts verify/settle to an HTTP facilitator
 * (Blocky402 testnet by default, x402.org as fallback). `local` runs the same
 * @x402/hedera exact scheme in process with Continuum's own account as fee
 * payer, for when the remote facilitator stops submitting. The wire format and
 * receipts are identical either way; only `extra.feePayer` changes.
 *
 * The local facilitator is registered on the concrete network "hedera:testnet",
 * never "hedera:*": the resource server copies extra.feePayer out of the kind
 * that matches the requested network, and a wildcard kind does not match.
 */
import { x402Facilitator } from "@x402/core/facilitator";
import { HTTPFacilitatorClient, type FacilitatorClient } from "@x402/core/server";
import type { Network } from "@x402/core/types";
import {
  AccountId,
  Client,
  PrivateKey,
  createHederaPreflightTransfer,
  createHederaSignAndSubmitTransaction,
  createHederaVerifyPayerSignature,
  toFacilitatorHederaSigner,
} from "@x402/hedera";
import { ExactHederaScheme as FacilitatorScheme } from "@x402/hedera/exact/facilitator";
import { env } from "@continuum/shared";
import { HEDERA_NETWORK, type GateConfig } from "./config.ts";

export function createFacilitatorClient(cfg: GateConfig): FacilitatorClient {
  if (cfg.facilitatorMode === "local") return createLocalFacilitator(cfg);
  return new HTTPFacilitatorClient({ url: cfg.facilitatorUrl, timeoutMs: cfg.facilitatorTimeoutMs });
}

export function createLocalFacilitator(cfg: GateConfig): FacilitatorClient {
  const accountId = AccountId.fromString(env.req("CONTINUUM_ACCOUNT_ID"));
  const key = PrivateKey.fromStringECDSA(env.req("CONTINUUM_ACCOUNT_KEY").replace(/^0x/i, ""));

  const buildClient = (network: string): Client => {
    if (network !== HEDERA_NETWORK) throw new Error(`local facilitator settles ${HEDERA_NETWORK}, not ${network}`);
    const client = Client.forTestnet();
    client.setOperator(accountId, key);
    return client;
  };

  const signer = toFacilitatorHederaSigner({
    getAddresses: () => [accountId.toString()],
    signAndSubmitTransaction: createHederaSignAndSubmitTransaction(buildClient, key),
    verifyPayerSignature: createHederaVerifyPayerSignature(),
    preflightTransfer: createHederaPreflightTransfer(),
  });

  const facilitator = new x402Facilitator().register(HEDERA_NETWORK as Network, new FacilitatorScheme(signer));

  return {
    getSupported: async () => {
      const supported = facilitator.getSupported();
      return {
        ...supported,
        kinds: supported.kinds.map((kind) => ({ ...kind, network: kind.network as `${string}:${string}` })),
      };
    },
    verify: (payload, requirements) => facilitator.verify(payload, requirements),
    settle: (payload, requirements) => facilitator.settle(payload, requirements),
  };
}

/** Race a facilitator call against a timeout so a hanging facilitator cannot hang the API. */
export async function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_r, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}
