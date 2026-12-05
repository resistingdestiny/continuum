// packages/recovery: compromise exercise harness, independent verifier, attestations, HCS.
import "./server-env.ts";

export { recoveryVerifier, verifyRecovery, verifyWithEndpoints, pinnedGuardian, pqMatchesChain, type VerifierEndpoints } from "./verify.ts";
export {
  ACCEPTED_REJECTION_ERRORS,
  POST_RECOVERY_CONFIGURATION_HASH,
  addressesEqual,
  anchoredTxIds,
  balanceBeforeTimestamp,
  checkLabel,
  compareAnchoredTxs,
  LEGACY_OUTCOME_PREFIX,
  legacyConsistent,
  legacyOutcome,
  predatesRefusedCallField,
  REFUSED_CALL_FIELD_SINCE,
  REFUSED_CALL_SKIP_DETAIL,
  withLegacyOutcome,
  decodeVaultRevert,
  finishedCheck,
  hederaEvidenceRefs,
  refusedCallInWindow,
  rotationByGuardian,
  skippedCheck,
  sumVaultFlows,
  vaultLogs,
} from "./boundaries.ts";
export { attestationService, pinnedAttester, signerCheck, topicCheck } from "./attest.ts";
export { evidenceDigest, hashablePayload, assertDigestableKeys } from "./digest.ts";
export { DEFAULT_MIRROR_URL, topicMessagePath, vaultFromRotationTx, type MirrorClient } from "./mirror.ts";
export { VAULT_ABI } from "./vault-abi.ts";
export * as mirror from "./mirror.ts";
export { publishTopicMessage, continuumHederaClient } from "./hcs.ts";
export {
  ERC8004,
  postAttestationFeedback,
  attachFeedbackTx,
  attestationUrl,
  type AttestationWithFeedback,
} from "./erc8004.ts";
