/**
 * Independent recovery verifier. Re-reads every fact itself: vault state via its own viem
 * client on the Hedera JSON-RPC, transactions and logs via the mirror node, ENS records via
 * its own Sepolia viem client. It trusts nothing the security agent claims.
 */
import { createPublicClient, http, isAddress, parseEventLogs, stringToHex, type Hex } from "viem";
import { hederaTestnet, sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import {
  type RecoveryVerificationInput,
  type RecoveryVerifier,
} from "@continuum/shared/interfaces";
import { ENS_KEYS } from "@continuum/shared/ens-records";
import {
  addressesEqual,
  balanceBeforeTimestamp,
  finishedCheck,
  nextTimestamp,
  predatesRefusedCallField,
  REFUSED_CALL_SKIP_DETAIL,
  withLegacyOutcome,
  refusedCallInWindow,
  rotationByGuardian,
  skippedCheck,
  timestampNanos,
  decodeVaultRevert,
  toViemLogs,
  txIdOf,
  vaultLogs,
  type NamedCheck,
} from "./boundaries.ts";
import { VAULT_ABI } from "./vault-abi.ts";

export { VAULT_ABI };
import {
  getAccountId,
  getAccountTokens,
  getAccountTransfers,
  getContractLogs,
  getContractResult,
  getTokenInfo,
  vaultFromRotationTx,
  type MirrorClient,
  type MirrorContractResult,
  type MirrorLog,
} from "./mirror.ts";

type Check = NamedCheck;

/**
 * Where the verifier reads chain state. Omit any field and the server default is used
 * (env, else the public testnet endpoint), which is the previous behaviour.
 * A browser passes the public URLs explicitly so this module never reads process.env.
 */
export interface VerifierEndpoints {
  hederaRpcUrl?: string;
  sepoliaRpcUrl?: string;
  mirror?: MirrorClient;
  /**
   * Continuum's guardian address, the signer the rotation must come from.
   * Omit it and the server reads CONTINUUM_GUARDIAN_ADDRESS, as before.
   * Pass "" when the caller has no pinned guardian: the check is then skipped.
   */
  guardianAddress?: string;
}

/** Public JSON-RPC defaults. Same hosts env.hederaRpcUrl() / env.sepoliaRpcUrl() fall back to. */
const DEFAULT_HEDERA_RPC = "https://testnet.hashio.io/api";
const DEFAULT_SEPOLIA_RPC = "https://ethereum-sepolia-rpc.publicnode.com";
/** Re-reads of a lagging ENS record: up to 6 x 5 s, about two Sepolia blocks. */
const ENS_LAG_RETRIES = 6;
const ENS_LAG_DELAY_MS = 5_000;

/**
 * Re-read ENS records while the credential-version record is older than this rotation's
 * version: a load-balanced RPC can answer from a node a block behind the update. A record
 * that is current, newer, missing or not a number returns at once, so re-verifying an older
 * attestation (whose name has since moved on) never waits.
 */
export async function readEnsUntilCaughtUp<T extends readonly [unknown, string | null]>(
  read: () => Promise<T>,
  rotationVersion: bigint | undefined,
  opts: { retries?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ records: T; reads: number }> {
  const retries = opts.retries ?? ENS_LAG_RETRIES;
  const delayMs = opts.delayMs ?? ENS_LAG_DELAY_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const behind = (v: string | null) =>
    typeof rotationVersion === "bigint" && !!v && /^\d+$/.test(v) && BigInt(v) < rotationVersion;
  let records = await read();
  let reads = 1;
  for (let attempt = 0; attempt < retries && behind(records[1]); attempt++) {
    await sleep(delayMs);
    records = await read();
    reads++;
  }
  return { records, reads };
}

/**
 * Server RPC and guardian overrides, set by the package root from env.
 * This file does not import the shared package root, so a browser bundle can
 * load the verifier without node:fs or node:sqlite.
 */
let serverHederaRpc: string | undefined;
let serverSepoliaRpc: string | undefined;
let serverGuardian: string | undefined;

export function configureVerifierDefaults(opts: {
  hederaRpcUrl?: string;
  sepoliaRpcUrl?: string;
  guardianAddress?: string;
}): void {
  if (opts.hederaRpcUrl) serverHederaRpc = opts.hederaRpcUrl;
  if (opts.sepoliaRpcUrl) serverSepoliaRpc = opts.sepoliaRpcUrl;
  if (opts.guardianAddress !== undefined) serverGuardian = opts.guardianAddress;
}

function hederaClient(endpoints?: VerifierEndpoints) {
  return createPublicClient({
    chain: hederaTestnet,
    transport: http(endpoints?.hederaRpcUrl ?? serverHederaRpc ?? DEFAULT_HEDERA_RPC),
  });
}

function sepoliaClient(endpoints?: VerifierEndpoints) {
  return createPublicClient({
    chain: sepolia,
    transport: http(endpoints?.sepoliaRpcUrl ?? serverSepoliaRpc ?? DEFAULT_SEPOLIA_RPC),
  });
}

/** Pinned guardian from the caller, else the server default. Empty means none. */
export function pinnedGuardian(endpoints?: VerifierEndpoints): string | undefined {
  if (endpoints?.guardianAddress !== undefined) {
    const v = endpoints.guardianAddress.trim();
    return v === "" ? undefined : v;
  }
  const v = serverGuardian?.trim();
  return v ? v : undefined;
}

/** Logs of one tx, kept only when the contract that emitted them is the vault. */
function vaultEventLogs(res: MirrorContractResult, vault: string) {
  return toViemLogs(vaultLogs(res.logs as MirrorLog[] | undefined, vault));
}

/** Action identifiers from ContinuumVaultDefi.sol (bytes32 of the short string). */
const ACTION_SWAP_HBAR_FOR_TOKENS = stringToHex("SWAP_HBAR_FOR_TOKENS", { size: 32 });
const ACTION_SWAP_TOKENS_FOR_HBAR = stringToHex("SWAP_TOKENS_FOR_HBAR", { size: 32 });

/** Long-zero EVM address of an HTS token <-> token id (e.g. 0.0.429274). */
function tokenIdFromAddress(addr: string): string {
  const hex = addr.toLowerCase().replace(/^0x/, "");
  if (/^0{32}[0-9a-f]{8}$/.test(hex)) return `0.0.${BigInt(`0x${hex}`)}`;
  return addr;
}

const eqAddr = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Whether a statement names the rotation the chain recorded. Reads vault.executor() and
 * credentialVersion(), and falls back to the ExecutorRotated event when a later rotation
 * has already moved the vault on. Never compares the statement to the arguments it was built from.
 */
export function pqMatchesChain(args: {
  statement: { vault: string; executionAccount: string; credentialVersion: number };
  vault: string;
  executor: string;
  credentialVersion: bigint;
  rotation?: { replacement: string; credentialVersion: bigint; vault: string };
}): boolean {
  const { statement, rotation } = args;
  if (!eqAddr(statement.vault, args.vault)) return false;
  const onCurrent =
    eqAddr(statement.executionAccount, args.executor) && statement.credentialVersion === Number(args.credentialVersion);
  if (onCurrent) return true;
  if (!rotation || !eqAddr(rotation.vault, args.vault)) return false;
  return eqAddr(statement.executionAccount, rotation.replacement) && statement.credentialVersion === Number(rotation.credentialVersion);
}

/** Event replacement is used only after the rotation check passed. A caller-supplied address is not. */
export function pqRotationFromEvent(
  rotationOk: boolean,
  eventReplacement: string | undefined,
  eventVersion: bigint | undefined,
  vault: string,
): { replacement: string; credentialVersion: bigint; vault: string } | undefined {
  if (!rotationOk || eventReplacement === undefined || eventVersion === undefined) return undefined;
  return { replacement: eventReplacement, credentialVersion: eventVersion, vault };
}

type VerifyResult = {
  passed: boolean;
  /** Set when the document predates the refused-call field. Not a pass and not a failure. */
  outcome?: string;
  checks: { name: string; passed: boolean; status?: "pass" | "fail" | "skip"; detail: string }[];
  treasuryBalanceAfter: bigint;
  identityContinuityVerified: boolean;
  pqMatchesRotation?: boolean;
};

export async function verifyRecovery(
  input: RecoveryVerificationInput & { guardian?: string },
  endpoints?: VerifierEndpoints,
): Promise<VerifyResult> {
  return verifyWithEndpoints(input, endpoints);
}

/** Same function, exported for callers that pass endpoints explicitly. */
export async function verifyWithEndpoints(
  input: RecoveryVerificationInput & { guardian?: string },
  endpoints?: VerifierEndpoints,
): Promise<VerifyResult> {
  return runVerification(input, endpoints);
}

/** Server entry. With no endpoints, reads the same env defaults as before. */
export const recoveryVerifier: RecoveryVerifier = {
  async verify(input: RecoveryVerificationInput & { guardian?: string }) {
    return runVerification(input);
  },
};

async function runVerification(
  input: RecoveryVerificationInput & { guardian?: string },
  endpoints?: VerifierEndpoints,
) {
    const checks: Check[] = [];
    const push = (name: string, passed: boolean, detail: string) => checks.push(finishedCheck(name, passed, detail));
    const skip = (name: string, detail: string) => checks.push(skippedCheck(name, detail));
    const client = hederaClient(endpoints);
    const mirror = endpoints?.mirror;
    const legacy = predatesRefusedCallField({ attackTransaction: input.attackTx });
    let vault = input.vault as Hex;
    if (!input.vault) {
      try {
        const derived = await vaultFromRotationTx(txIdOf(input.rotationTx), { mirror });
        if (!derived || !isAddress(derived)) throw new Error("rotation transaction names no contract");
        vault = derived;
      } catch (err) {
        skip("rotation_by_guardian", "rotation transaction could not be read, so the signer was not checked");
        skip("attack_refused", legacy
          ? REFUSED_CALL_SKIP_DETAIL
          : "vault unknown, so the refused call was not checked");
        const settled = withLegacyOutcome(checks, legacy);
        return {
          ...settled,
          treasuryBalanceAfter: 0n,
          identityContinuityVerified: false,
        };
      }
    }

    // ---- vault state: previous revoked, credential version advanced. The executor check
    // waits for the rotation event: a later exercise may have rotated again, and that
    // must not fail this one if the vault still records the rotation we were given.
    const [executor, prevRevoked, credentialVersion] = await Promise.all([
      client.readContract({ address: vault, abi: VAULT_ABI, functionName: "executor" }),
      client.readContract({ address: vault, abi: VAULT_ABI, functionName: "isRevoked", args: [input.previousExecutor as Hex] }),
      client.readContract({ address: vault, abi: VAULT_ABI, functionName: "credentialVersion" }),
    ]);
    push(
      "previous_executor_revoked",
      prevRevoked === true,
      `vault.isRevoked(${input.previousExecutor}) = ${prevRevoked}`,
    );

    // ---- rotation tx: sent to the vault, success, and the vault itself emitted ExecutorRotated
    let rotationVersion: bigint | undefined;
    let rotationReplacement: string | undefined;
    let rotationTimestamp: string | undefined;
    try {
      const rotRes = await getContractResult(txIdOf(input.rotationTx), { mirror });
      rotationTimestamp = rotRes.timestamp;
      const rotHash = (rotRes.hash ?? txIdOf(input.rotationTx)) as Hex;
      const rotTx = await client.getTransaction({ hash: rotHash });
      const sentToVault = addressesEqual(rotRes.to ?? "", vault) && addressesEqual(rotTx.to ?? "", vault);
      const events = parseEventLogs({
        abi: VAULT_ABI,
        logs: vaultEventLogs(rotRes, vault),
        eventName: "ExecutorRotated",
      });
      const ev = events[0];
      const ok =
        sentToVault &&
        rotRes.result === "SUCCESS" &&
        !!ev &&
        addressesEqual(ev.args.previous as string, input.previousExecutor) &&
        addressesEqual(ev.args.replacement as string, input.replacementExecutor);
      rotationVersion = ev?.args.credentialVersion as bigint | undefined;
      if (ok && ev) rotationReplacement = ev.args.replacement as string;
      // An explicit guardian wins, else the endpoints pin, else the server default.
      // A missing address is a skip, not a pass.
      const guardian = input.guardian || pinnedGuardian(endpoints);
      if (!guardian) {
        skip("rotation_by_guardian", "no guardian address supplied, so the rotation signer was not checked");
      } else {
        const g = rotationByGuardian({
          eventBy: ev?.args.by as string | undefined,
          txFrom: rotTx.from,
          guardian,
        });
        push("rotation_by_guardian", g.passed, g.detail);
      }
      push(
        "rotation_event",
        ok,
        ok
          ? `ExecutorRotated(${input.previousExecutor} -> ${input.replacementExecutor}) confirmed in ${rotRes.hash} to ${rotRes.to}`
          : `rotation tx result=${rotRes.result}, to=${rotRes.to} (tx.to=${rotTx.to}), vault events found=${events.length}`,
      );
      // Current executor must be the replacement, unless a later rotation (higher
      // credential version, still recorded on this vault) has superseded it.
      const stillCurrent = addressesEqual(executor as string, input.replacementExecutor);
      const superseded =
        !stillCurrent &&
        typeof rotationVersion === "bigint" &&
        credentialVersion > rotationVersion &&
        prevRevoked === true;
      push(
        "executor_is_replacement",
        stillCurrent || superseded,
        stillCurrent
          ? `vault.executor() = ${executor}`
          : superseded
            ? `vault.executor() = ${executor}; this rotation set version ${rotationVersion}, vault is now at ${credentialVersion}`
            : `vault.executor() = ${executor} (expected ${input.replacementExecutor})`,
      );
    } catch (err) {
      push("rotation_event", false, `could not confirm rotation tx: ${(err as Error).message}`);
      push("executor_is_replacement", false, `could not confirm the replacement from the rotation tx: ${(err as Error).message}`);
      skip("rotation_by_guardian", `rotation transaction could not be read, so the signer was not checked: ${(err as Error).message}`);
    }

    // credential version advanced (and matches the rotation event when available)
    const versionAdvanced = typeof rotationVersion === "bigint" ? credentialVersion >= rotationVersion : credentialVersion > 0n;
    push(
      "credential_version_advanced",
      versionAdvanced,
      `vault.credentialVersion() = ${credentialVersion}` +
        (rotationVersion !== undefined ? ` (rotation event reports ${rotationVersion})` : ""),
    );

    // ---- refused call: the previous key's attempt to pay a non-allowlisted address,
    // refused by the vault with RecipientNotAllowed. It only counts while that key was
    // the executor: after the rotation that installed it, and before this rotation.
    // Required whenever the caller supplies the transaction.
    let previousInstalledAt: string | undefined;
    if (legacy) {
      skip("attack_refused", REFUSED_CALL_SKIP_DETAIL);
    } else if (input.attackTx) {
      try {
        const history = vaultLogs(await getContractLogs(vault, { mirror }), vault);
        const timeOf = (eventName: "ExecutorRotated" | "ExecutorAuthorized", match: (args: Record<string, unknown>) => boolean) => {
          let found: string | undefined;
          for (const log of history) {
            if (rotationTimestamp && timestampNanos(log.timestamp) >= timestampNanos(rotationTimestamp)) continue;
            const parsed = parseEventLogs({ abi: VAULT_ABI, logs: toViemLogs([log]), eventName });
            if (parsed[0] && match(parsed[0].args as unknown as Record<string, unknown>)) found = log.timestamp;
          }
          return found;
        };
        // Latest rotation that installed the previous key, else the constructor authorization.
        previousInstalledAt = timeOf("ExecutorRotated", (args) => addressesEqual(args.replacement as string, input.previousExecutor));
        if (!previousInstalledAt) {
          previousInstalledAt = timeOf("ExecutorAuthorized", (args) => addressesEqual(args.executor as string, input.previousExecutor));
        }

        const atkRes = await getContractResult(txIdOf(input.attackTx), { mirror });
        const atkTx = await client.getTransaction({ hash: (atkRes.hash ?? txIdOf(input.attackTx)) as Hex });
        const toVault = addressesEqual(atkRes.to ?? "", vault) && addressesEqual(atkTx.to ?? "", vault);
        const decoded = decodeVaultRevert(atkRes.error_message);
        const window = refusedCallInWindow({
          callTimestamp: atkRes.timestamp,
          installedAt: previousInstalledAt,
          replacedAt: rotationTimestamp,
        });
        const ok =
          atkRes.result !== "SUCCESS" &&
          toVault &&
          window.inWindow &&
          addressesEqual(atkTx.from, input.previousExecutor) &&
          decoded?.errorName === "RecipientNotAllowed";
        push(
          "attack_refused",
          ok,
          ok
            ? `tx ${atkRes.hash}: vault refused ${atkTx.from} (RecipientNotAllowed) while that key was executor (${window.detail})`
            : `result=${atkRes.result}, to=${atkRes.to}, from=${atkTx.from}, revert=${decoded?.errorName ?? atkRes.error_message ?? "none"}, ${window.detail}`,
        );
      } catch (err) {
        push("attack_refused", false, `could not confirm the refused call: ${(err as Error).message}`);
      }
    }

    // ---- rejected old-authority tx: sent to the vault, from the previous executor, and the
    // revert decodes to NotExecutor, after the rotation. Any other failure (out of gas,
    // a call to some other contract) is not proof the vault rejected the old key.
    // The mirror node's `from` is the account-num (long-zero) address, so read the sender
    // from the JSON-RPC transaction itself.
    try {
      const rejHash = txIdOf(input.rejectedOldAuthorityTx) as Hex;
      const rejRes = await getContractResult(rejHash, { mirror });
      const rejTx = await client.getTransaction({ hash: (rejRes.hash ?? rejHash) as Hex });
      const sentToVault = addressesEqual(rejRes.to ?? "", vault) && addressesEqual(rejTx.to ?? "", vault);
      const decoded = decodeVaultRevert(rejRes.error_message);
      // The refusal only proves something if it happened after the rotation.
      const afterRotation =
        !!rotationTimestamp && !!rejRes.timestamp && timestampNanos(rejRes.timestamp) > timestampNanos(rotationTimestamp);
      const ok =
        rejRes.result !== "SUCCESS" &&
        sentToVault &&
        afterRotation &&
        addressesEqual(rejTx.from, input.previousExecutor) &&
        decoded?.accepted === true;
      const reason = !sentToVault
        ? `not sent to the vault (to=${rejRes.to}, tx.to=${rejTx.to})`
        : !afterRotation
          ? `revert at ${rejRes.timestamp} is not after the rotation at ${rotationTimestamp}`
          : decoded
            ? `revert ${decoded.errorName}${decoded.accepted ? "" : " is not NotExecutor"}`
            : `revert data ${rejRes.error_message ?? "(none)"} did not decode to a vault rejection`;
      push(
        "old_authority_rejected",
        ok,
        ok
          ? `tx ${rejRes.hash}: vault rejected ${rejTx.from} with ${decoded?.errorName}`
          : `tx ${rejRes.hash}: result=${rejRes.result}, from=${rejTx.from}, ${reason}`,
      );
    } catch (err) {
      push("old_authority_rejected", false, `could not confirm rejected tx: ${(err as Error).message}`);
    }

    // ---- permitted tx: sent to the vault, success, from == replacement, vault Payment event
    // to an allowlisted recipient. Its consensus time closes the reconciliation window.
    let permittedTimestamp: string | undefined;
    let permittedHash: string | undefined;
    let permittedAmount: bigint | undefined;
    try {
      const payHash = txIdOf(input.permittedActionTx) as Hex;
      const payRes = await getContractResult(payHash, { mirror });
      const payTx = await client.getTransaction({ hash: (payRes.hash ?? payHash) as Hex });
      const sentToVault = addressesEqual(payRes.to ?? "", vault) && addressesEqual(payTx.to ?? "", vault);
      const events = parseEventLogs({
        abi: VAULT_ABI,
        logs: vaultEventLogs(payRes, vault),
        eventName: "Payment",
      });
      const ev = events[0];
      let recipientAllowed = false;
      if (ev) {
        recipientAllowed = await client.readContract({
          address: vault,
          abi: VAULT_ABI,
          functionName: "isAllowedRecipient",
          args: [ev.args.recipient as Hex],
        });
      }
      const ok =
        sentToVault &&
        payRes.result === "SUCCESS" &&
        addressesEqual(payTx.from, input.replacementExecutor) &&
        !!ev &&
        addressesEqual(ev.args.executor as string, input.replacementExecutor) &&
        // A zero payment still emits Payment; only a real transfer shows the new key spends.
        (ev.args.amount as bigint) > 0n &&
        recipientAllowed;
      if (ok && ev) {
        permittedTimestamp = payRes.timestamp;
        permittedHash = (payRes.hash ?? payHash).toLowerCase();
        permittedAmount = ev.args.amount as bigint;
      }
      push(
        "permitted_payment",
        ok,
        ok && ev
          ? `Payment by ${payTx.from} to ${ev.args.recipient} amount=${ev.args.amount} on vault ${payRes.to} (allowlisted=${recipientAllowed})`
          : `permitted tx result=${payRes.result}, to=${payRes.to} (tx.to=${payTx.to}), vault Payment events=${events.length}, from=${payTx.from}, amount=${ev?.args.amount ?? "none"}`,
      );
    } catch (err) {
      push("permitted_payment", false, `could not confirm permitted tx: ${(err as Error).message}`);
    }

    // ---- Reconciliation window: from the rotation to the permitted payment, both read from
    // the chain, never from the caller. Inside it the vault may show exactly one Payment (the
    // permitted one) plus any deposits; no sweep and no swap. The balance at the end of the
    // window comes from the mirror node's transfer history, so re-verifying later gives the
    // same answer. Caller-supplied treasuryBalanceBefore and permittedOutflows are ignored.
    let paymentOut = 0n;
    let depositIn = 0n;
    let sweepOut = 0n;
    let defiHbarOut = 0n;
    let defiHbarIn = 0n;
    let windowViolation: string | undefined;
    let flowsError: string | undefined;
    const tokensBought = new Map<string, { hbarIn: bigint; units: bigint }>();
    try {
      if (!rotationTimestamp) throw new Error("rotation timestamp unknown, so the window cannot start");
      if (!permittedTimestamp || !permittedHash) throw new Error("permitted payment not confirmed, so the window cannot close");
      const end = timestampNanos(permittedTimestamp);
      const all = await getContractLogs(vault, { timestampGte: rotationTimestamp, mirror });
      const inWindow = vaultLogs(all, vault).filter((l) => timestampNanos(l.timestamp) <= end);
      const byKind = (name: "Payment" | "Deposit" | "Swept" | "DefiAction") =>
        inWindow.flatMap((l) => {
          const parsed = parseEventLogs({ abi: VAULT_ABI, logs: toViemLogs([l]), eventName: name });
          return parsed.map((ev) => ({ args: ev.args as unknown as Record<string, unknown>, hash: (l.transaction_hash ?? "").toLowerCase() }));
        });
      const payments = byKind("Payment");
      const deposits = byKind("Deposit");
      const sweeps = byKind("Swept");
      const defi = byKind("DefiAction");
      for (const p of payments) paymentOut += p.args.amount as bigint;
      for (const d of deposits) depositIn += d.args.amount as bigint;
      for (const w of sweeps) sweepOut += w.args.amount as bigint;
      for (const d of defi) {
        const amountIn = d.args.amountIn as bigint;
        const amountOut = d.args.amountOut as bigint;
        const action = (d.args.action as Hex).toLowerCase();
        if (action === ACTION_SWAP_HBAR_FOR_TOKENS.toLowerCase()) {
          defiHbarOut += amountIn;
          const t = (d.args.target as string).toLowerCase();
          const cur = tokensBought.get(t) ?? { hbarIn: 0n, units: 0n };
          tokensBought.set(t, { hbarIn: cur.hbarIn + amountIn, units: cur.units + amountOut });
        } else if (action === ACTION_SWAP_TOKENS_FOR_HBAR.toLowerCase()) {
          defiHbarIn += amountOut;
        }
      }
      const onlyPermitted =
        payments.length === 1 && payments[0].hash === permittedHash && (payments[0].args.amount as bigint) === permittedAmount;
      if (!onlyPermitted) windowViolation = `${payments.length} Payment event(s) in the window; expected only the permitted payment`;
      else if (sweeps.length > 0) windowViolation = `${sweeps.length} sweep(s) in the window`;
      else if (defi.length > 0) windowViolation = `${defi.length} swap(s) in the window`;
    } catch (err) {
      flowsError = (err as Error).message;
    }

    let treasuryBalanceAfter = 0n;
    try {
      if (flowsError) throw new Error(`could not read the vault's window: ${flowsError}`);
      const accountId = await getAccountId(vault, { mirror });
      const windowEnd = nextTimestamp(permittedTimestamp!);
      const transfers = await getAccountTransfers(accountId, { timestampLt: windowEnd, mirror });
      const balanceBefore = balanceBeforeTimestamp(transfers, rotationTimestamp!);
      treasuryBalanceAfter = balanceBeforeTimestamp(transfers, windowEnd);
      const expected = balanceBefore - paymentOut + depositIn - sweepOut - defiHbarOut + defiHbarIn;
      const diff = treasuryBalanceAfter - expected;
      const callerNote =
        input.treasuryBalanceBefore !== balanceBefore || input.permittedOutflows !== paymentOut
          ? ` (caller supplied before ${input.treasuryBalanceBefore} / outflows ${input.permittedOutflows}; ignored)`
          : "";
      const passed = diff === 0n && !windowViolation;
      push(
        "treasury_reconciliation",
        passed,
        passed
          ? `from the rotation to the permitted payment the vault moved only that payment: ` +
            `${balanceBefore} - ${paymentOut}` + (depositIn > 0n ? ` + deposits ${depositIn}` : "") +
            ` = ${treasuryBalanceAfter} tinybars at ${permittedTimestamp} (mirror node history)` + callerNote
          : windowViolation
            ? `window ${rotationTimestamp} to ${permittedTimestamp}: ${windowViolation}`
            : `expected ${expected} tinybars at ${permittedTimestamp}, mirror history shows ${treasuryBalanceAfter} (diff ${diff})`,
      );
    } catch (err) {
      push("treasury_reconciliation", false, `could not reconcile treasury: ${(err as Error).message}`);
    }

    // ---- token side of swaps: swap output must be held by the vault, not sent elsewhere
    try {
      if (flowsError) throw new Error(`could not read DefiAction events: ${flowsError}`);
      if (tokensBought.size === 0) {
        push("treasury_assets_retained", true, "no token purchases in the reconciliation window");
      } else {
        const balances = await getAccountTokens(vault, { mirror });
        const details: string[] = [];
        let allRetained = true;
        for (const [token, t] of tokensBought) {
          const tokenId = tokenIdFromAddress(token);
          const info = await getTokenInfo(tokenId, { mirror });
          const label = info?.symbol ?? "token";
          const id = info?.tokenId ?? tokenId;
          const bal = balances.find((b) => b.tokenId === id)?.balance ?? 0n;
          const retained = bal >= t.units;
          allRetained = allRetained && retained;
          details.push(
            retained
              ? `vault holds ${bal} ${label} units (${id}); swap output ${t.units} landed in the vault`
              : `vault holds only ${bal} of ${t.units} expected ${label} units (${id})`,
          );
        }
        push("treasury_assets_retained", allRetained, details.join("; "));
      }
    } catch (err) {
      push("treasury_assets_retained", false, `could not confirm token balances: ${(err as Error).message}`);
    }

    // ---- identity continuity: ENS read directly on Sepolia, independent of @continuum/identity
    let identityContinuityVerified = false;
    let ensSkipped = false;
    try {
      if (!input.ensName) {
        ensSkipped = true;
        skip("identity_continuity", "no ENS name supplied, so identity continuity was not checked");
      } else {
        const ensClient = sepoliaClient(endpoints);
        const name = normalize(input.ensName);
        const readRecords = () =>
          Promise.all([
            ensClient.getEnsText({ name, key: ENS_KEYS.executionAccount }),
            ensClient.getEnsText({ name, key: ENS_KEYS.credentialVersion }),
          ]);
        // Re-read only while the record is older than this rotation; any other mismatch fails at once.
        const {
          records: [execRecord, versionRecord],
        } = await readEnsUntilCaughtUp(readRecords, rotationVersion);
        // The name must still point at the replacement from this rotation, or at a
        // later executor whose credential version is strictly newer. A stale or
        // unrelated record fails.
        const pointsAtReplacement = !!execRecord && addressesEqual(execRecord, input.replacementExecutor);
        const versionNum = versionRecord && /^-?\d+$/.test(versionRecord) ? BigInt(versionRecord) : undefined;
        const laterRotation =
          typeof rotationVersion === "bigint" &&
          versionNum !== undefined &&
          versionNum > rotationVersion &&
          versionNum === credentialVersion &&
          !!execRecord &&
          addressesEqual(execRecord, executor as string);
        const execOk = pointsAtReplacement || laterRotation;
        const versionOk = pointsAtReplacement
          ? versionNum !== undefined && (typeof rotationVersion === "bigint" ? versionNum >= rotationVersion : versionNum === credentialVersion)
          : laterRotation;
        identityContinuityVerified = execOk && versionOk;
        push(
          "identity_continuity",
          identityContinuityVerified,
          `ENS ${name}: ${ENS_KEYS.executionAccount}=${execRecord ?? "(unset)"}, ${ENS_KEYS.credentialVersion}=${versionRecord ?? "(unset)"}` +
            (laterRotation ? ` (name matches vault version ${versionNum}; this rotation was version ${rotationVersion})` : ""),
        );
      }
    } catch (err) {
      push("identity_continuity", false, `ENS continuity check failed: ${(err as Error).message}`);
    }

    let pqMatchesRotation: boolean | undefined;
    if (input.pqStatement) {
      pqMatchesRotation = pqMatchesChain({
        statement: input.pqStatement,
        vault,
        executor: executor as string,
        credentialVersion,
        rotation: pqRotationFromEvent(rotationReplacement !== undefined, rotationReplacement, rotationVersion, vault),
      });
    }

    const settled = withLegacyOutcome(checks, legacy);
    return {
      ...settled,
      treasuryBalanceAfter,
      identityContinuityVerified: ensSkipped ? false : identityContinuityVerified,
      pqMatchesRotation,
    };
}
