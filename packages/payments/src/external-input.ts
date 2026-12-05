/**
 * Autonomous purchase of a genuine operating input. Continuum looks for real
 * third-party x402 resources on hedera:testnet through the facilitators'
 * discovery endpoints (the x402 "bazaar"), picks a useful one (market price
 * data for the assessment path), pays for it with its own business account,
 * and records an expense.
 *
 * The buy path is generic: it works against any x402 Hedera endpoint, not only
 * the discovered default.
 */
import type { PaymentRequirements } from "@x402/core/types";
import { env, nowIso, store, type ExternalInputPurchase, type PaymentRecord } from "@continuum/shared";
import { DEFAULT_FACILITATOR_URL, FALLBACK_FACILITATOR_URL, HBAR_ASSET } from "./config.ts";
import { createPaidFetch } from "./payer.ts";
import { ledger } from "./ledger.ts";

export interface DiscoveredResource {
  resource: string;
  description?: string;
  accepts: PaymentRequirements[];
  facilitator: string;
  inputSchema?: { method?: string; pathParams?: Record<string, string>; queryParams?: Record<string, unknown> };
}

interface DiscoveryResponse {
  x402Version?: number;
  items?: {
    resource: string;
    description?: string;
    accepts?: PaymentRequirements[];
    extensions?: {
      bazaar?: {
        info?: { input?: { type?: string; method?: string; pathParams?: Record<string, string>; queryParams?: Record<string, unknown> } };
      };
    };
  }[];
}

/** List third-party x402 resources the facilitators advertise for hedera:testnet. */
export async function discoverExternalInputs(
  facilitators: string[] = [env.opt("X402_FACILITATOR_URL") ?? DEFAULT_FACILITATOR_URL, FALLBACK_FACILITATOR_URL],
): Promise<DiscoveredResource[]> {
  const out: DiscoveredResource[] = [];
  for (const base of facilitators) {
    const root = base.replace(/\/+$/, "").replace(/\/facilitator$/, "");
    try {
      const res = await fetch(`${root}/discovery/resources`, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) continue;
      const body = (await res.json()) as DiscoveryResponse;
      for (const item of body.items ?? []) {
        const accepts = (item.accepts ?? []).filter((a) => a.network === "hedera:testnet" && a.scheme === "exact");
        if (accepts.length === 0) continue;
        out.push({
          resource: item.resource,
          description: item.description,
          accepts,
          facilitator: base,
          inputSchema: item.extensions?.bazaar?.info?.input,
        });
      }
    } catch {
      // a facilitator that does not answer discovery is skipped, not fatal
    }
  }
  return out;
}

/** Prefer a cheap HBAR-priced resource that returns market data. */
export function pickDefaultInput(resources: DiscoveredResource[]): DiscoveredResource | undefined {
  const hbarPriced = resources
    .map((r) => ({ r, hbar: r.accepts.find((a) => a.asset === HBAR_ASSET) }))
    .filter((x): x is { r: DiscoveredResource; hbar: PaymentRequirements } => !!x.hbar);
  const useful = hbarPriced.find((x) => /price|market|oracle|quote|intel/i.test(x.r.description ?? x.r.resource));
  return (useful ?? hbarPriced[0])?.r;
}

/** Max Continuum will pay for one bought input, in tinybars (default 0.05 HBAR). */
export function maxInputPriceTinybars(): bigint {
  return BigInt(env.opt("X402_MAX_INPUT_PRICE") ?? "5000000");
}

function instantiate(resource: DiscoveredResource): { url: string; method: string } {
  let url = resource.resource;
  const params = resource.inputSchema?.pathParams ?? {};
  for (const [k, v] of Object.entries(params)) url = url.replace(`:${k}`, encodeURIComponent(v));
  const qp = new URLSearchParams();
  for (const [k, v] of Object.entries(resource.inputSchema?.queryParams ?? {})) {
    if (typeof v === "string" && !v.startsWith("{")) qp.set(k, v);
  }
  const qs = qp.toString();
  return { url: qs ? `${url}?${qs}` : url, method: resource.inputSchema?.method ?? "GET" };
}

export interface BuyRequest {
  /** Exact resource URL to buy from; when absent, one is discovered. */
  url?: string;
  method?: string;
  /** Local spend cap in tinybars for this purchase. */
  maxTinybars?: bigint;
}

/**
 * The Continuum-side buyer. Uses the business account, enforces a local spend
 * cap, records the expense in the ledger, and returns the bought output.
 */
export function createExternalInput(): ExternalInputPurchase & { discover: typeof discoverExternalInputs } {
  const buy = async (purpose: string, request: unknown): Promise<{ output: unknown; payment: PaymentRecord }> => {
    const req = (request ?? {}) as BuyRequest;
    const cap = req.maxTinybars ?? maxInputPriceTinybars();

    let url = req.url;
    let method = req.method ?? "GET";
    if (!url) {
      const discovered = await discoverExternalInputs();
      const picked = pickDefaultInput(discovered);
      if (!picked) {
        throw new Error(
          `no third-party x402 resource on hedera:testnet found via facilitator discovery (checked ${DEFAULT_FACILITATOR_URL} and ${FALLBACK_FACILITATOR_URL})`,
        );
      }
      ({ url, method } = instantiate(picked));
    }

    const accountId = env.req("CONTINUUM_ACCOUNT_ID");
    const paidFetch = createPaidFetch({
      accountId,
      privateKey: env.req("CONTINUUM_ACCOUNT_KEY"),
      maxPerRequest: cap,
    });
    const { response, payment } = await paidFetch(url, { method });
    if (!payment) {
      throw new Error(`resource ${url} did not demand payment (HTTP ${response.status}); refusing to record a fake expense`);
    }
    const output = (await response.json().catch(() => response.text())) as unknown;
    const record: PaymentRecord = {
      ...payment,
      serviceType: "external_input",
      direction: "expense",
      memo: `bought input for: ${purpose} (${url})`,
      timestamp: nowIso(),
    };
    store.insertOnce("payment", record.paymentId, record);
    await ledger.record(record);
    return { output, payment: record };
  };
  return { buy, discover: discoverExternalInputs };
}
