/**
 * Pure checks the verifier and attestation service share. Kept free of network calls
 * so the security boundaries can be tested without a chain.
 */
import { decodeErrorResult, type Hex, type Log } from "viem";
import type { RecoveryAttestation, TxRef } from "@continuum/shared/schemas";
import { VAULT_ABI } from "./vault-abi.ts";

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Reverts the verifier accepts as proof the old authority was rejected by the vault. */
/** Only the vault refusing a non-executor proves the retired key lost its authority. */
export const ACCEPTED_REJECTION_ERRORS = ["NotExecutor"] as const;

export function addressesEqual(a: string, b: string): boolean {
  return eq(a, b);
}

/** Keep only logs emitted by the vault. An identical event from another contract must not count. */
export function vaultLogs<T extends { address: string }>(logs: T[] | undefined, vault: string): T[] {
  return (logs ?? []).filter((l) => eq(l.address, vault));
}

export function toViemLogs(logs: { address: string; data: string; topics: string[] }[]): Log[] {
  return logs.map((l) => ({
    address: l.address as Hex,
    data: l.data as Hex,
    topics: l.topics as [Hex, ...Hex[]],
  })) as unknown as Log[];
}

export interface DecodedRevert {
  errorName: string;
  /** True only for NotExecutor. Any other failure is not proof the key lost its authority. */
  accepted: boolean;
}

/**
 * Decode mirror-node revert data. Hedera returns the selector (and args) as hex, e.g.
 * `0xc32d1d76` for NotExecutor. A non-hex or unknown payload is not an accepted rejection.
 */
export function decodeVaultRevert(errorMessage: string | null | undefined): DecodedRevert | undefined {
  if (!errorMessage) return undefined;
  const hex = errorMessage.startsWith("0x") ? errorMessage : `0x${errorMessage}`;
  if (!/^0x[0-9a-fA-F]*$/.test(hex) || (hex.length - 2) % 2 !== 0 || hex.length < 10) return undefined;
  try {
    const decoded = decodeErrorResult({ abi: VAULT_ABI, data: hex as Hex });
    const accepted = (ACCEPTED_REJECTION_ERRORS as readonly string[]).includes(decoded.errorName);
    return { errorName: decoded.errorName, accepted };
  } catch {
    return undefined;
  }
}

/**
 * Tinybar flows recorded by the vault's own events. Caller-supplied outflow figures are
 * not used. Payments and sweeps leave the vault; deposits enter it. HBAR spent on
 * hbar->token swaps is an outflow; HBAR received from token->hbar swaps is an inflow.
 */
export function sumVaultFlows(events: {
  payments: { amount: bigint }[];
  deposits?: { amount: bigint }[];
  sweeps?: { amount: bigint }[];
  defi: { action: Hex; amountIn: bigint; amountOut: bigint; target: string }[];
  swapHbarForTokens: Hex;
  swapTokensForHbar: Hex;
}): {
  paymentOut: bigint;
  depositIn: bigint;
  sweepOut: bigint;
  defiHbarOut: bigint;
  defiHbarIn: bigint;
  tokensBought: Map<string, { hbarIn: bigint; units: bigint }>;
} {
  let paymentOut = 0n;
  for (const p of events.payments) paymentOut += p.amount;
  let depositIn = 0n;
  for (const d of events.deposits ?? []) depositIn += d.amount;
  let sweepOut = 0n;
  for (const s of events.sweeps ?? []) sweepOut += s.amount;
  let defiHbarOut = 0n;
  let defiHbarIn = 0n;
  const tokensBought = new Map<string, { hbarIn: bigint; units: bigint }>();
  for (const ev of events.defi) {
    const action = ev.action.toLowerCase();
    const target = ev.target.toLowerCase();
    if (action === events.swapHbarForTokens.toLowerCase()) {
      defiHbarOut += ev.amountIn;
      const cur = tokensBought.get(target) ?? { hbarIn: 0n, units: 0n };
      tokensBought.set(target, { hbarIn: cur.hbarIn + ev.amountIn, units: cur.units + ev.amountOut });
    } else if (action === events.swapTokensForHbar.toLowerCase()) {
      defiHbarIn += ev.amountOut;
    }
  }
  return { paymentOut, depositIn, sweepOut, defiHbarOut, defiHbarIn, tokensBought };
}

