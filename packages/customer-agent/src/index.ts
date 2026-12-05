/**
 * Atlas, the protected demo customer agent. Atlas holds its OWN keys in a local keystore;
 * Continuum only ever sees public addresses. Implements CustomerAgent from @continuum/shared.
 */
import { randomBytes } from "node:crypto";
import { AccountId, Client, Hbar, PrivateKey, TransferTransaction } from "@hiero-ledger/sdk";
import { generatePrivateKey } from "viem/accounts";
import {
  env,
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
import { waitForAccountOnMirror } from "./mirror.ts";

/** Funding for a fresh executor EVM alias (auto-creates a hollow account). */
const REPLACEMENT_FUNDING_HBAR = 3;

class Atlas implements CustomerAgent {
  readonly agentId = "atlas";
  readonly ensName: string;
  readonly vault: EvmAddress;
  private keystore: Keystore;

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

    // Fund the EVM alias with 3 HBAR from Atlas's recovery (cold) account. A transfer to an
    // EVM alias auto-creates a hollow account; it completes on the first signed tx.
    const operatorId = AccountId.fromString(env.req("ATLAS_RECOVERY_ACCOUNT_ID"));
    const operatorKey = PrivateKey.fromStringECDSA(env.req("ATLAS_RECOVERY_KEY"));
    const client = Client.forTestnet().setOperator(operatorId, operatorKey);
    try {
      const tx = new TransferTransaction()
        .addHbarTransfer(operatorId, new Hbar(-REPLACEMENT_FUNDING_HBAR))
        .addHbarTransfer(AccountId.fromEvmAddress(0, 0, address), new Hbar(REPLACEMENT_FUNDING_HBAR));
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
          description: `funded new executor alias ${address} with ${REPLACEMENT_FUNDING_HBAR} HBAR`,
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
