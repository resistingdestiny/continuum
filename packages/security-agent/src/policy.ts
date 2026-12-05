/**
 * Deterministic policy gate. The LLM proposes; this module disposes. Nothing the
 * model says can widen what is allowed here. Every check is reported, so a
 * rejection is auditable. Unit-tested: this is a security boundary.
 */
import {
  type EvmAddress,
  type PolicyValidationResult,
  type RecommendedAction,
  type VaultState,
} from "@continuum/shared";
import type { RegisteredAgent } from "./registry.ts";

export interface PolicyContext {
  agent: RegisteredAgent;
  /** Fresh on-chain vault state, read at decision time. */
  vaultState: VaultState;
  /** Continuum's guardian address; must equal the vault's on-chain guardian. */
  ourGuardian: EvmAddress;
  /** True when the address was ever an executor and has since been revoked. */
  isRevoked: (address: EvmAddress) => Promise<boolean>;
  /** Rotations already executed for this agent in the current UTC day. */
  rotationsToday: number;
  /** Required when action is rotate_credentials. */
  replacementAddress?: EvmAddress;
}

interface Check {
  name: string;
  passed: boolean;
  detail?: string;
}

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export async function validateAction(
  action: RecommendedAction,
  ctx: PolicyContext,
): Promise<PolicyValidationResult> {
  // Actions that move nothing are always allowed.
  if (action === "monitor" || action === "require_approval") {
    return {
      allowed: true,
      checks: [
        {
          name: "no_state_change",
          passed: true,
          detail: `${action} moves no funds and touches no signer; always allowed.`,
        },
      ],
    };
  }

  const checks: Check[] = [];
  const { agent, vaultState } = ctx;

  const actionAllowed = agent.policy.allowedActions.includes(action);
  checks.push({
    name: "action_in_subscription",
    passed: actionAllowed,
    detail: actionAllowed
      ? `${action} is in the agent's subscribed actions.`
      : `${action} is not in the agent's subscribed actions (${agent.policy.allowedActions.join(", ")}).`,
  });

  const vaultOk = eq(vaultState.address, agent.treasuryAddress);
  checks.push({
    name: "vault_matches_registry",
    passed: vaultOk,
    detail: vaultOk
      ? "Target vault matches the registered treasury."
      : `Target vault ${vaultState.address} does not match the registered treasury ${agent.treasuryAddress}.`,
  });

  const guardianOk = eq(vaultState.guardian, ctx.ourGuardian);
  checks.push({
    name: "guardian_is_ours",
    passed: guardianOk,
    detail: guardianOk
      ? "The vault's on-chain guardian is Continuum's guardian key."
      : `The vault's on-chain guardian ${vaultState.guardian} is not ours (${ctx.ourGuardian}); we must not act on vaults we do not guard.`,
  });

  const networkOk = vaultState.network === "hedera-testnet" && agent.network === "hedera-testnet";
  checks.push({
    name: "network_is_hedera_testnet",
    passed: networkOk,
    detail: networkOk ? "hedera-testnet only." : `Refusing network ${vaultState.network}.`,
  });

  if (action === "rotate_credentials") {
    checks.push(...(await rotationChecks(ctx)));
  }

  const firstFailure = checks.find((c) => !c.passed);
  return {
    allowed: !firstFailure,
    checks,
    rejectedReason: firstFailure ? `${firstFailure.name}: ${firstFailure.detail ?? "check failed"}` : undefined,
  };
}

async function rotationChecks(ctx: PolicyContext): Promise<Check[]> {
  const checks: Check[] = [];
  const { vaultState } = ctx;
  const replacement = ctx.replacementAddress;

  const rateOk = ctx.rotationsToday < ctx.agent.policy.maxRotationsPerDay;
  const rateCheck: Check = {
    name: "rotation_rate_limit",
    passed: rateOk,
    detail: rateOk
      ? `${ctx.rotationsToday}/${ctx.agent.policy.maxRotationsPerDay} rotations used today.`
      : `Daily rotation limit reached (${ctx.agent.policy.maxRotationsPerDay}); refusing further rotations today.`,
  };

  if (!replacement) {
    // Decision-time validation happens before the customer agent provisions the
    // replacement key. Defer freshness, do not skip the rate limit: a stored
    // "allowed" decision must not exceed maxRotationsPerDay. The orchestrator
    // re-validates the concrete address before any signer is touched.
    checks.push({
      name: "replacement_checks_deferred",
      passed: true,
      detail: "Replacement address not yet provisioned; replacement freshness checks must run again before rotation.",
    });
    checks.push(rateCheck);
    return checks;
  }
  checks.push({ name: "replacement_supplied", passed: true });

  const notCurrent = !eq(replacement, vaultState.executor);
  checks.push({
    name: "replacement_not_current_executor",
    passed: notCurrent,
    detail: notCurrent ? undefined : "Replacement equals the current executor; that is not a rotation.",
  });

  const notPrivileged = !eq(replacement, vaultState.guardian) && !eq(replacement, vaultState.recoveryAuthority);
  checks.push({
    name: "replacement_not_guardian_or_recovery",
    passed: notPrivileged,
    detail: notPrivileged ? undefined : "Replacement must not be the guardian or the recovery authority.",
  });

  let revoked = true;
  try {
    revoked = await ctx.isRevoked(replacement);
  } catch (e) {
    checks.push({
      name: "replacement_not_previously_revoked",
      passed: false,
      detail: `Could not check revocation status on chain: ${(e as Error).message}. Failing closed.`,
    });
    return checks;
  }
  checks.push({
    name: "replacement_not_previously_revoked",
    passed: !revoked,
    detail: revoked ? "Replacement was previously revoked; a leaked key must never come back." : undefined,
  });

  checks.push(rateCheck);
  return checks;
}

/** Count today's allowed rotation decisions for an agent (UTC day), for the rate limit. */
export function countRotationsToday(
  decisions: { recommendedAction: RecommendedAction; policyValidationResult: { allowed: boolean }; decisionTimestamp: string }[],
  now = new Date(),
): number {
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return decisions.filter(
    (d) =>
      d.recommendedAction === "rotate_credentials" &&
      d.policyValidationResult.allowed &&
      Date.parse(d.decisionTimestamp) >= dayStart,
  ).length;
}