/**
 * Balance immediately before `beforeTimestamp`, summed from the account's own transfers.
 * Only successful transfers count. This is the mirror-node source of truth; a caller-supplied
 * "balance before" is ignored.
 */
export function balanceBeforeTimestamp(
  transfers: { consensusTimestamp: string; amount: bigint; result: string }[],
  beforeTimestamp: string,
): bigint {
  let balance = 0n;
  for (const t of transfers) {
    if (t.consensusTimestamp >= beforeTimestamp) continue;
    if (t.result !== "SUCCESS") continue;
    balance += t.amount;
  }
  return balance;
}

/** Compact HCS txs map, matching what attestationService publishes. */
export function anchoredTxIds(att: Pick<
  RecoveryAttestation,
  | "revocationTransaction"
  | "replacementTransaction"
  | "verificationTransaction"
  | "rejectedOldAuthorityTransaction"
  | "ensUpdateTransaction"
  | "attackTransaction"
>): Record<string, string> {
  return {
    rev: att.revocationTransaction.id,
    rot: att.replacementTransaction.id,
    pay: att.verificationTransaction.id,
    ...(att.rejectedOldAuthorityTransaction ? { rej: att.rejectedOldAuthorityTransaction.id } : {}),
    ...(att.ensUpdateTransaction ? { ens: att.ensUpdateTransaction.id } : {}),
    ...(att.attackTransaction ? { atk: att.attackTransaction.id } : {}),
  };
}

export interface AnchoredTxCheck {
  passed: boolean;
  detail: string;
}

/** The HCS message must name the same tx ids the attestation's TxRefs name. */
export function compareAnchoredTxs(
  decodedTxs: unknown,
  att: Pick<
    RecoveryAttestation,
    | "revocationTransaction"
    | "replacementTransaction"
    | "verificationTransaction"
    | "rejectedOldAuthorityTransaction"
    | "ensUpdateTransaction"
    | "attackTransaction"
  >,
): AnchoredTxCheck {
  if (!decodedTxs || typeof decodedTxs !== "object" || Array.isArray(decodedTxs)) {
    return { passed: false, detail: "HCS message has no txs map" };
  }
  const expected = anchoredTxIds(att);
  const got = decodedTxs as Record<string, unknown>;
  const mismatches: string[] = [];
  const unanchored: string[] = [];
  for (const [key, id] of Object.entries(expected)) {
    // Messages published before the refused-call field omit `atk`. A present key must match.
    if (key === "atk" && got[key] === undefined) {
      unanchored.push(key);
      continue;
    }
    if (got[key] !== id) mismatches.push(`${key}: anchored ${String(got[key])} != attestation ${id}`);
  }
  for (const key of Object.keys(got)) {
    if (!(key in expected)) mismatches.push(`${key}: anchored but not in the attestation`);
  }
  if (mismatches.length) return { passed: false, detail: mismatches.join("; ") };
  const matched = Object.keys(expected).filter((key) => !unanchored.includes(key));
  const note = unanchored.includes("atk") ? "; atk not anchored (message predates the field)" : "";
  return { passed: true, detail: `anchored txs match (${matched.join(", ")})${note}` };
}

/** Documents issued before the refused-call field omit that transaction. */
/**
 * Every attestation issued from 12:00Z on 2026-12-05 carries the refused call (the first is
 * att_bd1876b4703b4aa1 at 12:11Z; the last without it is att_a5af7906c2424f61 at 11:35Z).
 */
export const REFUSED_CALL_FIELD_SINCE = "2026-12-05T12:00:00.000Z";

/**
 * Whether a document predates the refused-call field. A document issued after the field
 * existed that still lacks it is not legacy: it is incomplete, and its check fails.
 * Without an issue time (the verifier's own input) a missing field is treated as legacy,
 * which never passes either.
 */
export function predatesRefusedCallField(att: { attackTransaction?: unknown; issuedAt?: string }): boolean {
  if (att.attackTransaction) return false;
  if (!att.issuedAt) return true;
  const t = Date.parse(att.issuedAt);
  return Number.isFinite(t) && t < Date.parse(REFUSED_CALL_FIELD_SINCE);
}

