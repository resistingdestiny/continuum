/**
 * Posture assessment. Two entry points:
 *  - assessAgent: full assessment of a registered (protected) agent, reading its
 *    vault on Hedera and its ENS records on Sepolia.
 *  - assessAccount: paid generic assessment of any Hedera account / EVM address,
 *    using only public mirror node data plus optional ENS resolution.
 * All findings are deterministic. The LLM is never involved in scoring.
 */
import { z } from "zod";
import {
  ENS_KEYS,
  env,
  formatHbar,
  newId,
  nowIso,
  store,
  PostureFinding as PostureFindingSchema,
  type EvmAddress,
  type EmitFn,
  type ResolvedIdentity,
  type SecurityPosture,
  type Severity,
  type VaultState,
} from "@continuum/shared";
import { getExternalInput, getIdentity, ourGuardianAddress, readVaultState } from "./deps.ts";
import {
  failedResultsFrom,
  getAccount,
  getContractResults,
  getCryptoAllowances,
  getTokenAllowances,
  getAccountTransactions,
  recentOutflowTinybars,
  type AccountInfo,
  type MirrorTransaction,
} from "./mirror.ts";
import { requireAgent } from "./registry.ts";

type PostureFinding = z.infer<typeof PostureFindingSchema>;

const ZERO = "0x0000000000000000000000000000000000000000";
const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low"];
const SEVERITY_COST: Record<Severity, number> = { critical: 35, high: 22, medium: 12, low: 5 };
/** Findings whose failure means something is actively wrong right now, not just weak config. */
const COMPROMISE_FINDINGS = new Set(["recent_failed_executor_txs", "ens_execution_mismatch", "large_outflows_24h"]);

function finding(id: string, severity: Severity, title: string, detail: string, passed: boolean): PostureFinding {
  return { id, severity, title, detail, passed };
}

export function scoreFindings(findings: PostureFinding[]): number {
  const cost = findings.filter((f) => !f.passed).reduce((s, f) => s + SEVERITY_COST[f.severity], 0);
  return Math.max(0, 100 - cost);
}

export function statusFor(findings: PostureFinding[], score: number): SecurityPosture["status"] {
  if (findings.some((f) => !f.passed && COMPROMISE_FINDINGS.has(f.id) && (f.severity === "critical" || f.severity === "high"))) {
    return "compromised";
  }
  return score >= 90 ? "protected" : "at_risk";
}

function summarize(findings: PostureFinding[], score: number): string {
  const failed = findings
    .filter((f) => !f.passed)
    .sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));
  if (failed.length === 0) return `Score ${score}/100. All checks passed; posture looks healthy.`;
  const top = failed.slice(0, 3).map((f) => f.title).join("; ");
  return `Score ${score}/100. ${failed.length} issue(s) found. Most urgent: ${top}.`;
}

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// ---------- registered-agent assessment ----------

