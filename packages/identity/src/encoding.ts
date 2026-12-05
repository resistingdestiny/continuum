/**
 * ENSv2 encoding helpers: CREATE2 resolver address prediction, salts, EAC setter grants,
 * and ENSIP-31 (payment preferences, ERC-7930 interoperable addresses).
 */
import {
  concat,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  getContractAddress,
  keccak256,
  stringToBytes,
  stringToHex,
  toHex,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { namehash, normalize, packetToBytes } from "viem/ens";
import { permissionedResolverAbi, verifiableFactoryAbi } from "./constants.ts";

/** DNS wire-format encoding of an ENS name (what the deployed v2 resolver setters take). */
export function dnsEncode(name: string): Hex {
  return toHex(packetToBytes(normalize(name)));
}

const OWNED_RESOLVER_ID = keccak256(stringToBytes("OwnedResolver"));
const USER_REGISTRY_ID = keccak256(stringToBytes("UserRegistry"));

/** Default OwnedResolver salt: keccak256(abi.encode(keccak256("OwnedResolver"), owner, 0)). */
export function defaultOwnedResolverSalt(owner: Address): bigint {
  return BigInt(
    keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "address" }, { type: "uint256" }],
        [OWNED_RESOLVER_ID, owner, 0n],
      ),
    ),
  );
}

/** Default UserRegistry salt: keccak256(abi.encode(keccak256("UserRegistry"), namehash(name), 0)). */
export function defaultUserRegistrySalt(name: string): bigint {
  return BigInt(
    keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }],
        [USER_REGISTRY_ID, namehash(normalize(name)), 0n],
      ),
    ),
  );
}

/**
 * Predict the CREATE2 address of an OwnedResolver proxy deployed through the VerifiableFactory.
 * The address depends on (factory, proxyLogic, deployer, salt); deployer must send the deploy tx.
 */
export async function computeOwnedResolverAddress(opts: {
  client: PublicClient;
  factory: Address;
  deployer: Address;
  owner: Address;
  salt?: bigint;
}): Promise<{ address: Address; salt: bigint; proxyLogic: Address }> {
  const proxyLogic = await opts.client.readContract({
    address: opts.factory,
    abi: verifiableFactoryAbi,
    functionName: "proxyLogic",
  });
  const salt = opts.salt ?? defaultOwnedResolverSalt(opts.owner);
  const outerSalt = keccak256(
    encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [opts.deployer, salt]),
  );
  const bytecode = concat([
    "0x3d604d80600a3d3981f3363d3d373d3d3d363d73",
    proxyLogic,
    "0x5af43d82803e903d91602b57fd5bf3",
    outerSalt,
  ]);
  const address = getContractAddress({ bytecode, from: opts.factory, opcode: "CREATE2", salt: outerSalt });
  return { address, salt, proxyLogic };
}

// ---------- record setter calldata ----------

export function encodeSetText(name: string, key: string, value: string): Hex {
  return encodeFunctionData({
    abi: permissionedResolverAbi,
    functionName: "setText",
    args: [dnsEncode(name), key, value],
  });
}

export function encodeSetAddress(name: string, coinType: bigint, address: Address): Hex {
  return encodeFunctionData({
    abi: permissionedResolverAbi,
    functionName: "setAddress",
    args: [dnsEncode(name), coinType, address],
  });
}

export function encodeSetData(name: string, key: string, value: Hex): Hex {
  return encodeFunctionData({
    abi: permissionedResolverAbi,
    functionName: "setData",
    args: [dnsEncode(name), key, value],
  });
}

export function encodeMulticall(calls: Hex[]): Hex {
  return encodeFunctionData({ abi: permissionedResolverAbi, functionName: "multicall", args: [calls] });
}

/**
 * EAC per-record delegation. `setter` is the full ABI-encoded setter calldata; the resolver's
 * decodeSetter extracts the argument (e.g. the text key) and grants the matching role on the
 * resource keccak256(arg). Text-key grants are resolver-wide (any name served by that resolver),
 * which is safe because each name owner deploys their own resolver.
 */
