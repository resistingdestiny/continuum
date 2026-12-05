/**
 * Atlas, the protected demo customer agent. Atlas holds its OWN keys in a local keystore;
 * Continuum only ever sees public addresses. Implements CustomerAgent from @continuum/shared.
 */
import { randomBytes } from "node:crypto";
import { AccountId, Client, Hbar, PrivateKey, TransferTransaction } from "@hiero-ledger/sdk";
import { generatePrivateKey } from "viem/accounts";
import {
  env,
  formatHbar,
  hashscanTxUrl,
  HEDERA_TESTNET,
  nowIso,
  type CustomerAgent,
  type EvidenceItem,
  type EvmAddress,
  type TxRef,
} from "@continuum/shared";
import { Keystore } from "./keystore.ts";
import { createAtlasExecutorClient } from "./vault.ts";
import { getAccountInfo, waitForAccountOnMirror } from "./mirror.ts";

/** Default funding for a fresh executor EVM alias; override with ATLAS_REPLACEMENT_FUNDING_TINYBARS. */
const DEFAULT_REPLACEMENT_FUNDING_TINYBARS = 150_000_000n; // 1.5 HBAR

function replacementFundingTinybars(): bigint {
  const raw = env.opt("ATLAS_REPLACEMENT_FUNDING_TINYBARS");
  return raw ? BigInt(raw) : DEFAULT_REPLACEMENT_FUNDING_TINYBARS;
}

/**
 * F-002 guard: the recovery authority key stays cold. Replacement executors are funded from
 * ATLAS_FUNDER_ACCOUNT_ID (hot float) instead. Call this before an exercise so a low float
 * surfaces as a clear error instead of a silent mid-exercise failure.
 */
export async function ensureFunderBalance(minTinybars = 1_000_000_000n): Promise<bigint> {
  const funderId = env.req("ATLAS_FUNDER_ACCOUNT_ID");
  const info = await getAccountInfo(funderId);
  if (info.balanceTinybars < minTinybars) {
    throw new Error(
      `Atlas funder ${funderId} balance is ${formatHbar(info.balanceTinybars)}, below the ` +
        `${formatHbar(minTinybars)} minimum needed to run an exercise. Top it up before continuing.`,
    );
  }
  return info.balanceTinybars;
}

class Atlas implements CustomerAgent {
  readonly agentId = "atlas";
  readonly ensName: string;
  readonly vault: EvmAddress;
  private readonly keystore: Keystore;

  constructor(keystore = new Keystore()) {
    this.keystore = keystore;
    this.ensName = env.opt("ATLAS_ENS_NAME") ?? "atlas (ens name pending)";
    this.vault = env.req("ATLAS_VAULT_ADDRESS") as EvmAddress;
  }

  currentExecutor(): EvmAddress {
    return this.keystore.current();
  }

  /** List executor keys without ever exposing the keys themselves. */
  keyInventory() {
    return this.keystore.listPublic();
  }

  async provisionReplacementExecutor(): Promise<{ address: EvmAddress; fundingTx?: TxRef }> {
    const privateKey = generatePrivateKey();
    const address = this.keystore.add(privateKey, "active");

    // F-002: fund from Atlas's hot float (ATLAS_FUNDER_ACCOUNT_ID), never the cold recovery key.
    // A transfer to an EVM alias auto-creates a hollow account; it completes on the first signed tx.
    const amountTinybars = replacementFundingTinybars();
    const amount = Hbar.fromTinybars(amountTinybars.toString());
    const operatorId = AccountId.fromString(env.req("ATLAS_FUNDER_ACCOUNT_ID"));
    const operatorKey = PrivateKey.fromStringECDSA(env.req("ATLAS_FUNDER_KEY"));
    const client = Client.forTestnet().setOperator(operatorId, operatorKey);
    try {
      const tx = new TransferTransaction()
        .addHbarTransfer(operatorId, amount.negated())
        .addHbarTransfer(AccountId.fromEvmAddress(0, 0, address), amount);
      const response = await tx.execute(client);
      const receipt = await response.getReceipt(client);
      const status = receipt.status.toString();
      if (status !== "SUCCESS") throw new Error(`funding transfer failed with status ${status}`);
      const txId = response.transactionId.toString();
      await waitForAccountOnMirror(address);
      return {
        address,
        fundingTx: {
          network: HEDERA_TESTNET.key,
          id: txId,
          url: hashscanTxUrl(txId),
          status: "success",
          description: `funded new executor alias ${address} with ${formatHbar(amountTinybars)}`,
        },
      };
    } finally {
      client.close();
    }
  }