/** One readable line for a bought market snapshot; raw JSON only if the shape is unknown. */
function describeIntel(output: unknown, amount: string, payment: { transactionId: string; txUrl?: string }, ensName: string): string {
  const o = (output ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const price = num(o.price);
  const change = num(o.change1hPct);
  const vol = num(o.volatility1hAnnualised);
  const seller = typeof o.seller === "string" ? o.seller : "an outside seller";
  const pair = typeof o.pair === "string" ? o.pair : "market";
  const where = payment.txUrl ?? payment.transactionId;
  if (price === undefined) return `Bought market data for ${ensName} from ${seller} over x402 (${amount}): ${where}`;
  const parts = [`${pair} ${price}`];
  if (change !== undefined) parts.push(`1h ${change >= 0 ? "+" : ""}${change.toFixed(2)}%`);
  if (vol !== undefined) parts.push(`1h volatility ${(vol * 100).toFixed(0)}% annualised`);
  return `Bought from ${seller} over x402 for ${amount}: ${parts.join(", ")}. Payment: ${where}`;
}

export async function assessAgent(agentId: string, emit?: EmitFn): Promise<SecurityPosture> {
  const agent = requireAgent(agentId);
  emit?.({ step: "assess.start", title: `Assessing ${agent.ensName}`, status: "running" });

  const findings: PostureFinding[] = [];
  let vault: VaultState | undefined;
  let identity: ResolvedIdentity | undefined;

  try {
    vault = await readVaultState(agent.treasuryAddress);
  } catch (e) {
    findings.push(
      finding("vault_read", "critical", "Vault state unreadable", `Could not read vault ${agent.treasuryAddress}: ${(e as Error).message}`, false),
    );
  }
  try {
    identity = await (await getIdentity()).resolve(agent.ensName);
  } catch (e) {
    findings.push(
      finding("ens_resolvable", "medium", "ENS name did not resolve", `resolve(${agent.ensName}) failed: ${(e as Error).message}`, false),
    );
  }

  if (vault) {
    findings.push(...vaultFindings(vault));
    if (identity) findings.push(...ensCrossChecks(vault, identity));
    findings.push(await executorFailureFinding(vault));
  }

  if (env.opt("CONTINUUM_BUY_EXTERNAL_INTEL") === "1") {
    const intel = await buyExternalIntel(agent.ensName);
    if (intel) findings.push(intel);
  }

  const score = scoreFindings(findings);
  const posture: SecurityPosture = {
    agentId,
    ensName: agent.ensName,
    assessedAt: nowIso(),
    score,
    status: vault || identity ? statusFor(findings, score) : "unknown",
    findings,
    vault,
    identity,
    summary: summarize(findings, score),
  };
  persistPosture(posture);
  emit?.({ step: "assess.done", title: `Assessment complete: score ${score}/100 (${posture.status})`, status: "success" });
  return posture;
}

function vaultFindings(vault: VaultState): PostureFinding[] {
  const out: PostureFinding[] = [];
  const executorSet = !eq(vault.executor, ZERO);
  out.push(
    finding(
      "executor_set",
      "critical",
      executorSet ? "Executor is authorised" : "No active executor",
      executorSet ? `Executor ${vault.executor} is authorised on the vault.` : "The vault executor is revoked or was never set; the agent cannot operate.",
      executorSet,
    ),
  );

  let guardianOk = false;
  let guardianDetail: string;
  try {
    const ours = ourGuardianAddress();
    guardianOk = eq(vault.guardian, ours);
    guardianDetail = guardianOk
      ? `Vault guardian ${vault.guardian} is Continuum's guardian.`
      : `Vault guardian ${vault.guardian} is not Continuum's guardian ${ours}; Continuum cannot freeze, revoke or rotate.`;
  } catch {
    guardianDetail = "CONTINUUM_GUARDIAN_ADDRESS is not configured; cannot confirm guardian.";
  }
  out.push(finding("guardian_is_continuum", "critical", guardianOk ? "Guardian is Continuum" : "Guardian is not Continuum", guardianDetail, guardianOk));

  const distinct = !eq(vault.recoveryAuthority, vault.executor) && !eq(vault.recoveryAuthority, vault.guardian);
  out.push(
    finding(
      "recovery_authority_distinct",
      "high",
      distinct ? "Recovery authority is separated" : "Recovery authority overlaps another role",
      distinct
        ? "Recovery authority differs from both executor and guardian."
        : `Recovery authority ${vault.recoveryAuthority} equals the executor or the guardian; one compromised key would collapse the separation of duties.`,
      distinct,
    ),
  );

  const perTx = BigInt(vault.perTxLimit);
  const daily = BigInt(vault.dailyLimit);
  const balance = BigInt(vault.balance);
  const orderOk = perTx <= daily;
  const shareOk = balance === 0n ? daily >= 0n : daily * 4n <= balance;
  const limitsOk = orderOk && shareOk;
  out.push(
    finding(
      "limits_sane",
      "medium",
      limitsOk ? "Spending limits are sane" : "Spending limits are misconfigured",
      !orderOk
        ? `Per-tx limit ${formatHbar(perTx)} exceeds the daily limit ${formatHbar(daily)}.`
        : !shareOk
          ? `Daily limit ${formatHbar(daily)} is more than 25% of the vault balance ${formatHbar(balance)}.`
          : `Per-tx ${formatHbar(perTx)}, daily ${formatHbar(daily)} against a balance of ${formatHbar(balance)}.`,
      limitsOk,
    ),
  );

  const allowlistOk = vault.allowlistedRecipients.length > 0;
  out.push(
    finding(
      "allowlist_nonempty",
      "medium",
      allowlistOk ? "Recipient allowlist is configured" : "Recipient allowlist is empty",
      allowlistOk ? `${vault.allowlistedRecipients.length} allowlisted recipient(s).` : "No allowlisted recipients; every payment will revert.",
      allowlistOk,
    ),
  );

  out.push(
    finding(
      "not_frozen",
      "high",
      vault.frozen ? "Vault is frozen" : "Vault is not frozen",
      vault.frozen ? "The vault is frozen; all executor payments are blocked until the recovery authority unfreezes it." : "Vault is operating normally.",
      !vault.frozen,
    ),
  );
  return out;
}

function ensCrossChecks(vault: VaultState, identity: ResolvedIdentity): PostureFinding[] {
  const out: PostureFinding[] = [];
  const ensExec = identity.records[ENS_KEYS.executionAccount] ?? identity.identity.executionAccount;
  const execOk = !!ensExec && eq(ensExec, vault.executor);
  out.push(
    finding(
      "ens_execution_mismatch",
      "high",
      execOk ? "ENS execution record matches vault" : "ENS execution record does not match vault",
      execOk
        ? `ENS ${ENS_KEYS.executionAccount} matches the on-chain executor.`
        : `ENS ${ENS_KEYS.executionAccount} is ${ensExec ?? "unset"} but the vault executor is ${vault.executor}. Identity and capital disagree about who may act.`,
      execOk,
    ),
  );
  const ensVersionRaw = identity.records[ENS_KEYS.credentialVersion];
  const ensVersion = ensVersionRaw === undefined ? NaN : Number(ensVersionRaw);
  const versionOk = Number.isInteger(ensVersion) && ensVersion === vault.credentialVersion;
  out.push(
    finding(
      "ens_credential_version_matches",
      "medium",
      versionOk ? "ENS credential version matches vault" : "ENS credential version does not match vault",
      versionOk
        ? `Credential version ${vault.credentialVersion} agrees on ENS and on chain.`
        : `ENS ${ENS_KEYS.credentialVersion} is ${ensVersionRaw ?? "unset"} but the vault reports version ${vault.credentialVersion}.`,
      versionOk,
    ),
  );
  return out;
}

async function executorFailureFinding(vault: VaultState): Promise<PostureFinding> {
  try {
    const results = await getContractResults(vault.address, 25);
    const failed = failedResultsFrom(results, vault.executor);
    const sev: Severity = failed.length >= 3 ? "critical" : failed.length > 0 ? "high" : "low";
    return finding(
      "recent_failed_executor_txs",
      sev,
      failed.length === 0 ? "No recent failed executor transactions" : `${failed.length} recent failed executor transaction(s)`,
      failed.length === 0
        ? "The last 25 vault calls include no failures from the current executor."
        : `The current executor ${vault.executor} has ${failed.length} failed call(s) in the last 25 vault transactions. Failed calls can mean an attacker is probing with a leaked key, or a misconfigured agent. Latest: ${failed[0]?.hash}.`,
      failed.length === 0,
    );
  } catch (e) {
    // A failed data source is unknown, never a silent pass.
    return finding(
      "recent_failed_executor_txs",
      "medium",
      "Executor failure check did not run",
      `Mirror node read failed: ${(e as Error).message}. This check did not pass; the data source was unavailable.`,
      false,
    );
  }
}

async function buyExternalIntel(ensName: string): Promise<PostureFinding | undefined> {
  const input = await getExternalInput();
  if (!input) return undefined;
  try {
    const { output, payment } = await input.buy("threat_intel", { subject: ensName });
    const amount = payment.asset === "HBAR" ? formatHbar(BigInt(payment.amount)) : `${payment.amount} ${payment.asset}`;
    return finding(
      "external_intel",
      "low",
      "External threat intel purchased",
      describeIntel(output, amount, payment, ensName),
      true,
    );
  } catch (e) {
    return finding("external_intel", "low", "External intel purchase failed", (e as Error).message, true);
  }
}

// ---------- generic account assessment (paid product, mirror node only) ----------

export interface AccountAssessmentTarget {
  hederaAccountId?: string;
  evmAddress?: EvmAddress;
  ensName?: string;
}

function sourceFailed(id: string, title: string, error: unknown): PostureFinding {
  const message = error instanceof Error ? error.message : String(error);
  return finding(
    id,
    "medium",
    title,
    `Data source failed: ${message}. This check did not run and is not a pass.`,
    false,
  );
}

export async function assessAccount(target: AccountAssessmentTarget): Promise<SecurityPosture> {
  const key = target.hederaAccountId ?? target.evmAddress;
  if (!key) throw new Error("assessAccount needs hederaAccountId or evmAddress");
  const account = await getAccount(key);
  const accountId = account.account;

  const [cryptoResult, tokenResult, txResult] = await Promise.all([
    getCryptoAllowances(accountId).then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e }),
    ),
    getTokenAllowances(accountId).then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e }),
    ),
    getAccountTransactions(accountId, 25).then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e }),
    ),
  ]);

  const findings: PostureFinding[] = [
    ...accountFindings(
      account,
      cryptoResult.ok ? cryptoResult.v : undefined,
      tokenResult.ok ? tokenResult.v : undefined,
      txResult.ok ? txResult.v : undefined,
    ),
  ];
  let ensFinding: PostureFinding | undefined;
  if (target.ensName) {
    try {
      ensFinding = await ensAccountFinding(target, account);
    } catch (e) {
      ensFinding = sourceFailed("ens_link", "ENS check did not run", e);
    }
  }
  if (ensFinding) findings.push(ensFinding);

  const score = scoreFindings(findings);
  const posture: SecurityPosture = {
    agentId: accountId,
    ensName: target.ensName ?? "",
    assessedAt: nowIso(),
    score,
    status: statusFor(findings, score),
    findings,
    summary: summarize(findings, score),
  };
  persistPosture(posture);
  return posture;
}

