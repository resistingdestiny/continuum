/**
 * Independent recovery verifier. Re-reads every fact itself: vault state via its own viem
 * client on the Hedera JSON-RPC, transactions and logs via the mirror node, ENS records via
 * its own Sepolia viem client. It trusts nothing the security agent claims.
 */
import { createPublicClient, http, parseEventLogs, stringToHex, type Hex, type Log } from "viem";
import { hederaTestnet, sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import {
  ENS_KEYS,
  env,
  formatHbar,
  type RecoveryVerificationInput,
  type RecoveryVerifier,
} from "@continuum/shared";
import { VAULT_ABI } from "./vault-abi.ts";
import {
  getAccountTokens,
  getContractLogs,
  getContractResult,
  getBalanceTinybars,
  getTokenInfo,
  type MirrorLog,
} from "./mirror.ts";

type Check = { name: string; passed: boolean; detail: string };

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function hederaClient() {
  return createPublicClient({ chain: hederaTestnet, transport: http(env.hederaRpcUrl()) });
}

function mirrorLogs(logs: MirrorLog[] | undefined) {
  return (logs ?? []).map((l) => ({
    address: l.address as Hex,
    data: l.data as Hex,
    topics: l.topics as [Hex, ...Hex[]],
  })) as unknown as Log[];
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

    // ---- vault state: executor == replacement, previous revoked, credential version advanced
    const [executor, prevRevoked, credentialVersion] = await Promise.all([
      client.readContract({ address: vault, abi: VAULT_ABI, functionName: "executor" }),
      client.readContract({ address: vault, abi: VAULT_ABI, functionName: "isRevoked", args: [input.previousExecutor as Hex] }),
      client.readContract({ address: vault, abi: VAULT_ABI, functionName: "credentialVersion" }),
    ]);
    push(
      "executor_is_replacement",
      eq(executor as string, input.replacementExecutor),
      `vault.executor() = ${executor} (expected ${input.replacementExecutor})`,
    );
    push(
      "previous_executor_revoked",
      prevRevoked === true,
      `vault.isRevoked(${input.previousExecutor}) = ${prevRevoked}`,
    );

    // ---- rotation tx: success and emitted ExecutorRotated(previous, replacement, ...)
    let rotationVersion: bigint | undefined;
    try {
      const rotRes = await getContractResult(input.rotationTx.evmHash ?? input.rotationTx.id);
      const events = parseEventLogs({ abi: VAULT_ABI, logs: mirrorLogs(rotRes.logs), eventName: "ExecutorRotated" });
      const ev = events[0];
      const ok =
        rotRes.result === "SUCCESS" &&
        !!ev &&
        eq(ev.args.previous as string, input.previousExecutor) &&
        eq(ev.args.replacement as string, input.replacementExecutor);
      rotationVersion = ev?.args.credentialVersion as bigint | undefined;
      push(
        "rotation_event",
        ok,
        ok
          ? `ExecutorRotated(${input.previousExecutor} -> ${input.replacementExecutor}) confirmed in ${rotRes.hash}`
          : `rotation tx result=${rotRes.result}, events found=${events.length}`,
      );
    } catch (err) {
      push("rotation_event", false, `could not confirm rotation tx: ${(err as Error).message}`);
    }

    // credential version advanced (and matches the rotation event when available)
    const versionAdvanced = typeof rotationVersion === "bigint" ? credentialVersion >= rotationVersion : credentialVersion > 0n;
    push(
      "credential_version_advanced",
      versionAdvanced,
      `vault.credentialVersion() = ${credentialVersion}` +
        (rotationVersion !== undefined ? ` (rotation event reports ${rotationVersion})` : ""),
    );

    // ---- rejected old-authority tx: failed on chain, from == previous executor.
    // The mirror node's `from` is the account-num (long-zero) address, so read the sender
    // from the JSON-RPC transaction itself instead.
    try {
      const rejHash = (input.rejectedOldAuthorityTx.evmHash ?? input.rejectedOldAuthorityTx.id) as Hex;
      const rejRes = await getContractResult(rejHash);
      const rejTx = await client.getTransaction({ hash: rejHash });
      const ok = rejRes.result !== "SUCCESS" && eq(rejTx.from, input.previousExecutor);
      push(
        "old_authority_rejected",
        ok,
        `tx ${rejRes.hash}: result=${rejRes.result}` +
          (rejRes.error_message ? `, error=${rejRes.error_message}` : "") +
          `, from=${rejTx.from}`,
      );
    } catch (err) {
      push("old_authority_rejected", false, `could not confirm rejected tx: ${(err as Error).message}`);
    }

    // ---- permitted tx: success, from == replacement, Payment event to an allowlisted recipient
    // The tx's consensus timestamp also starts the reconciliation window: any DefiAction swap
    // between the balance snapshot and verification must be counted.
    let windowStart: string | undefined;
    try {
      const payHash = (input.permittedActionTx.evmHash ?? input.permittedActionTx.id) as Hex;
      const payRes = await getContractResult(payHash);
      windowStart = payRes.timestamp;
      const payTx = await client.getTransaction({ hash: payHash });
      const events = parseEventLogs({ abi: VAULT_ABI, logs: mirrorLogs(payRes.logs), eventName: "Payment" });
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
        payRes.result === "SUCCESS" &&
        eq(payTx.from, input.replacementExecutor) &&
        !!ev &&
        eq(ev.args.executor as string, input.replacementExecutor) &&
        recipientAllowed;
      push(
        "permitted_payment",
        ok,
        payRes.result === "SUCCESS" && ev
          ? `Payment by ${payTx.from} to ${ev.args.recipient} amount=${ev.args.amount} (allowlisted=${recipientAllowed})`
          : `permitted tx result=${payRes.result}, Payment events found=${events.length}, from=${payTx.from}`,
      );
    } catch (err) {
      push("permitted_payment", false, `could not confirm permitted tx: ${(err as Error).message}`);
    }

    // ---- DeFi flows in the reconciliation window (DefiAction events emitted by the vault).
    // HBAR sent into hbar->token swaps counts as an outflow; HBAR received from token->hbar
    // swaps counts as an inflow. Exact integer tinybars, no tolerance.
    let defiHbarOut = 0n;
    let defiHbarIn = 0n;
    let defiError: string | undefined;
    // token address -> { hbarIn: HBAR spent, units: tokens received }
    const tokensBought = new Map<string, { hbarIn: bigint; units: bigint }>();
    try {
      const logs = await getContractLogs(vault, windowStart ? { timestampGte: windowStart } : {});
      const events = parseEventLogs({ abi: VAULT_ABI, logs: mirrorLogs(logs), eventName: "DefiAction" });
      for (const ev of events) {
        const action = ev.args.action as Hex;
        const amountIn = ev.args.amountIn as bigint;
        const amountOut = ev.args.amountOut as bigint;
        const target = (ev.args.target as string).toLowerCase();
        if (action.toLowerCase() === ACTION_SWAP_HBAR_FOR_TOKENS.toLowerCase()) {
          defiHbarOut += amountIn;
          const cur = tokensBought.get(target) ?? { hbarIn: 0n, units: 0n };
          tokensBought.set(target, { hbarIn: cur.hbarIn + amountIn, units: cur.units + amountOut });
        } else if (action.toLowerCase() === ACTION_SWAP_TOKENS_FOR_HBAR.toLowerCase()) {
          defiHbarIn += amountOut;
        }
      }
    } catch (err) {
      defiError = (err as Error).message;
    }

    // ---- treasury reconciliation: before - permitted outflows - swap outflows + swap inflows == after
    // (executors pay their own gas, so this must be exact)
    let treasuryBalanceAfter = 0n;
    try {
      if (defiError) throw new Error(`could not read DefiAction events: ${defiError}`);
      treasuryBalanceAfter = await getBalanceTinybars(vault);
      const expected = input.treasuryBalanceBefore - input.permittedOutflows - defiHbarOut + defiHbarIn;
      const diff = treasuryBalanceAfter - expected;
      const swapNotes: string[] = [];
      for (const [token, t] of tokensBought) {
        const info = await getTokenInfo(tokenIdFromAddress(token));
        const label = info?.symbol ?? "token";
        swapNotes.push(`${formatHbar(t.hbarIn)} swapped to ${t.units} ${label} units, held by the vault`);
      }
      if (defiHbarIn > 0n) swapNotes.push(`${formatHbar(defiHbarIn)} received from token-to-HBAR swaps`);
      push(
        "treasury_reconciliation",
        diff === 0n,
        diff === 0n
          ? `vault balance ${treasuryBalanceAfter} tinybars = before ${input.treasuryBalanceBefore} - outflows ${input.permittedOutflows}` +
            (defiHbarOut > 0n ? ` - swap outflows ${defiHbarOut}` : "") +
            (defiHbarIn > 0n ? ` + swap inflows ${defiHbarIn}` : "") +
            (swapNotes.length ? ` (${swapNotes.join("; ")})` : "")
          : `expected ${expected} tinybars, mirror node reports ${treasuryBalanceAfter} (diff ${diff})`,
      );
    } catch (err) {
      push("treasury_reconciliation", false, `could not reconcile treasury: ${(err as Error).message}`);
    }

    // ---- token side of swaps: swap output must be held by the vault, not sent elsewhere
    try {
      if (defiError) throw new Error(`could not read DefiAction events: ${defiError}`);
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
        const execOk = !!execRecord && eq(execRecord, input.replacementExecutor);
        const versionOk = !!versionRecord && BigInt(versionRecord) === credentialVersion;
        identityContinuityVerified = execOk && versionOk;
        push(
          "identity_continuity",
          identityContinuityVerified,
          `ENS ${name}: ${ENS_KEYS.executionAccount}=${execRecord ?? "(unset)"}, ${ENS_KEYS.credentialVersion}=${versionRecord ?? "(unset)"}`,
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