export function setterCalldataForTextKey(key: string): Hex {
  // name and value are ignored by decodeSetter; only the key defines the resource.
  return encodeFunctionData({
    abi: permissionedResolverAbi,
    functionName: "setText",
    args: ["0x00", key, ""],
  });
}

/** EAC resource id for a text/data key: uint256(keccak256(bytes(key))). */
export function keyResource(key: string): bigint {
  return BigInt(keccak256(stringToHex(key)));
}

/** EAC resource id for an address-record coin type: uint256(keccak256(abi.encode(uint256))). */
export function coinTypeResource(coinType: bigint): bigint {
  return BigInt(keccak256(encodeAbiParameters([{ type: "uint256" }], [coinType])));
}

/** Setter calldata whose decodeSetter extracts a coinType (grants ROLE_SET_ADDRESS on it). */
export function setterCalldataForCoinType(coinType: bigint): Hex {
  // name and addressBytes are ignored by decodeSetter; only the coinType defines the resource.
  return encodeFunctionData({
    abi: permissionedResolverAbi,
    functionName: "setAddress",
    args: ["0x00", coinType, "0x"],
  });
}

// ---------- ENSIP-31 payment preferences (ERC-7930 v1 interoperable addresses) ----------

/**
 * ERC-7930 v1 binary interop address: version(2) 0x0001 | chainType(2) 0x0000 (eip155, per CAIP-350)
 * | chainRefLen(1) | chainRef | addrLen(1) | addr.
 * HBAR native on Hedera testnet (eip155:296): 0x0001000002012800
 */
export function erc7930Eip155(chainId: number, address?: Address): Hex {
  const chainRef = encodeAbiParameters([{ type: "uint256" }], [BigInt(chainId)]);
  // trim leading zero bytes of the 32-byte chain id
  let ref = chainRef.slice(2);
  while (ref.startsWith("00")) ref = ref.slice(2);
  const addr = address ? address.slice(2).toLowerCase() : "";
  return `0x0001${"0000"}${(ref.length / 2).toString(16).padStart(2, "0")}${ref}${(addr.length / 2).toString(16).padStart(2, "0")}${addr}`;
}

/** ENSIP-31 payment-preference value: concatenated ERC-7930 addresses, no delimiters. */
export function encodePaymentPreference(entries: { chainId: number; token?: Address }[]): Hex {
  return concat(entries.map((e) => erc7930Eip155(e.chainId, e.token)));
}

// ---------- ENSIP-28 Name Owned Accounts ----------

export const ENSIP28_DOMAIN = {
  name: "ENS Name Owned Accounts",
  version: "1",
  // chain where the name's records live (Sepolia)
  chainId: 11155111,
} as const;

export const ENSIP28_CONSENT_TYPES = {
  Consent: [
    { name: "node", type: "bytes32" },
    { name: "accountChainId", type: "uint256" },
    { name: "account", type: "address" },
    { name: "expiresAt", type: "uint256" },
  ],
} as const;

/** `accounts[<chainId>]` value: abi.encode(address a1, address a2, ...). */
export function encodeOwnedAccounts(accounts: Address[]): Hex {
  return encodeAbiParameters(accounts.map(() => ({ type: "address" as const })), accounts);
}

/** `accounts-chains` value: abi.encode(uint256 chainId1, ...). */
export function encodeOwnedAccountChains(chainIds: bigint[]): Hex {
  return encodeAbiParameters(chainIds.map(() => ({ type: "uint256" as const })), chainIds);
}

/** `accounts[<chainId>][0x<addr>]` value: abi.encode(uint256 expiresAt, bytes signature). */
export function encodeAccountConsent(expiresAt: bigint, signature: Hex): Hex {
  return encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [expiresAt, signature]);
}
