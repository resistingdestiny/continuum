/**
 * HCS smoke test: publish one small test message to CONTINUUM_HCS_TOPIC_ID and read it back
 * from the mirror node. Run: pnpm exec tsx packages/recovery/scripts/smoke-hcs.ts
 */
import { env, hashscanTopicUrl, loadEnv, nowIso } from "@continuum/shared";
import "../src/server-env.ts";
import { publishTopicMessage } from "../src/hcs.ts";
import { getTopicMessage } from "../src/mirror.ts";

loadEnv();

const topicId = env.req("CONTINUUM_HCS_TOPIC_ID");
const message = JSON.stringify({ v: 1, type: "continuum.smoke", at: nowIso() });

console.log(`publishing smoke message to topic ${topicId} (${message.length} bytes)`);
const res = await publishTopicMessage(topicId, message);
console.log(`sequence number: ${res.sequenceNumber}`);
console.log(`consensus timestamp: ${res.consensusTimestamp}`);
console.log(`tx: ${res.txRef.url}`);
console.log(`topic: ${hashscanTopicUrl(topicId)}`);

const readBack = await getTopicMessage(topicId, res.sequenceNumber);
const decoded = Buffer.from(readBack.message, "base64").toString("utf8");
console.log(`mirror node read-back: ${decoded}`);
console.log(decoded === message ? "OK: read-back matches" : "FAIL: read-back mismatch");
