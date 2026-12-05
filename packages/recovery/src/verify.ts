/**
 * Independent recovery verifier. Re-reads every fact itself: vault state via its own viem
 * client on the Hedera JSON-RPC, transactions and logs via the mirror node, ENS records via
 * its own Sepolia viem client. It trusts nothing the security agent claims.
 */
import { createPublicClient, http, parseEventLogs, stringToHex, type Hex } from "viem";
import { hederaTestnet, sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import {
  ENS_KEYS,
  env,
  type RecoveryVerificationInput,
  type RecoveryVerifier,
} from "@continuum/shared";
import {
  addressesEqual,
  balanceBeforeTimestamp,
  finishedCheck,
  nextTimestamp,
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
import type { EvmAddress } from "@continuum/shared";
import { VAULT_ABI } from "./vault-abi.ts";
import {
  getAccountId,
  getAccountTokens,
  getAccountTransfers,
  getContractLogs,
  getContractResult,
  getTokenInfo,
  type MirrorContractResult,
  type MirrorLog,
} from "./mirror.ts";

type Check = NamedCheck;

function hederaClient() {
  return createPublicClient({ chain: hederaTestnet, transport: http(env.hederaRpcUrl()) });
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

export const recoveryVerifier: RecoveryVerifier = {
  async verify(input: RecoveryVerificationInput & { guardian?: EvmAddress }) {
    const checks: Check[] = [];
    const push = (name: string, passed: boolean, detail: string) => checks.push(finishedCheck(name, passed, detail));
    const skip = (name: string, detail: string) => checks.push(skippedCheck(name, detail));
    const client = hederaClient();
    const vault = input.vault as Hex;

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
    let rotationTimestamp: string | undefined;
    try {
      const rotRes = await getContractResult(txIdOf(input.rotationTx));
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
      // The named guardian must be the signer of record. The caller supplies it (the
      // re-run script reads it from ENS when it is not passed). A missing address is a
      // skip, not a pass.
      const guardian = input.guardian ?? env.opt("CONTINUUM_GUARDIAN_ADDRESS");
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
    if (input.attackTx) {
      try {
        const history = vaultLogs(await getContractLogs(vault, {}), vault);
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

        const atkRes = await getContractResult(txIdOf(input.attackTx));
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
    } else {
      skip("attack_refused", "no refused-call transaction supplied, so it was not checked");
    }

    // ---- rejected old-authority tx: sent to the vault, from the previous executor, and the
    // revert decodes to NotExecutor, after the rotation. Any other failure (out of gas,
    // a call to some other contract) is not proof the vault rejected the old key.
    // The mirror node's `from` is the account-num (long-zero) address, so read the sender
    // from the JSON-RPC transaction itself.
    try {
      const rejHash = txIdOf(input.rejectedOldAuthorityTx) as Hex;
      const rejRes = await getContractResult(rejHash);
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
      const payRes = await getContractResult(payHash);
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
      const all = await getContractLogs(vault, { timestampGte: rotationTimestamp });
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
      const accountId = await getAccountId(vault);
      const windowEnd = nextTimestamp(permittedTimestamp!);
      const transfers = await getAccountTransfers(accountId, { timestampLt: windowEnd });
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
        const balances = await getAccountTokens(vault);
        const details: string[] = [];
        let allRetained = true;
        for (const [token, t] of tokensBought) {
          const tokenId = tokenIdFromAddress(token);
          const info = await getTokenInfo(tokenId);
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
        const sepoliaClient = createPublicClient({ chain: sepolia, transport: http(env.sepoliaRpcUrl()) });
        const name = normalize(input.ensName);
        const [execRecord, versionRecord] = await Promise.all([
          sepoliaClient.getEnsText({ name, key: ENS_KEYS.executionAccount }),
          sepoliaClient.getEnsText({ name, key: ENS_KEYS.credentialVersion }),
        ]);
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

    return {
      passed: checks.every((c) => c.passed),
      checks,
      treasuryBalanceAfter,
      identityContinuityVerified: ensSkipped ? false : identityContinuityVerified,
    };
  },
};
