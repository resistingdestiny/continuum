/**
 * ENSv2 Sepolia deployment constants and ABIs.
 * Addresses: https://docs.ens.domains/learn/deployments (Oct 1, 2026 contracts-v2 deployment),
 * cross-checked against the ens-cli chain config and the Sourcify-verified bytecode of the
 * deployed PermissionedResolver implementation (setters take DNS-encoded names).
 */
import { parseAbi } from "viem";

export const ENSV2_SEPOLIA = {
  /** ENSv2 ETHRegistrar (registration controller; ERC-20 paid, commit/reveal) */
  registrar: "0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3",
  /** MockUSDC registration payment token, 6 decimals, open mint */
  paymentToken: "0x240b0316Df57887DBBE58b586508b19e633a14aa",
  /** VerifiableFactory: deploys per-owner resolvers and user registries (CREATE2) */
  resolverFactory: "0xDa70306C98E97eCe36F997a21368e53298572991",
  /** PermissionedResolver ("OwnedResolver") implementation */
  resolverImplementation: "0x115eb53F0c60696633855F90b138178Fb40b2b2C",
  /** UserRegistry (subregistry) implementation */
  subregistryImplementation: "0x9BD8a88719068D09ecee662f36C0E3856708366a",
  /** Universal Resolver proxy (same on all chains); also in viem's sepolia chain config */
  universalResolver: "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe",
  /**
   * Canonical ERC-8004 IdentityRegistry (CREATE2 vanity, same address on every testnet
   * including Sepolia and Hedera testnet). Source: erc-8004/erc-8004-contracts.
   */
  erc8004IdentityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
} as const;

export const ethRegistrarAbi = parseAbi([
  "function ETH_REGISTRY() view returns (address)",
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function isAvailable(string label) view returns (bool)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)",
]);

export const erc20Abi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
  "function decimals() view returns (uint8)",
]);

export const verifiableFactoryAbi = parseAbi([
  "function proxyLogic() view returns (address)",
  "function deployProxy(address implementation, uint256 salt, bytes data) returns (address)",
  "event ProxyDeployed(address sender, address proxyAddress, uint256 salt, address implementation)",
]);

/** Deployed (Oct 1, 2026) PermissionedResolver ABI. Setters take DNS-encoded names, not namehashes. */
export const permissionedResolverAbi = parseAbi([
  "function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)",
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
  "function setText(bytes name, string key, string value)",
  "function setData(bytes name, string key, bytes value)",
  "function setContenthash(bytes name, bytes hash)",
  "function setName(bytes name, string primaryName)",
  "function grantSetterRoles(bytes setter, address account) returns (bool)",
  "function revokeRoles(uint256 resource, uint256 roleBitmap, address account) returns (bool)",
  "function decodeSetter(bytes setter) pure returns (bytes arg, uint256 resource, uint256 roleBitmap)",
  "function hasRoles(uint256 resource, uint256 roleBitmap, address account) view returns (bool)",
  "function hasRootRoles(uint256 roleBitmap, address account) view returns (bool)",
  "function roles(uint256 resource, address account) view returns (uint256)",
  "function getRecordId(bytes32 node) view returns (uint256)",
  "function getRecordCount() view returns (uint256)",
  "function multicall(bytes[] calls) returns (bytes[] results)",
  "function resolve(bytes name, bytes data) view returns (bytes)",
  "function supportsInterface(bytes4 interfaceId) view returns (bool)",
]);

export const v2RegistryAbi = parseAbi([
  "function getState(uint256 anyId) view returns (uint8 status, uint64 expiry, address latestOwner, uint256 tokenId, uint256 resource)",
  "function getSubregistry(string label) view returns (address)",
  "function findOwner(string label) view returns (address)",
  "function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expires) returns (uint256 tokenId)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function setResolver(uint256 anyId, address resolver)",
  "function setSubregistry(uint256 tokenId, address registry)",
]);

export const userRegistryAbi = parseAbi([
  "function initialize((address account, uint256 roleBitmap)[] grants)",
]);

export const universalResolverAbi = parseAbi([
  "function ROOT_REGISTRY() view returns (address)",
  "function resolve(bytes name, bytes data) view returns (bytes result, address resolver)",
]);

// ---------- EnhancedAccessControl role constants (PermissionedResolverLib) ----------
/** ENSv2 EAC packs legal roles into the low bit of each 4-bit nybble; this grants all roles. */
export const ALL_ROLES = BigInt("0x1111111111111111111111111111111111111111111111111111111111111111");
export const ROLE_SET_ADDRESS = 1n << 0n;
export const ROLE_SET_TEXT = 1n << 4n;
export const ROLE_SET_DATA = 1n << 24n;
export const ROLE_REGISTRAR = 1n << 0n;
export const ROLE_UNREGISTER = 1n << 12n;
export const ROLE_RENEW = 1n << 16n;
export const ROLE_SET_SUBREGISTRY = 1n << 20n;
export const ROLE_SET_RESOLVER = 1n << 24n;
/** Default roles for the owner of a (sub)name in a PermissionedRegistry/UserRegistry. */
export const V2_DEFAULT_OWNER_ROLE_BITMAP =
  ROLE_UNREGISTER |
  ROLE_RENEW |
  ROLE_SET_SUBREGISTRY |
  ROLE_SET_RESOLVER |
  (ROLE_UNREGISTER << 128n) |
  (ROLE_RENEW << 128n) |
  (ROLE_SET_SUBREGISTRY << 128n) |
  (ROLE_SET_RESOLVER << 128n) |
  ((1n << 28n) << 128n); // ROLE_CAN_TRANSFER_ADMIN

/** IPermissionedRegistry.Status */
export const V2_STATUS = { AVAILABLE: 0, RESERVED: 1, REGISTERED: 2 } as const;

export const ONE_YEAR_SECONDS = 31_536_000n;
