/**
 * @continuum/identity: ENS identity on Sepolia (ENSv2).
 * Live resolution, service discovery, operator-signed execution-record updates,
 * continuity checks, plus idempotent setup orchestration used by scripts/.
 */
export { identity, resolveIdentity, discoverService, setExecutionRecords, verifyContinuity } from "./service.ts";
export {
  ensureOwnedResolver,
  ensureRegistered,
  ensureSubregistry,
  ensureSubname,
  ensureRecords,
  ensureOperatorDelegation,
  pickLabel,
  type Step,
  type TextRecord,
  type Wallet,
} from "./setup.ts";
export { sepoliaPublicClient, walletFromEnv, ensKeys, hederaEvmAddress, sepoliaTx } from "./clients.ts";
export {
  dnsEncode,
  computeOwnedResolverAddress,
  encodeSetText,
  encodeSetAddress,
  encodeSetData,
  encodeMulticall,
  encodePaymentPreference,
  encodeOwnedAccounts,
  encodeOwnedAccountChains,
  encodeAccountConsent,
  ENSIP28_DOMAIN,
  ENSIP28_CONSENT_TYPES,
  erc7930Eip155,
  keyResource,
  coinTypeResource,
  setterCalldataForTextKey,
  setterCalldataForCoinType,
} from "./encoding.ts";
export { findV2Entry, isRegistered, readText, readData, readAddress, getRootRegistry } from "./registry.ts";
export * from "./constants.ts";
