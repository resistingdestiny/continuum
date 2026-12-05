/**
 * ERC-8004 reputation feedback. After a recovery attestation is issued and on HCS,
 * Continuum (owner of ERC-8004 agent 330) posts feedback about Atlas (agent 331) on the
 * official ReputationRegistry (upgradeable proxy v2.0.0, verified on Hedera testnet):
 * giveFeedback(uint256 agentId, int128 value, uint8 valueDecimals, string tag1, string tag2,
 *              string endpoint, string feedbackURI, bytes32 feedbackHash)
 * The feedback carries the attestation URL and feedbackHash = the attestation evidenceHash.
 * This is optional: a failure here must never fail the exercise.
 */
import { createPublicClient, createWalletClient, encodeFunctionData, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";
import { env, hashscanTxUrl, HEDERA_TESTNET, store, type RecoveryAttestation, type TxRef } from "@continuum/shared";

export const ERC8004 = {
  identityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
  reputationRegistry: "0x8004B663056A597Dffe9eCcC1965A193B7388713",
  continuumAgentId: 330n,
  atlasAgentId: 331n,
} as const;

const REPUTATION_ABI = [
  {
    type: "function",
    name: "giveFeedback",
    stateMutability: "nonpayable",
    inputs: [
      { name: "agentId", type: "uint256" },
      { name: "value", type: "int128" },
      { name: "valueDecimals", type: "uint8" },
      { name: "tag1", type: "string" },
      { name: "tag2", type: "string" },
      { name: "endpoint", type: "string" },
      { name: "feedbackURI", type: "string" },
      { name: "feedbackHash", type: "bytes32" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "getVersion",
    stateMutability: "pure",
    inputs: [],
    outputs: [{ name: "", type: "string" }],
  },
] as const;

/** Attestation document plus the (hash-excluded) ERC-8004 feedback reference. */
export type AttestationWithFeedback = RecoveryAttestation & { erc8004FeedbackTx?: TxRef };

/** Attribution URL for one attestation. */
export function attestationUrl(attestationId: string): string {
  return `${env.publicApiBase()}/api/attestations/${attestationId}`;
}

/**
 * Post ERC-8004 feedback about Atlas (agent 331) carrying this attestation. Signed by
 * Continuum's business account key (owner of agent 330). Throws on failure; callers that
 * treat this as optional should catch.
 */
export async function postAttestationFeedback(attestation: RecoveryAttestation): Promise<TxRef> {
  const rawKey = env.req("CONTINUUM_ACCOUNT_KEY");
  const account = privateKeyToAccount((rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as Hex);
  const value = attestation.testResult === "passed" ? 100n : attestation.testResult === "partial" ? 50n : 0n;
  const data = encodeFunctionData({
    abi: REPUTATION_ABI,
    functionName: "giveFeedback",
    args: [
      ERC8004.atlasAgentId,
      value,
      0,
      "continuum.recovery-attestation",
      attestation.testResult,
      env.publicApiBase(),
      attestationUrl(attestation.attestationId),
      attestation.evidenceHash as Hex,
    ],
  });
  const rpcUrl = env.hederaRpcUrl();
  const publicClient = createPublicClient({ chain: hederaTestnet, transport: http(rpcUrl) });
  const wallet = createWalletClient({ account, chain: hederaTestnet, transport: http(rpcUrl) });
  const hash = await wallet.sendTransaction({
    to: ERC8004.reputationRegistry as Hex,
    data,
    gas: 500_000n,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`giveFeedback reverted: ${hashscanTxUrl(hash)}`);
  return {
    network: HEDERA_TESTNET.key,
    id: hash,
    evmHash: hash,
    url: hashscanTxUrl(hash),
    status: "success",
    description: `ERC-8004 giveFeedback agent=${ERC8004.atlasAgentId} tag=continuum.recovery-attestation hash=${attestation.evidenceHash}`,
  };
}

/**
 * Attach the feedback TxRef to a stored attestation document. The field is excluded from
 * the evidence-hash payload (like signature and hcsReference), so verification still passes.
 */
export function attachFeedbackTx(attestation: AttestationWithFeedback, txRef: TxRef): AttestationWithFeedback {
  const updated = { ...attestation, erc8004FeedbackTx: txRef };
  store.put("attestation", updated.attestationId, updated, updated.agentId);
  return updated;
}
