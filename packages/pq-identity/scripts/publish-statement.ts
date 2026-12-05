/**
 * Issues one real credential statement with the PQ identity key and publishes its
 * sha256 hash (plus the public key hash) to the Continuum HCS topic on Hedera testnet.
 * Prints the HashScan links. Run after scripts/keygen.ts.
 *
 *   pnpm --filter @continuum/pq-identity exec tsx scripts/publish-statement.ts
 */
import { env } from "@continuum/shared";
import {
  issueCredentialStatement,
  publicKeyHash,
  publishStatementHashes,
  statementHash,
  verifyCredentialStatement,
} from "../src/index.ts";
import { loadPqKeystore } from "../src/keystore.ts";

async function evmAddressForAccount(accountId: string): Promise<string> {
  const res = await fetch(`${env.mirrorNodeUrl()}/api/v1/accounts/${accountId}`);
  if (!res.ok) throw new Error(`mirror node lookup failed for ${accountId}: ${res.status}`);
  const data = (await res.json()) as { evm_address?: string };
  if (!data.evm_address) throw new Error(`no evm_address for ${accountId}`);
  return data.evm_address;
}

const keys = loadPqKeystore();
const vault = env.req("ATLAS_VAULT_ADDRESS");
const executorAccountId = env.req("ATLAS_EXECUTOR_ACCOUNT_ID");
const executionAccount = await evmAddressForAccount(executorAccountId);
const ensName = env.opt("ATLAS_ENS_NAME") ?? "atlas.test.eth";
const credentialVersion = Number(env.opt("PQ_CREDENTIAL_VERSION") ?? "1");

const signed = issueCredentialStatement(keys.secretKey, {
  agentId: "atlas",
  ensName,
  vault,
  executionAccount,
  credentialVersion,
  revokes: [],
});

// Self-check before publishing.
const selfCheck = verifyCredentialStatement(signed, {
  trustedPublicKey: keys.publicKey,
  expectedVault: vault,
  expectedNetwork: "hedera-testnet",
  minCredentialVersion: credentialVersion,
});
if (!selfCheck.valid) {
  console.error("self-verification failed", selfCheck.checks);
  process.exit(1);
}

const sHash = statementHash(signed.statement);
const pkHash = publicKeyHash(keys.publicKey);
console.log(`statementHash:   ${sHash}`);
console.log(`publicKeyHash:   ${pkHash}`);
console.log(`statement bytes: ${Buffer.byteLength(JSON.stringify(signed))} (hashes only go on HCS)`);

const result = await publishStatementHashes({
  agentId: "atlas",
  publicKeyHash: pkHash,
  statementHash: sHash,
  credentialVersion,
});

console.log(`\nHCS publish confirmed via receipt (sequence ${result.sequenceNumber}):`);
console.log(`  transaction: ${result.txRef.url}`);
console.log(`  topic:       ${result.topicUrl}`);
if (result.consensusTimestamp) {
  console.log(
    `  mirror node: ${env.mirrorNodeUrl()}/api/v1/topics/${result.topicId}/messages/${result.sequenceNumber}`,
  );
}