function accountFindings(
  account: AccountInfo,
  cryptoAllowances: { spender: string; amount: number }[] | undefined,
  tokenAllowances: { spender: string; token_id: string; amount: number }[] | undefined,
  txs: MirrorTransaction[] | undefined,
): PostureFinding[] {
  const out: PostureFinding[] = [];

  const keyType = account.key?._type ?? "unknown";
  const simpleKey = keyType === "ECDSA_SECP256K1" || keyType === "ED25519";
  out.push(
    finding(
      "key_type",
      simpleKey ? "low" : "medium",
      simpleKey ? `Single ${keyType} key` : "Complex key structure",
      simpleKey
        ? `The account is controlled by one ${keyType} key. Simple to reason about; protect that one key.`
        : `The account key is ${keyType} (threshold or key list). Complex keys are harder to audit and rotate; make sure every member key is accounted for.`,
      simpleKey,
    ),
  );

  const balanceTiny = BigInt(account.balance?.balance ?? 0);
  out.push(
    finding("balance", "low", `Balance ${formatHbar(balanceTiny)}`, `Liquid balance is ${formatHbar(balanceTiny)}.`, true),
  );

  if (!cryptoAllowances) {
    out.push(sourceFailed("crypto_allowances_open", "HBAR allowance check did not run", "allowance endpoint unavailable"));
  } else {
    const cryptoOk = cryptoAllowances.length === 0;
    out.push(
      finding(
        "crypto_allowances_open",
        "high",
        cryptoOk ? "No open HBAR allowances" : `${cryptoAllowances.length} open HBAR allowance(s)`,
        cryptoOk
          ? "No other account can spend this account's HBAR."
          : `Open crypto allowances let another account spend HBAR directly: ${cryptoAllowances
              .slice(0, 3)
              .map((a) => `${a.spender} up to ${formatHbar(BigInt(a.amount))}`)
              .join("; ")}. Revoke any you do not recognise.`,
        cryptoOk,
      ),
    );
  }

  if (!tokenAllowances) {
    out.push(sourceFailed("token_allowances_open", "Token allowance check did not run", "token allowance endpoint unavailable"));
  } else {
    const tokenOk = tokenAllowances.length === 0;
    out.push(
      finding(
        "token_allowances_open",
        "medium",
        tokenOk ? "No open token allowances" : `${tokenAllowances.length} open token allowance(s)`,
        tokenOk
          ? "No fungible token allowances are open."
          : `Open token allowances: ${tokenAllowances.slice(0, 3).map((a) => `${a.spender} may spend ${a.amount} of token ${a.token_id}`).join("; ")}.`,
        tokenOk,
      ),
    );
  }

  if (!txs) {
    out.push(sourceFailed("recent_failed_txs", "Recent transaction check did not run", "transaction history unavailable"));
    out.push(sourceFailed("large_outflows_24h", "Outflow check did not run", "transaction history unavailable"));
  } else {
    const failed = txs.filter((t) => t.result !== "SUCCESS");
    out.push(
      finding(
        "recent_failed_txs",
        failed.length > 0 ? "medium" : "low",
        failed.length === 0 ? "No recent failed transactions" : `${failed.length} of the last ${txs.length} transactions failed`,
        failed.length === 0
          ? "Recent transaction history is clean."
          : "Repeated failures can indicate probing with a wrong key or a broken integration. Review the latest failures on HashScan.",
        failed.length === 0,
      ),
    );

    const outflow = recentOutflowTinybars(txs, account.account, 24 * 3600);
    const largeOutflow = balanceTiny > 0n && outflow * 2n > balanceTiny;
    out.push(
      finding(
        "large_outflows_24h",
        "high",
        largeOutflow ? "Large outflows in the last 24h" : "Outflows in the last 24h are modest",
        `Outflow in the last 24h (from the latest ${txs.length} transactions): ${formatHbar(outflow)} against a balance of ${formatHbar(balanceTiny)}.${largeOutflow ? " More than half the current balance left the account in that window; if this was not you, treat the key as compromised." : " This uses the latest transactions returned by the mirror node, not a full day of history on a busy account."}`,
        !largeOutflow,
      ),
    );
  }

  const unlimitedAssoc = account.max_automatic_token_associations === -1;
  out.push(
    finding(
      "auto_token_associations",
      "medium",
      unlimitedAssoc ? "Unlimited automatic token associations" : "Automatic token associations are bounded",
      unlimitedAssoc
        ? "max_automatic_token_associations is unlimited. Anyone can airdrop unsolicited tokens to this account, a common phishing and spam surface. Consider capping it."
        : `max_automatic_token_associations is ${account.max_automatic_token_associations ?? "unset"}.`,
      !unlimitedAssoc,
    ),
  );

  const sigRequired = account.receiver_sig_required === true;
  out.push(
    finding(
      "receiver_sig_required",
      "low",
      sigRequired ? "Receiver signature required" : "Receiver signature not required",
      sigRequired
        ? "Incoming transfers need this account's signature, blocking unsolicited inbound transfers."
        : "Anyone can send HBAR or tokens to this account without its consent.",
      sigRequired,
    ),
  );

  const staked = account.staked_account_id != null || account.staked_node_id != null;
  out.push(
    finding(
      "staking",
      "low",
      staked ? "Account is staked" : "Account is not staked",
      staked ? `Staked to ${account.staked_account_id ?? `node ${account.staked_node_id}`}.` : "No staking configured.",
      true,
    ),
  );
  return out;
}

async function ensAccountFinding(
  target: AccountAssessmentTarget,
  account: AccountInfo,
): Promise<PostureFinding | undefined> {
  if (!target.ensName) return undefined;
  const identity = await (await getIdentity()).resolve(target.ensName);
  const recorded =
    identity.records[ENS_KEYS.executionAccount] ?? identity.identity.executionAccount ?? identity.identity.treasuryAddress;
  const evm = (target.evmAddress ?? account.evm_address ?? "").toLowerCase();
  const matches = !!recorded && !!evm && recorded.toLowerCase() === evm;
  return finding(
    "ens_link",
    matches ? "low" : "medium",
    matches ? "ENS name points at this account" : "ENS name does not point at this account",
    matches
      ? `${target.ensName} records this address as its execution account.`
      : `${target.ensName} resolved, but its execution record is ${recorded ?? "unset"}, not ${evm || "this account"}.`,
    matches,
  );
}

function persistPosture(posture: SecurityPosture): void {
  store.put("posture", newId("posture"), posture, posture.agentId);
  store.put("posture", `${posture.agentId}:latest`, posture, posture.agentId);
}