/** The refused-call check, under its name in each verifier. */
const REFUSED_CALL_CHECKS = new Set(["attack_refused", "attack_reverted"]);

/** Shared skip text so both verifiers describe the missing field the same way. */
export const REFUSED_CALL_SKIP_DETAIL = "document issued before the refused-call field, so that check was not run";

export interface VerifierCheck {
  name: string;
  passed: boolean;
  status: CheckStatus;
  detail: string;
}

/**
 * A run passes only when at least one check ran and every check passed. A skip is never a
 * pass. Documents that predate the refused-call field never pass: they get an outcome that
 * says how much of them was re-verified, and only the refused-call check may be skipped.
 */
export function withLegacyOutcome(checks: VerifierCheck[], predates: boolean): {
  passed: boolean;
  outcome?: string;
  checks: VerifierCheck[];
} {
  const allPassed = checks.length > 0 && checks.every((c) => c.passed && c.status !== "skip");
  if (!predates) return { passed: allPassed, checks };
  return { passed: false, outcome: legacyOutcome(checks), checks };
}

export const LEGACY_OUTCOME_PREFIX = "legacy: issued before the refused-call field";

/**
 * One outcome for a document that predates the refused-call field.
 * Skipped checks stay skipped: they are not counted as re-verified and not as failures.
 */
export function legacyOutcome(checks: { name?: string; passed?: boolean; status?: CheckStatus; detail?: string }[]): string {
  const reverified = checks.filter((c) => c.passed && c.status !== "skip").length;
  const failed = checks.filter((c) => c.status === "fail" || (c.status === undefined && c.passed === false)).length;
  const otherSkips = checks.filter(
    (c) => c.status === "skip" && !(c.name && REFUSED_CALL_CHECKS.has(c.name) && c.detail === REFUSED_CALL_SKIP_DETAIL),
  ).length;
  const extra = [failed ? `${failed} failed` : "", otherSkips ? `${otherSkips} not checked` : ""].filter(Boolean).join(", ");
  return `${LEGACY_OUTCOME_PREFIX}; ${reverified} of ${checks.length} checks re-verified${extra ? `; ${extra}` : ""}`;
}

/** A legacy document whose only gap is the refused call it never recorded. */
export function legacyConsistent(checks: { name?: string; passed?: boolean; status?: CheckStatus; detail?: string }[]): boolean {
  return (
    checks.length > 0 &&
    checks.every(
      (c) =>
        (c.passed && c.status !== "skip") ||
        (c.status === "skip" && !!c.name && REFUSED_CALL_CHECKS.has(c.name) && c.detail === REFUSED_CALL_SKIP_DETAIL),
    )
  );
}

export function txIdOf(ref: Pick<TxRef, "id" | "evmHash">): string {
  return ref.evmHash ?? ref.id;
}

/** Mirror consensus timestamps ("seconds.nanos") as nanoseconds, for exact ordering. */
export function timestampNanos(ts: string): bigint {
  const [sec, nanos = "0"] = ts.split(".");
  return BigInt(sec) * 1_000_000_000n + BigInt(nanos.padEnd(9, "0").slice(0, 9));
}

/** The next representable consensus timestamp: an inclusive end for "lt" mirror queries. */
export function nextTimestamp(ts: string): string {
  const n = timestampNanos(ts) + 1n;
  return `${n / 1_000_000_000n}.${(n % 1_000_000_000n).toString().padStart(9, "0")}`;
}

export type CheckStatus = "pass" | "fail" | "skip";

export interface NamedCheck {
  name: string;
  /** False for both a failed check and a skipped one. A skip is never a pass. */
  passed: boolean;
  status: CheckStatus;
  detail: string;
}

/** A check that did not run. It must not be reported as passed. */
export function skippedCheck(name: string, detail: string): NamedCheck {
  return { name, passed: false, status: "skip", detail };
}

export function finishedCheck(name: string, passed: boolean, detail: string): NamedCheck {
  return { name, passed, status: passed ? "pass" : "fail", detail };
}

/** One line for logs and the re-run script: PASS, FAIL, or SKIP. A skip is never a pass. */
export function checkLabel(check: { passed: boolean; status?: CheckStatus }): "PASS" | "FAIL" | "SKIP" {
  if (check.status === "skip") return "SKIP";
  return check.passed ? "PASS" : "FAIL";
}

