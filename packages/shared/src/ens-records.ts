/**
 * ENS record keys used by Continuum. Owner: identity workstream.
 * Aligned with ENSIP-26 (agent text records), ENSIP-28 (owned accounts, data records)
 * and ENSIP-31 (payment preferences, data record). App-specific keys stay namespaced
 * under `continuum.*`. Everything else reads keys from here, never string literals.
 *
 * Note: ENSIP-28/31 records are ENSIP-24 data records (bytes via setData), not text.
 */

/** ENSIP-26 Agent Text Records (draft). Keys are parameterized by protocol / registry. */
export const ENSIP26 = {
  agentContext: "agent-context",
  agentEndpoint: (protocol: "web" | "mcp" | "a2a" | "x402" | (string & {})) => `agent-endpoint[${protocol}]`,
  /** ENSIP-25 registry link: ERC-7930 registry address + agent id */
  agentRegistration: (registryErc7930: string, agentId: string | number) =>
    `agent-registration[${registryErc7930}][${agentId}]`,
  /**
   * Companion text record holding the ERC-8004 agent id, so readers that do not already
   * know the id can still find the ENSIP-25 key. Not part of ENSIP-25.
   */
  erc8004AgentId: "continuum.erc8004-agent-id",
} as const;

/** ENSIP-28 Name Owned Accounts (data records, values are ABI-encoded). */
export const ENSIP28 = {
  accounts: (chainId: number) => `accounts[${chainId}]`,
  accountsChains: "accounts-chains",
  accountConsent: (chainId: number, address: string) => `accounts[${chainId}][${address.toLowerCase()}]`,
} as const;

/** ENSIP-31 Payment Preferences (single data record, concatenated ERC-7930 addresses). */
export const ENSIP31 = {
  paymentPreference: "payment-preference",
} as const;

/** Continuum application keys. Text records unless noted. */
export const ENS_KEYS = {
  description: "description",
  url: "url",
  /** ENSIP-26: free-form agent description */
  agentContext: ENSIP26.agentContext,
  /** ENSIP-26: service manifest URL for agent discovery */
  agentEndpointWeb: ENSIP26.agentEndpoint("web"),
  /** currently authorised execution account (Hedera testnet EVM address) */
  executionAccount: "continuum.execution",
  credentialVersion: "continuum.credential-version",
  treasury: "continuum.treasury",
  securityStatus: "continuum.status",
  attestation: "continuum.attestation",
  guardian: "continuum.guardian",
  /** EIP-191 attestation signer address (Continuum attester) */
  attestationSigner: "continuum.attestation-signer",
  /** HCS topic that carries Continuum's attestations, as `hedera:testnet:0.0.x` */
  attestationTopic: "continuum.attestation-topic",
  /** ENSIP-31 payment preferences. DATA record (bytes), not text. */
  paymentPreference: ENSIP31.paymentPreference,
  /** Companion to the ENSIP-25 key: the ERC-8004 agent id, as text. */
  erc8004AgentId: ENSIP26.erc8004AgentId,
} as const;
export type EnsKey = (typeof ENS_KEYS)[keyof typeof ENS_KEYS];

/** Keys on a protected agent's name that Continuum's ENS operator may edit (EAC delegation scope). */
export const OPERATOR_DELEGATED_KEYS = [
  ENS_KEYS.executionAccount,
  ENS_KEYS.credentialVersion,
  ENS_KEYS.securityStatus,
  ENS_KEYS.attestation,
] as const;
