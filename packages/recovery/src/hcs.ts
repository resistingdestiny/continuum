/**
 * HCS publish + read-back helpers. Payer is the Continuum business account
 * (CONTINUUM_ACCOUNT_ID / CONTINUUM_ACCOUNT_KEY). Keys come only from the env loader.
 */
import {
  AccountId,
  Client,
  PrivateKey,
  TopicMessageSubmitTransaction,
  type TransactionReceipt,
} from "@hiero-ledger/sdk";
import { env, hashscanTxUrl, HEDERA_TESTNET, type TxRef } from "@continuum/shared";
import { getTopicMessage, type MirrorTopicMessage } from "./mirror.ts";

export function continuumHederaClient(): { client: Client; operatorId: AccountId } {
  const id = env.req("CONTINUUM_ACCOUNT_ID");
  const key = env.req("CONTINUUM_ACCOUNT_KEY");
  const client = Client.forTestnet();
  const operatorId = AccountId.fromString(id);
  client.setOperator(operatorId, PrivateKey.fromStringECDSA(key));
  return { client, operatorId };
}

export interface HcsPublishResult {
  txRef: TxRef;
  sequenceNumber: number;
  consensusTimestamp: string;
}

/** Submit one message to a topic and confirm it via receipt + mirror node read-back. */
export async function publishTopicMessage(topicId: string, message: string): Promise<HcsPublishResult> {
  if (message.length > 1024) throw new Error(`HCS message too large: ${message.length} bytes (max 1024)`);
  const { client, operatorId } = continuumHederaClient();
  try {
    const tx = new TopicMessageSubmitTransaction({ topicId, message });
    const response = await tx.execute(client);
    const receipt: TransactionReceipt = await response.getReceipt(client);
    const status = receipt.status.toString();
    if (status !== "SUCCESS") throw new Error(`topic message submit failed with status ${status}`);
    const sequenceNumber = Number(receipt.topicSequenceNumber ?? 0);
    if (!sequenceNumber) throw new Error("receipt did not carry a topic sequence number");
    const txId = response.transactionId.toString();

    // Confirm independently via the mirror node before reporting success.
    const msg: MirrorTopicMessage = await getTopicMessage(topicId, sequenceNumber);
    const decoded = Buffer.from(msg.message, "base64").toString("utf8");
    if (decoded !== message) throw new Error("mirror node read-back did not match the submitted message");

    return {
      sequenceNumber,
      consensusTimestamp: msg.consensus_timestamp,
      txRef: {
        network: HEDERA_TESTNET.key,
        id: txId,
        url: hashscanTxUrl(txId),
        status: "success",
        consensusTimestamp: msg.consensus_timestamp,
        description: `HCS message to topic ${topicId} (seq ${sequenceNumber})`,
      },
    };
  } finally {
    client.close();
  }
}
