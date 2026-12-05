/**
 * One plain sentence under a timeline step title. Keys are the step ids the
 * exercise, DeFi cycle and demo payment actually emit. A step with no entry
 * shows nothing.
 *
 * The sentence describes what a completed step did. Warning, error and running
 * rows do not use it: those rows say skipped or failed from their own title.
 *
 * Wording is checked against the code that emits the step. Where a draft said
 * something the code does not do, the sentence here follows the code.
 */
import type { TimelineEvent } from "@continuum/shared";

export const STEP_CAPTIONS: Record<string, string> = {
  "customer.discover":
    "Atlas, the customer agent, looks up continuum-security.eth on ENS and reads Continuum's service manifest from its records. Nothing about Continuum is hard-coded.",
  "customer.pay":
    "Atlas pays for the exercise over x402 on Hedera testnet. The link opens the payment on HashScan.",
  "assess.start":
    "Before acting, Continuum checks Atlas's setup: who holds which key, the vault's limits and allowlist, and whether ENS matches the chain.",
  "assess.done":
    "Before acting, Continuum checks Atlas's setup: who holds which key, the vault's limits and allowlist, and whether ENS matches the chain.",
  "exercise.leak":
    "For this exercise Atlas's current execution key is treated as leaked. It is a controlled, consented test on testnet.",
  "exercise.attack":
    "Whoever holds the leaked key tries to send vault funds to an address Atlas never approved. The vault refuses on chain: the transaction reverts and nothing moves.",
  "monitor.incident":
    "Continuum records the leak report, with the refused withdrawal as evidence, and opens an incident.",
  "decide.done":
    "Continuum's model proposes a response. A fixed policy, not the model, decides whether it is allowed. The model never sees a key.",
  "exercise.provision":
    "Atlas creates a fresh execution key on its side and funds it. Continuum only learns its public address.",
  "policy.revalidate":
    "Just before acting, the policy re-reads the vault's live state and checks the new address, to make sure nothing changed since the decision.",
  "guardian.rotate":
    "Continuum's guardian key replaces the leaked key with the new one in one vault transaction. The guardian can do this, but cannot move funds.",
  "exercise.retired_key":
    "The old key tries a payment again. The vault rejects it on chain because it is no longer the executor.",
  "exercise.permitted_payment":
    "The new key makes a normal 0.1 HBAR payment to an approved recipient, and it goes through.",
  "defi.read-market":
    "Continuum reads the vault and live SaucerSwap pool reserves, plus an HBAR price, before anyone proposes a trade.",
  "defi.decide":
    "Continuum's model proposes a treasury action from that live market read. The proposal is not a trade yet.",
  "defi.guard":
    "A fixed guard, not the model, checks limits, allowlists, a fresh quote and slippage. A rejected proposal never reaches a signer.",
  "defi.execute":
    "If the guard approves a swap, the vault trades and keeps the output. Otherwise nothing is sent.",
  "defi.treasury":
    "After recovery, Continuum runs one treasury cycle on the vault: live market read, a model proposal, then the same fixed guard. The vault keeps any swap output, or nothing is sent.",
  "ens.update":
    "Atlas's ENS records move to the new key and credential version. Continuum's operator may edit only these records, never the treasury record.",
  "pq.statement":
    "Experiment: the new key also gets a post-quantum (ML-DSA-65) signed statement. It is not part of the result.",
  "verify":
    "A separate verifier re-reads every step from the chain and trusts nothing the exercise reported.",
  "attest":
    "Continuum signs an attestation of the result and anchors it on Hedera Consensus Service.",
  "ens.attestation":
    "The attestation id is written to Atlas's ENS records, so anyone who finds Atlas finds its latest proof.",
  "assess.after":
    "Continuum checks Atlas's setup again after the recovery.",
};

export function captionFor(step: string): string | undefined {
  return STEP_CAPTIONS[step];
}

function reasonFromTitle(title: string, prefix: string): string {
  const text = title.trim();
  if (!text) return prefix;
  return `${prefix}: ${text}`;
}

function rowWasSkipped(title: string): boolean {
  return /\bskipped\b/i.test(title);
}

/** A warning is a skip only when the step actually stopped, not when the step is a warning by design. */
function warningWasSkipped(step: string, title: string): boolean {
  return rowWasSkipped(title) || step === "exercise.stop";
}

/**
 * Caption under a row. A completed success or info row uses the fixed sentence.
 * "skipped" is used only when the title says so, or the step is exercise.stop.
 * A warning that is part of the exercise, such as the refused withdrawal, keeps
 * the normal sentence. An error row uses the first line of its title. A running
 * row shows nothing. A step the job stopped mid-run uses "stopped".
 */
export function captionForStatus(
  step: string,
  status: TimelineEvent["status"],
  title: string,
  opts?: { stopped?: boolean },
): string | undefined {
  if (status === "running") return undefined;
  if (opts?.stopped) return reasonFromTitle(firstLine(title), "stopped");
  if (status === "error") return reasonFromTitle(firstLine(title), "failed");
  if (rowWasSkipped(title) || (status === "warning" && warningWasSkipped(step, title))) {
    return reasonFromTitle(title, "skipped");
  }
  if (status === "success" || status === "info" || status === "warning") return captionFor(step);
  return undefined;
}

/** Drop a stack or a client dump after the first line. */
export function firstLine(title: string): string {
  const line = title.split(/\r?\n/)[0]?.trim() ?? "";
  return line;
}
