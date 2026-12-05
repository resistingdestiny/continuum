/**
 * ENS text record keys used by Continuum. Owner: identity workstream (Kimi 3), who must
 * align these with ENSIP-26 (agent records), ENSIP-28 (owned accounts) and ENSIP-31
 * (payment preferences) where those define a key, and keep app-specific keys namespaced.
 * Everything else reads keys from here, never string literals.
 */
export const ENS_KEYS = {
  description: "description",
  url: "url",
  /** service endpoint / manifest URL for agent discovery */
  agentEndpoint: "agent.endpoint", // TODO(identity): align with ENSIP-26
  agentCapabilities: "agent.capabilities", // TODO(identity): align with ENSIP-26
  /** currently authorised execution account (Hedera testnet EVM address) */
  executionAccount: "continuum.execution", // TODO(identity): consider ENSIP-28 owned-account form
  credentialVersion: "continuum.credential-version",
  treasury: "continuum.treasury",
  securityStatus: "continuum.status",
  attestation: "continuum.attestation",
  guardian: "continuum.guardian",
  /** payment preferences */
  payment: "payment", // TODO(identity): align with ENSIP-31
} as const;
export type EnsKey = (typeof ENS_KEYS)[keyof typeof ENS_KEYS];
