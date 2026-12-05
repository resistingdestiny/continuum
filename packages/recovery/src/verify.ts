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
  formatHbar,
  type RecoveryVerificationInput,
  type RecoveryVerifier,
} from "@continuum/shared";
import {
  addressesEqual,
  balanceBeforeTimestamp,
  decodeVaultRevert,
  sumVaultFlows,
  toViemLogs,
  txIdOf,
  vaultLogs,
} from "./boundaries.ts";
import { VAULT_ABI } from "./vault-abi.ts";
import {
  getAccountId,
  getAccountTokens,
  getAccountTransfers,
  getContractLogs,
  getContractResult,
  getBalanceTinybars,
  getTokenInfo,
  type MirrorContractResult,
  type MirrorLog,
} from "./mirror.ts";

type Check = { name: string; passed: boolean; detail: string };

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
  async verify(input: RecoveryVerificationInput) {
    const checks: Check[] = [];
    const push = (name: string, passed: boolean, detail: string) => checks.push({ name, passed, detail });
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

    // ---- rejected old-authority tx: sent to the vault, from the previous executor, and the
    // revert decodes to NotExecutor or RecipientNotAllowed. Any other failure (out of gas,
    // a call to some other contract) is not proof the vault rejected the old key.
    // The mirror node's `from` is the account-num (long-zero) address, so read the sender
    // from the JSON-RPC transaction itself.
    try {
      const rejHash = txIdOf(input.rejectedOldAuthorityTx) as Hex;
      const rejRes = await getContractResult(rejHash);
      const rejTx = await client.getTransaction({ hash: (rejRes.hash ?? rejHash) as Hex });
      const sentToVault = addressesEqual(rejRes.to ?? "", vault) && addressesEqual(rejTx.to ?? "", vault);
      const decoded = decodeVaultRevert(rejRes.error_message);
      const ok =
        rejRes.result !== "SUCCESS" &&
        sentToVault &&
        addressesEqual(rejTx.from, input.previousExecutor) &&
        decoded?.accepted === true;
      const reason = !sentToVault
        ? `not sent to the vault (to=${rejRes.to}, tx.to=${rejTx.to})`
        : decoded
          ? `revert ${decoded.errorName}${decoded.accepted ? "" : " is not NotExecutor or RecipientNotAllowed"}`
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
    // to an allowlisted recipient.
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
        recipientAllowed;
      push(
        "permitted_payment",
        ok,
        ok && ev
          ? `Payment by ${payTx.from} to ${ev.args.recipient} amount=${ev.args.amount} on vault ${payRes.to} (allowlisted=${recipientAllowed})`
          : `permitted tx result=${payRes.result}, to=${payRes.to} (tx.to=${payTx.to}), vault Payment events=${events.length}, from=${payTx.from}`,
      );
    } catch (err) {
      push("permitted_payment", false, `could not confirm permitted tx: ${(err as Error).message}`);
    }

    // ---- Flows are read from the vault's own events since the rotation, never from the
    // caller. Payments, sweeps and hbar->token swaps leave; deposits and token->hbar swaps
    // enter. Later activity on the same vault moves the same balance, so it is included.
    // Caller-supplied treasuryBalanceBefore and permittedOutflows are ignored.
    let paymentOut = 0n;
    let depositIn = 0n;
    let sweepOut = 0n;
    let defiHbarOut = 0n;
    let defiHbarIn = 0n;
    let flowsError: string | undefined;
    const tokensBought = new Map<string, { hbarIn: bigint; units: bigint }>();
    try {
      if (!rotationTimestamp) throw new Error("rotation timestamp unknown, so the flow window cannot start");
      const logs = await getContractLogs(vault, { timestampGte: rotationTimestamp });
      const viemLogs = toViemLogs(vaultLogs(logs, vault));
      const payments = parseEventLogs({ abi: VAULT_ABI, logs: viemLogs, eventName: "Payment" }).map((ev) => ({
        amount: ev.args.amount as bigint,
      }));
      const deposits = parseEventLogs({ abi: VAULT_ABI, logs: viemLogs, eventName: "Deposit" }).map((ev) => ({
        amount: ev.args.amount as bigint,
      }));
      const sweeps = parseEventLogs({ abi: VAULT_ABI, logs: viemLogs, eventName: "Swept" }).map((ev) => ({
        amount: ev.args.amount as bigint,
      }));
      const defi = parseEventLogs({ abi: VAULT_ABI, logs: viemLogs, eventName: "DefiAction" }).map((ev) => ({
        action: ev.args.action as Hex,
        amountIn: ev.args.amountIn as bigint,
        amountOut: ev.args.amountOut as bigint,
        target: ev.args.target as string,
      }));
      const flows = sumVaultFlows({
        payments,
        deposits,
        sweeps,
        defi,
        swapHbarForTokens: ACTION_SWAP_HBAR_FOR_TOKENS,
        swapTokensForHbar: ACTION_SWAP_TOKENS_FOR_HBAR,
      });
      paymentOut = flows.paymentOut;
      depositIn = flows.depositIn;
      sweepOut = flows.sweepOut;
      defiHbarOut = flows.defiHbarOut;
      defiHbarIn = flows.defiHbarIn;
      for (const [k, v] of flows.tokensBought) tokensBought.set(k, v);
    } catch (err) {
      flowsError = (err as Error).message;
    }

    // ---- treasury reconciliation. Balance before is the sum of the vault's own mirror-node
    // transfers strictly before the rotation timestamp, not the caller's figure. Expected
    // after = that balance - Payment outflows - swap outflows + swap inflows. Exact.
    let treasuryBalanceAfter = 0n;
    try {
      if (flowsError) throw new Error(`could not read vault flow events: ${flowsError}`);
      if (!rotationTimestamp) throw new Error("rotation timestamp unknown");
      const accountId = await getAccountId(vault);
      const transfers = await getAccountTransfers(accountId, { timestampLt: rotationTimestamp });
      const balanceBefore = balanceBeforeTimestamp(transfers, rotationTimestamp);
      treasuryBalanceAfter = await getBalanceTinybars(vault);
      const expected = balanceBefore - paymentOut - sweepOut - defiHbarOut + depositIn + defiHbarIn;
      const diff = treasuryBalanceAfter - expected;
      const notes: string[] = [];
      for (const [token, t] of tokensBought) {
        const info = await getTokenInfo(tokenIdFromAddress(token));
        const label = info?.symbol ?? "token";
        notes.push(`${formatHbar(t.hbarIn)} swapped to ${t.units} ${label} units, held by the vault`);
      }
      if (defiHbarIn > 0n) notes.push(`${formatHbar(defiHbarIn)} received from token-to-HBAR swaps`);
      if (depositIn > 0n) notes.push(`${formatHbar(depositIn)} deposited since the rotation`);
      if (sweepOut > 0n) notes.push(`${formatHbar(sweepOut)} swept since the rotation`);
      const callerNote =
        input.treasuryBalanceBefore !== balanceBefore || input.permittedOutflows !== paymentOut
          ? ` (caller supplied before ${input.treasuryBalanceBefore} / outflows ${input.permittedOutflows}; ignored)`
          : "";
      push(
        "treasury_reconciliation",
        diff === 0n,
        diff === 0n
          ? `vault balance ${treasuryBalanceAfter} tinybars = mirror before ${balanceBefore} - payments ${paymentOut}` +
            (sweepOut > 0n ? ` - sweeps ${sweepOut}` : "") +
            (defiHbarOut > 0n ? ` - swap outflows ${defiHbarOut}` : "") +
            (depositIn > 0n ? ` + deposits ${depositIn}` : "") +
            (defiHbarIn > 0n ? ` + swap inflows ${defiHbarIn}` : "") +
            (notes.length ? ` (${notes.join("; ")})` : "") +
            callerNote
          : `expected ${expected} tinybars from mirror transfers before ${rotationTimestamp} (${balanceBefore}) and vault events since, mirror node reports ${treasuryBalanceAfter} (diff ${diff})`,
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
        push("identity_continuity", true, "skipped: no ENS name configured for this agent");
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
