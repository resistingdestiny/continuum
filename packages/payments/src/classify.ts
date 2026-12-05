/**
 * Counterparty classification: is this payer a genuinely outside customer, or
 * an account the builders control? FAIL CLOSED for revenue: only an
 * affirmatively external counterparty counts as external revenue; any failed
 * or ambiguous lookup answers "unverified", which is never external.
 *
 * Three-valued verdict (kind):
 *   "builder"    affirmative: in the env set (any *_ACCOUNT_ID, BUILDER_ACCOUNT_IDS,
 *                KNOWN_BUILDER_ACCOUNTS), marked via markBuilderAccount(), or its
 *                first HBAR funding came from a builder account (mirror-node
 *                provenance, hollow accounts included).
 *   "external"   affirmative: funding provenance found, and the chain contains no
 *                builder account (system/genesis accounts like 0.0.2 end a chain
 *                as neutral, non-builder).
 *   "unverified" lookup failed, id unresolvable, or the chain is too deep.
 *                external=false. Never cached, so a later call retries.
 *
 * Verdicts are cached in the store; a cached "external" verdict is re-validated
 * against the builder sets on every read, so a late markBuilderAccount on the
 * account or its funder flips it.
 */
import { nowIso, store } from "@continuum/shared";
import { builderAccountIds } from "./config.ts";
import {
  accountTransactions,
  getAccount,
  getTransactionBatch,
  transactionsAtTimestamp,
  txPayerAccount,
  type MirrorTransaction,
} from "./mirror.ts";

export type CounterpartyKind = "builder" | "external" | "unverified";

export interface CounterpartyClass {
  /** true only for affirmatively external counterparties. */
  external: boolean;
  kind: CounterpartyKind;
  reason: string;
  /** Normalized 0.0.x account id when known. */
  accountId?: string;
}

const BUILDER_KV = "builder-accounts";
const CLASS_CACHE_PREFIX = "counterparty-class:";
const MAX_DEPTH = 3;

interface BuilderMarks {
  accounts: Record<string, { reason: string; markedAt: string }>;
}

/** Mark an account as builder-controlled (e.g. a freshly provisioned executor). */
export function markBuilderAccount(accountId: string, reason: string): void {
  const cur = store.get<BuilderMarks>("kv", BUILDER_KV) ?? { accounts: {} };
  cur.accounts[accountId] = { reason, markedAt: nowIso() };
  store.put("kv", BUILDER_KV, cur);
  // A mark invalidates any cached verdict for this account.
  writeCache(accountId, {
    external: false,
    kind: "builder",
    reason: `marked builder-controlled: ${reason}`,
    accountId,
    at: nowIso(),
  });
}

export function builderMarks(): Record<string, { reason: string; markedAt: string }> {
  return (store.get<BuilderMarks>("kv", BUILDER_KV) ?? { accounts: {} }).accounts;
}

interface CachedClass {
  external: boolean;
  kind: CounterpartyKind;
  reason: string;
  accountId?: string;
  /** For provenance verdicts: the account that first funded this one. */
  funder?: string;
  at: string;
}

function readCache(accountId: string): CachedClass | undefined {
  return store.get<CachedClass>("kv", CLASS_CACHE_PREFIX + accountId);
}

function writeCache(accountId: string, cls: CachedClass): void {
  store.put("kv", CLASS_CACHE_PREFIX + accountId, { ...cls, at: nowIso() });
}

/** EVM address -> numeric account id via the mirror node, or undefined. */
async function resolveAccountId(idOrEvm: string): Promise<string | undefined> {
  if (/^\d+\.\d+\.\d+$/.test(idOrEvm)) return idOrEvm;
  if (/^0x[0-9a-fA-F]{40}$/.test(idOrEvm)) {
    const acc = await getAccount(idOrEvm);
    return acc?.account;
  }
  return undefined;
}

/** The funder of an account: the negative counterpart of its first incoming HBAR transfer. */
function funderFromTransfers(
  txs: MirrorTransaction[],
  accountId: string,
): { funder: string; txId: string } | undefined {
  for (const tx of txs) {
    const transfers = (tx.transfers ?? []).filter((t) => !t.is_approval);
    const credit = transfers.find((t) => t.account === accountId && t.amount > 0);
    if (!credit) continue;
    // The matching debit is the funder; if amounts were bundled, the tx payer is the sponsor.
    const debit = transfers.find((t) => t.amount === -credit.amount && t.account !== accountId);
    const funder = debit?.account ?? txPayerAccount(tx.transaction_id ?? "");
    if (funder) return { funder, txId: tx.transaction_id ?? "" };
  }
  return undefined;
}

/**
 * Provenance check: who first funded this account? Handles hollow accounts
 * (auto-created by a transfer; their history does not show under account.id,
 * so the creation record is found via created_timestamp and its parent batch).
 * "genesis" means the account was never funded by anyone (system accounts).
 */
