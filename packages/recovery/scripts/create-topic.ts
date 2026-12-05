/**
 * Creates the Continuum HCS topic. Submit key = Continuum account key, so only Continuum
 * can publish attestation references. Prints the topic id to put into .env (CONTINUUM_HCS_TOPIC_ID).
 *
 * Run: pnpm exec tsx packages/recovery/scripts/create-topic.ts
 */
import { Client, PrivateKey, TopicCreateTransaction, AccountId } from "@hiero-ledger/sdk";
import { env, hashscanTopicUrl, loadEnv } from "@continuum/shared";

loadEnv();

const operatorId = AccountId.fromString(env.req("CONTINUUM_ACCOUNT_ID"));
const operatorKey = PrivateKey.fromStringECDSA(env.req("CONTINUUM_ACCOUNT_KEY"));
const client = Client.forTestnet().setOperator(operatorId, operatorKey);

const tx = await new TopicCreateTransaction()
  .setTopicMemo("continuum.recovery-attestations v1")
  .setSubmitKey(operatorKey.publicKey)
  .setAdminKey(operatorKey.publicKey)
  .execute(client);
const receipt = await tx.getReceipt(client);
const topicId = receipt.topicId?.toString();
if (!topicId) throw new Error("topic creation receipt carried no topic id");
client.close();

console.log(`topic created: ${topicId}`);
console.log(`explorer: ${hashscanTopicUrl(topicId)}`);
console.log(`set CONTINUUM_HCS_TOPIC_ID=${topicId} in .env`);
