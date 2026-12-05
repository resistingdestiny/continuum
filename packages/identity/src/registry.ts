/** Live reads against ENSv2 Sepolia: registry walks (ownership) and Universal Resolver record reads. */
import {
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  isAddressEqual,
  labelhash,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { namehash, normalize } from "viem/ens";
import { ENSV2_SEPOLIA, universalResolverAbi, v2RegistryAbi, V2_STATUS } from "./constants.ts";
import { dnsEncode } from "./encoding.ts";

const textAbi = parseAbi(["function text(bytes32 node, string key) view returns (string)"]);
const dataAbi = parseAbi(["function data(bytes32 node, string key) view returns (bytes)"]);

export interface V2Entry {
  /** Registry that holds the name's record (null when an ancestor has no subregistry). */
  registry: Address | null;
  status: number | null;
  expiry: bigint | null;
  owner: Address | null;
  tokenId: bigint | null;
}

export async function getRootRegistry(client: PublicClient): Promise<Address> {
  return client.readContract({
    address: ENSV2_SEPOLIA.universalResolver,
    abi: universalResolverAbi,
    functionName: "ROOT_REGISTRY",
  });
}

/** Walks the ENSv2 registries from the root to the entry for `name`, as resolution does. */
export async function findV2Entry(client: PublicClient, name: string): Promise<V2Entry> {
  const root = await getRootRegistry(client);
  const labels = normalize(name).split(".");
  let registry = getAddress(root);
  for (const label of labels.slice(1).reverse()) {
    const sub = await client.readContract({
      address: registry,
      abi: v2RegistryAbi,
      functionName: "getSubregistry",
      args: [label],
    });
    if (isAddressEqual(sub, zeroAddress)) {
      return { registry: null, status: null, expiry: null, owner: null, tokenId: null };
    }
    registry = getAddress(sub);
  }
  const label = labels[0]!;
  const [state, owner] = await Promise.all([
    client
      .readContract({
        address: registry,
        abi: v2RegistryAbi,
        functionName: "getState",
        args: [BigInt(labelhash(label))],
      })
      .catch(() => null),
    client
      .readContract({ address: registry, abi: v2RegistryAbi, functionName: "findOwner", args: [label] })
      .catch(() => null),
  ]);
  return {
    registry,
    status: state ? state[0] : null,
    expiry: state ? state[1] : null,
    owner: owner && !isAddressEqual(owner, zeroAddress) ? owner : null,
    tokenId: state ? state[3] : null,
  };
}

/** True when the name is registered in ENSv2. */
export async function isRegistered(client: PublicClient, name: string): Promise<boolean> {
  const entry = await findV2Entry(client, name);
  return entry.status === V2_STATUS.REGISTERED;
}

/** Read a text record through the Universal Resolver. Returns null when unset. */
export async function readText(client: PublicClient, name: string, key: string): Promise<string | null> {
  const inner = encodeFunctionData({
    abi: textAbi,
    functionName: "text",
    args: [namehash(normalize(name)), key],
  });
  const [result] = await client.readContract({
    address: ENSV2_SEPOLIA.universalResolver,
    abi: universalResolverAbi,
    functionName: "resolve",
    args: [dnsEncode(name), inner],
  });
  const value = decodeFunctionResult({ abi: textAbi, functionName: "text", data: result });
  return value === "" ? null : value;
}

/** Read an ENSIP-24 data record through the Universal Resolver. Returns null when unset. */
export async function readData(client: PublicClient, name: string, key: string): Promise<Hex | null> {
  const inner = encodeFunctionData({
    abi: dataAbi,
    functionName: "data",
    args: [namehash(normalize(name)), key],
  });
  const [result] = await client.readContract({
    address: ENSV2_SEPOLIA.universalResolver,
    abi: universalResolverAbi,
    functionName: "resolve",
    args: [dnsEncode(name), inner],
  });
  const value = decodeFunctionResult({ abi: dataAbi, functionName: "data", data: result });
  return value === "0x" ? null : value;
}

/** Read an address record for a coin type through the Universal Resolver. Returns null when unset. */
export async function readAddress(
  client: PublicClient,
  name: string,
  coinType: bigint,
): Promise<Hex | null> {
  const addrAbi = parseAbi(["function addr(bytes32 node, uint256 coinType) view returns (bytes)"]);
  const inner = encodeFunctionData({
    abi: addrAbi,
    functionName: "addr",
    args: [namehash(normalize(name)), coinType],
  });
  const [result] = await client.readContract({
    address: ENSV2_SEPOLIA.universalResolver,
    abi: universalResolverAbi,
    functionName: "resolve",
    args: [dnsEncode(name), inner],
  });
  const value = decodeFunctionResult({ abi: addrAbi, functionName: "addr", data: result });
  return value === "0x" ? null : value;
}