async function firstFunder(
  accountId: string,
): Promise<{ funder: string; via: string } | "genesis" | "unknown"> {
  const direct = funderFromTransfers(await accountTransactions(accountId, { order: "asc", limit: 10 }), accountId);
  if (direct) return { funder: direct.funder, via: `first incoming transfer in ${direct.txId}` };

  const account = await getAccount(accountId);
  if (!account) return "unknown";
  const created = account.created_timestamp;
  if (!created) return "unknown";
  const creationBatch = await transactionsAtTimestamp(created);
  const creation = creationBatch.find((t) => t.name === "CRYPTOCREATEACCOUNT") ?? creationBatch[0];
  if (!creation?.transaction_id) return "unknown";
  const fullBatch = await getTransactionBatch(creation.transaction_id);
  const parent = fullBatch.find((t) => t.nonce === 0) ?? fullBatch[0];
  if (!parent) return "unknown";
  const fromBatch = funderFromTransfers([parent], accountId);
  if (fromBatch) return { funder: fromBatch.funder, via: `auto-create funding transfer in ${fromBatch.txId}` };
  // No visible credit to the account itself: the sponsor is the parent's fee payer.
  const payer = txPayerAccount(parent.transaction_id ?? "");
  if (payer && payer !== accountId) return { funder: payer, via: `creation sponsored by payer of ${parent.transaction_id}` };
  return "genesis";
}

function inBuilderSets(accountId: string, marks: Record<string, { reason: string }>): string | null {
  if (builderAccountIds().has(accountId)) return "builder account (env)";
  if (accountId in marks) return `marked builder-controlled: ${marks[accountId].reason}`;
  return null;
}

/**
 * Classify a counterparty account (0.0.x id or 0x EVM address). Never throws:
 * on any failure the answer is kind "unverified", external=false.
 */
export async function classifyCounterparty(idOrEvm: string, depth = 0): Promise<CounterpartyClass> {
  const builder = (reason: string, accountId?: string): CounterpartyClass => ({ external: false, kind: "builder", reason, accountId });
  const unverified = (reason: string, accountId?: string): CounterpartyClass => ({ external: false, kind: "unverified", reason, accountId });
  try {
    if (depth > MAX_DEPTH) return unverified(`funding chain deeper than ${MAX_DEPTH} hops`);
    const accountId = await resolveAccountId(idOrEvm).catch(() => undefined);
    const id = accountId ?? idOrEvm;
    const marks = builderMarks();

    const direct = inBuilderSets(id, marks);
    if (direct) return builder(direct, id);

    const cached = readCache(id);
    if (cached) {
      // A cached verdict is trusted only while its funder is still outside the
      // builder sets; a late markBuilderAccount on the funder must flip it.
      if (cached.funder && inBuilderSets(cached.funder, marks)) {
        // fall through to a fresh provenance pass
      } else {
        return { external: cached.external, kind: cached.kind, reason: cached.reason, accountId: id };
      }
    }

    if (!accountId) return unverified(`${idOrEvm} is not a resolvable Hedera account`);

    let funding: { funder: string; via: string } | "genesis" | "unknown";
    try {
      funding = await firstFunder(accountId);
    } catch (e) {
      return unverified(`mirror node lookup failed (${e instanceof Error ? e.message : String(e)})`, accountId);
    }
    if (funding === "unknown") return unverified("funding provenance not found on mirror node", accountId);
    if (funding === "genesis") {
      const cls: CounterpartyClass = { external: true, kind: "external", reason: "system/genesis account, no funder", accountId };
      writeCache(accountId, { ...cls, at: nowIso() });
      return cls;
    }

    const funderDirect = inBuilderSets(funding.funder, marks);
    if (funderDirect) {
      const cls = builder(`first funded by builder account ${funding.funder} (${funding.via})`, accountId);
      writeCache(accountId, { ...cls, funder: funding.funder, at: nowIso() });
      return cls;
    }
    // Recurse up the funding chain. A builder ancestor makes the account
    // builder-controlled; an external ancestor makes it external; an
    // unverifiable ancestor leaves it unverified (still not external revenue).
    const parent = await classifyCounterparty(funding.funder, depth + 1);
    if (parent.kind === "builder") {
      const cls = builder(`first funded by builder-controlled ${funding.funder} (${funding.via}; ${parent.reason})`, accountId);
      writeCache(accountId, { ...cls, funder: funding.funder, at: nowIso() });
      return cls;
    }
    if (parent.kind === "unverified") {
      return unverified(`funder ${funding.funder} unverifiable (${parent.reason})`, accountId);
    }
    const cls: CounterpartyClass = {
      external: true,
      kind: "external",
      reason: `external: first funded by ${funding.funder}, no builder link (${funding.via})`,
      accountId,
    };
    writeCache(accountId, { ...cls, funder: funding.funder, at: nowIso() });
    return cls;
  } catch (e) {
    return unverified(e instanceof Error ? e.message : String(e));
  }
}