/**
 * The refused call is only evidence if it landed while the previous key was the
 * executor: after the rotation that installed it (or after vault creation, when
 * that key was the first executor) and before the rotation that replaced it.
 */
export function refusedCallInWindow(input: {
  callTimestamp?: string;
  installedAt?: string;
  replacedAt?: string;
}): { inWindow: boolean; detail: string } {
  if (!input.callTimestamp) return { inWindow: false, detail: "call has no consensus timestamp" };
  if (!input.replacedAt) return { inWindow: false, detail: "rotation timestamp unknown, so the window cannot close" };
  const call = timestampNanos(input.callTimestamp);
  const replaced = timestampNanos(input.replacedAt);
  if (call >= replaced) {
    return { inWindow: false, detail: `call at ${input.callTimestamp} is not before the rotation at ${input.replacedAt}` };
  }
  if (input.installedAt) {
    const installed = timestampNanos(input.installedAt);
    if (call <= installed) {
      return {
        inWindow: false,
        detail: `call at ${input.callTimestamp} is not after the rotation that installed the previous key at ${input.installedAt}`,
      };
    }
  }
  return {
    inWindow: true,
    detail: input.installedAt
      ? `call is after ${input.installedAt} and before ${input.replacedAt}`
      : `call is before ${input.replacedAt} (previous key was the first executor)`,
  };
}

/** A rotation counts only when the event's `by` and the tx sender are the named guardian. */
export function rotationByGuardian(input: {
  eventBy?: string;
  txFrom?: string;
  guardian?: string;
}): { passed: boolean; detail: string } {
  if (!input.guardian) {
    return { passed: false, detail: "no guardian address supplied, so the rotation signer cannot be checked" };
  }
  const by = input.eventBy ?? "";
  const from = input.txFrom ?? "";
  const passed = !!by && addressesEqual(by, input.guardian) && addressesEqual(from, input.guardian);
  return {
    passed,
    detail: passed
      ? `rotation signed by guardian ${input.guardian} (event by=${by})`
      : `rotation by=${by || "(none)"}, tx from=${from || "(none)"}; expected guardian ${input.guardian}`,
  };
}

/** Hedera evidence transactions that must have been sent to the attestation's vault. */
export function hederaEvidenceRefs(att: Pick<
  RecoveryAttestation,
  | "vault"
  | "revocationTransaction"
  | "replacementTransaction"
  | "verificationTransaction"
  | "rejectedOldAuthorityTransaction"
  | "attackTransaction"
>): { name: string; ref: TxRef }[] {
  const refs: { name: string; ref: TxRef }[] = [
    { name: "revocation_tx", ref: att.revocationTransaction },
    { name: "replacement_tx", ref: att.replacementTransaction },
    { name: "verification_tx", ref: att.verificationTransaction },
  ];
  if (att.rejectedOldAuthorityTransaction) refs.push({ name: "rejected_old_authority_tx", ref: att.rejectedOldAuthorityTransaction });
  if (att.attackTransaction) refs.push({ name: "attack_tx", ref: att.attackTransaction });
  return refs.filter((r) => r.ref.network === "hedera-testnet");
}

/**
 * postRecoveryConfigurationHash is sha256 of canonical JSON of
 * `{ vault, policy }`, the same preimage as configurationHash, read after recovery.
 *
 * `canonicalJson` (packages/shared) sorts object keys, drops undefined, and writes
 * bigints as decimal strings. `sha256Hex` prefixes `0x`.
 *
 * `vault` is VaultState: address, network ("hedera-testnet"), balance (tinybar decimal
 * string), executor, guardian, recoveryAuthority, credentialVersion (number), frozen,
 * perTxLimit, dailyLimit, spentToday (tinybar decimal strings), allowlistedRecipients
 * (address array, contract order), readAt (ISO-8601).
 * `policy` is the agent's subscribed policy: allowedActions (string array) and
 * maxRotationsPerDay (number).
 */
export const POST_RECOVERY_CONFIGURATION_HASH =
  "sha256(canonicalJson({ vault: VaultState, policy: { allowedActions, maxRotationsPerDay } }))";