  /** Controlled compromise exercise: the (leaked) key tries a non-permitted withdrawal. */
  async simulateAttackerWithdrawal(withKeyOf: EvmAddress): Promise<TxRef> {
    if (!this.keystore.has(withKeyOf)) throw new Error(`keystore has no key for ${withKeyOf}`);
    // The harness marks the executor as leaked; this is what Continuum's monitor later sees.
    if (this.keystore.status(withKeyOf) !== "leaked") this.keystore.setStatus(withKeyOf, "leaked");
    const client = createAtlasExecutorClient(this.keystore.privateKeyOf(withKeyOf));
    // A random address is never on the vault allowlist, so the vault must revert RecipientNotAllowed.
    const attackerAddress = `0x${randomBytes(20).toString("hex")}` as EvmAddress;
    const ref = await client.pay(this.vault, attackerAddress, 1n, "attacker withdrawal attempt (controlled exercise)", { forceSend: true });
    ref.description = `attacker attempt with leaked key ${withKeyOf} to non-allowlisted ${attackerAddress}`;
    return ref;
  }

  async attemptWithRetiredKey(oldExecutor: EvmAddress): Promise<TxRef> {
    if (!this.keystore.has(oldExecutor)) throw new Error(`keystore has no key for ${oldExecutor}`);
    const payee = env.req("ATLAS_PAYEE_ADDRESS") as EvmAddress;
    const client = createAtlasExecutorClient(this.keystore.privateKeyOf(oldExecutor));
    const ref = await client.pay(this.vault, payee, 1n, "attempt with retired key (expected NotExecutor revert)", { forceSend: true });
    ref.description = `retired key ${oldExecutor} attempted pay to allowlisted ${payee}`;
    return ref;
  }

  async performPermittedPayment(amountTinybars: bigint): Promise<TxRef> {
    const current = this.keystore.current();
    const payee = env.req("ATLAS_PAYEE_ADDRESS") as EvmAddress;
    const client = createAtlasExecutorClient(this.keystore.privateKeyOf(current));
    const ref = await client.pay(this.vault, payee, amountTinybars, "Atlas permitted payment");
    ref.description = `permitted payment of ${amountTinybars} tinybars to allowlisted ${payee}`;
    return ref;
  }

  /** Called after Continuum rotated: start using the replacement key. */
  activateExecutor(address: EvmAddress): void {
    const previous = this.keystore.current();
    if (previous !== address && this.keystore.status(previous) === "active") {
      this.keystore.setStatus(previous, "retired");
    }
    this.keystore.setCurrent(address);
    this.keystore.setStatus(address, "active");
  }

  /**
   * Raw key material for Atlas's own signing (e.g. atlasPayer). Never log or expose it.
   */
  executorKeyOf(address: EvmAddress): `0x${string}` {
    return this.keystore.privateKeyOf(address);
  }

  /** Evidence item for exercises: the harness itself reports the (controlled) leak. */
  leakReport(address: EvmAddress): EvidenceItem {
    return {
      kind: "leak_report",
      source: "continuum-exercise-harness",
      observedAt: nowIso(),
      summary:
        `Controlled exercise: Atlas's harness marked executor key ${address} as leaked. ` +
        "This is a deliberate, builder-run test of Continuum's recovery flow, not a real-world compromise.",
      data: { exercise: true, address, harness: "atlas-customer-agent" },
    };
  }
}

/** Exported with the full Atlas type (includes leakReport and keyInventory) and satisfies CustomerAgent. */
export const atlas = new Atlas();
export { Atlas, Keystore };
export { guardianRotate } from "./vault.ts";

/**
 * Hedera account id + private key of Atlas's CURRENT executor, for Atlas's OWN x402 payments
 * (used only inside Atlas's process, e.g. apps/api/src/demo.ts). The account id is resolved
 * via the mirror node so it works for hollow accounts created through an EVM alias.
 * Never log the returned key.
 */
export async function atlasPayer(): Promise<{ accountId: string; privateKey: string }> {
  const address = atlas.currentExecutor();
  const info = await getAccountInfo(address);
  return { accountId: info.account, privateKey: atlas.executorKeyOf(address) };
}
