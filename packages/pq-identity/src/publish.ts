/**
 * Publishes hashes of the PQ identity public key and the latest signed credential
 * statement to the Continuum HCS topic, so a counterparty can confirm a statement
 * existed (and was current) at a given consensus time. Only hashes are published:
 * an ML-DSA-65 signature is ~3.3 KB and HCS messages should stay under 1 KB.
 * Payer is the Continuum business account (CONTINUUM_ACCOUNT_*), topic CONTINUUM_HCS_TOPIC_ID.
 */
import { Client, PrivateKey, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { env, hashscanTopicUrl, hashscanTxUrl, type TxRef } from "@continuum/shared";

export type PqPublishPayload = {
  type: "continuum-pq-credential";
  v: 1;
  agentId: string;
  publicKeyHash: string;
  statementHash: string;
  credentialVersion: number;
  publishedAt: string;
};

export type PublishResult = {
  payload: PqPublishPayload;
  txRef: TxRef;
  topicId: string;
  sequenceNumber: number;
  consensusTimestamp: string;
  topicUrl: string;
};

export async function publishStatementHashes(input: {
  agentId: string;
  publicKeyHash: string;
  statementHash: string;
  credentialVersion: number;
}): Promise<PublishResult> {
  const accountId = env.req("CONTINUUM_ACCOUNT_ID");
  const accountKey = env.req("CONTINUUM_ACCOUNT_KEY");
  const topicId = env.req("CONTINUUM_HCS_TOPIC_ID");

  const payload: PqPublishPayload = {
    type: "continuum-pq-credential",
    v: 1,
    agentId: input.agentId,
    publicKeyHash: input.publicKeyHash,
    statementHash: input.statementHash,
    credentialVersion: input.credentialVersion,
    publishedAt: new Date().toISOString(),
  };
  const message = JSON.stringify(payload);
  if (message.length > 1024) throw new Error(`HCS message too large: ${message.length} bytes`);

  const client = Client.forTestnet().setOperator(accountId, PrivateKey.fromStringECDSA(accountKey));
  try {
    const tx = await new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(message).execute(client);
    const receipt = await tx.getReceipt(client);
    const status = receipt.status.toString();
    if (status !== "SUCCESS") throw new Error(`HCS submit failed with status ${status}`);
    const sequenceNumber = Number(receipt.topicSequenceNumber);
    const consensusTimestamp = receipt.topicSequenceNumber
      ? (await fetchTopicMessage(topicId, sequenceNumber))?.consensus_timestamp ?? ""
      : "";
    return {
      payload,
      topicId,
      sequenceNumber,
      consensusTimestamp,
      topicUrl: hashscanTopicUrl(topicId),
      txRef: {
        network: "hedera-testnet",
        id: tx.transactionId.toString(),
        url: hashscanTxUrl(tx.transactionId.toString()),
        status: "success",
        description: "PQ credential statement hashes published to HCS",
        consensusTimestamp,
      },
    };
  } finally {
    client.close();
  }
}

async function fetchTopicMessage(
  topicId: string,
  sequenceNumber: number,
): Promise<{ consensus_timestamp?: string } | undefined> {
  // Give the mirror node a moment to index, then confirm the message landed.
  for (let attempt = 0; attempt < 5; attempt++) {
    await new Promise((r) => setTimeout(r, 1500));
    const res = await fetch(
      `${env.mirrorNodeUrl()}/api/v1/topics/${topicId}/messages/${sequenceNumber}`,
    );
    if (res.ok) return (await res.json()) as { consensus_timestamp?: string };
  }
  return undefined;
}
