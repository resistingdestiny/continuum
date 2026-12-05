"use client";

/**
 * Live ENS resolution from the browser against Sepolia's public RPC.
 * Record keys come only from @continuum/shared/ens-records (a pure subpath
 * export; the package root must never be imported in client code because it
 * pulls node:sqlite).
 *
 * ENSIP-31 payment preferences are ENSIP-24 data records (bytes via the
 * resolver's data(bytes32,string)), read through the Universal Resolver.
 */
import { createPublicClient, http, encodeFunctionData, decodeFunctionResult, type Address, type Hex } from "viem";
import { sepolia } from "viem/chains";
import { namehash, normalize, packetToBytes } from "viem/ens";
import { ENS_KEYS, ENSIP26, OPERATOR_DELEGATED_KEYS } from "@continuum/shared/ens-records";

export { ENS_KEYS, ENSIP26, OPERATOR_DELEGATED_KEYS };

/** ERC-7930 registry addresses verified in docs/research/erc8004-hcs14.md. */
const REGISTRY_CANDIDATES = [
  "0x00010000020128148004a818bfb912233c491871b3d84c89a494bd9e", // Hedera testnet
  "0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e", // Sepolia
] as const;

const CHAIN_LABELS: Record<number, string> = {
  1: "Ethereum mainnet",
  296: "Hedera testnet",
  11155111: "Sepolia",
};

const client = createPublicClient({
  chain: sepolia,
  transport: http("https://ethereum-sepolia-rpc.publicnode.com"),
});

const UR_ADDRESS = sepolia.contracts.ensUniversalResolver.address;

const RESOLVER_DATA_ABI = [
  { name: "data", type: "function", stateMutability: "view", inputs: [{ name: "node", type: "bytes32" }, { name: "key", type: "string" }], outputs: [{ name: "", type: "bytes" }] },
] as const;

const UR_ABI = [
  { name: "resolve", type: "function", stateMutability: "view", inputs: [{ name: "name", type: "bytes" }, { name: "data", type: "bytes" }], outputs: [{ name: "", type: "bytes" }, { name: "resolver", type: "address" }] },
] as const;

export interface EnsRecord {
  key: string;
  label: string;
  value: string | null;
  /** Set when the read failed, as opposed to the record being absent. */
  readError?: string;
  operatorManaged: boolean;
}

export interface PaymentEntry {
  /** Human label, e.g. "HBAR on Hedera testnet". */
  label: string;
  chainLabel: string;
  /** Token address when the entry names one; absent means the chain's native asset. */
  address?: string;
}

export interface EnsDataRecord {
  key: string;
  valueHex: string | null;
  /** decoded ERC-7930 entries when possible */
  decoded: PaymentEntry[];
}

export interface EnsResolution {
  name: string;
  resolvedAt: Date;
  blockNumber: bigint;
  address: Address | null;
  hederaAddress: Address | null;
  records: EnsRecord[];
  dataRecords: EnsDataRecord[];
  agentRegistrations: { key: string; value: string }[];
}

const LABELS: Record<string, string> = {
  [ENS_KEYS.description]: "description",
  [ENS_KEYS.url]: "url",
  [ENS_KEYS.agentContext]: "agent context",
  [ENS_KEYS.agentEndpointWeb]: "endpoint (web)",
  [ENS_KEYS.executionAccount]: "execution account",
  [ENS_KEYS.credentialVersion]: "credential version",
  [ENS_KEYS.treasury]: "treasury",
  [ENS_KEYS.securityStatus]: "security status",
  [ENS_KEYS.attestation]: "attestation",
  [ENS_KEYS.guardian]: "guardian",
  [ENS_KEYS.attestationSigner]: "attestation signer",
  [ENS_KEYS.attestationTopic]: "attestation topic (HCS)",
};

export function ensAppUrl(name: string): string {
  return `https://app.ens.domains/${encodeURIComponent(name)}`;
}

/** Find an ERC-8004 agent id in an API doc, if the API exposes one. Absent is fine. */
export function erc8004IdOf(doc: unknown): string | undefined {
  if (!doc || typeof doc !== "object") return undefined;
  for (const [k, v] of Object.entries(doc as Record<string, unknown>)) {
    if (k.toLowerCase().includes("erc8004") && (typeof v === "string" || typeof v === "number")) {
      return String(v);
    }
  }
  return undefined;
}

const HEDERA_TESTNET_USDC = "0x0000000000000000000000000000000000068cda";

function assetLabel(chainId: number, address?: string): string {
  const chain = CHAIN_LABELS[chainId] ?? `eip155:${chainId}`;
  if (!address) return chainId === 296 ? "HBAR on Hedera testnet" : `native asset on ${chain}`;
  if (chainId === 296 && address.toLowerCase() === HEDERA_TESTNET_USDC) return "USDC on Hedera testnet";
  return `token on ${chain}`;
}

/**
 * Decode an ERC-7930 v1 interoperable address list (ENSIP-31 payment preference).
 * Layout per entry: version(2) | chainType(2) | chainRefLen(1) | chainRef | addrLen(1) | addr.
 * eip155 chain type is 0x0000 (CAIP-350). An empty address means the chain's native asset.
 */
function decodeErc7930List(hex: string): PaymentEntry[] {
  try {
    const raw = hex.replace(/^0x/i, "");
    if (raw.length % 2 !== 0) return [];
    const buf = new Uint8Array(raw.length / 2);
    for (let i = 0; i < buf.length; i++) buf[i] = Number.parseInt(raw.slice(i * 2, i * 2 + 2), 16);
    const out: PaymentEntry[] = [];
    let off = 0;
    while (off + 5 <= buf.length) {
      const version = (buf[off] << 8) | buf[off + 1];
      if (version !== 0x0001) break;
      const chainType = (buf[off + 2] << 8) | buf[off + 3];
      const refLen = buf[off + 4];
      if (off + 5 + refLen >= buf.length) break;
      const addrLen = buf[off + 5 + refLen];
      const end = off + 6 + refLen + addrLen;
      if (end > buf.length) break;
      const ref = buf.subarray(off + 5, off + 5 + refLen);
      const addr = buf.subarray(off + 6 + refLen, end);
      let chainId = 0;
      for (const b of ref) chainId = chainId * 256 + b;
      const chainLabel =
        chainType === 0x0000 ? (CHAIN_LABELS[chainId] ?? `eip155:${chainId}`) : `chainType 0x${chainType.toString(16)}`;
      const address = addrLen > 0 ? "0x" + [...addr].map((b) => b.toString(16).padStart(2, "0")).join("") : undefined;
      out.push({
        label: chainType === 0x0000 ? assetLabel(chainId, address) : chainLabel,
        chainLabel,
        address,
      });
      off = end;
    }
    return out.length > 0 ? out : [];
  } catch {
    return [];
  }
}

/** Read an ENSIP-24 data record through the Universal Resolver. */
async function getEnsData(name: string, key: string): Promise<EnsDataRecord> {
  try {
    const calldata = encodeFunctionData({
      abi: RESOLVER_DATA_ABI,
      functionName: "data",
      args: [namehash(normalize(name)), key],
    });
    const [result] = await client.readContract({
      address: UR_ADDRESS,
      abi: UR_ABI,
      functionName: "resolve",
      args: [`0x${Buffer.from(packetToBytes(normalize(name))).toString("hex")}`, calldata],
    });
    const valueHex = decodeFunctionResult({
      abi: RESOLVER_DATA_ABI,
      functionName: "data",
      data: result as Hex,
    }) as Hex;
    if (!valueHex || valueHex === "0x" || valueHex === "0x0" || valueHex.length <= 2) {
      return { key, valueHex: null, decoded: [] };
    }
    return { key, valueHex, decoded: decodeErc7930List(valueHex) };
  } catch {
    return { key, valueHex: null, decoded: [] };
  }
}

/** Resolve one ENS name live. Agent ids are used to probe ENSIP-25 records; pass [] when unknown. */
export async function resolveEnsLive(
  name: string,
  opts: { textKeys: readonly string[]; dataKeys?: readonly string[]; agentIds?: string[] },
): Promise<EnsResolution> {
  const { textKeys, dataKeys = [], agentIds = [] } = opts;
  const [blockNumber, address, hederaAddress, texts, datas] = await Promise.all([
    client.getBlockNumber(),
    client.getEnsAddress({ name }).catch(() => null),
    // ENSIP-11 coin type for Hedera testnet: 0x80000000 | chainId 296
    client.getEnsAddress({ name, coinType: BigInt(2147483944) }).catch(() => null),
    Promise.all(
      textKeys.map(async (key) => {
        try {
          return {
            key,
            label: LABELS[key] ?? key,
            value: await client.getEnsText({ name, key }),
            operatorManaged: (OPERATOR_DELEGATED_KEYS as readonly string[]).includes(key),
          };
        } catch (err) {
          return {
            key,
            label: LABELS[key] ?? key,
            value: null,
            readError: String((err as Error)?.message ?? err).split("\n")[0],
            operatorManaged: (OPERATOR_DELEGATED_KEYS as readonly string[]).includes(key),
          };
        }
      }),
    ),
    Promise.all(dataKeys.map((key) => getEnsData(name, key))),
  ]);

  const agentRegistrations: { key: string; value: string }[] = [];
  await Promise.all(
    agentIds.flatMap((id) =>
      REGISTRY_CANDIDATES.map(async (registry) => {
        const key = ENSIP26.agentRegistration(registry, id);
        const value = await client.getEnsText({ name, key }).catch(() => null);
        if (value) agentRegistrations.push({ key, value });
      }),
    ),
  );

  return {
    name,
    resolvedAt: new Date(),
    blockNumber,
    address,
    hederaAddress,
    records: texts,
    dataRecords: datas,
    agentRegistrations,
  };
}

/** Read one text record from an ENS resolution, or null. */
export function recordOf(res: EnsResolution, key: string): string | null {
  return res.records.find((r) => r.key === key)?.value ?? null;
}

/** Like recordOf, but also reports whether the read itself failed. */
export function recordRead(res: EnsResolution, key: string): { value: string | null; readError?: string } {
  const r = res.records.find((x) => x.key === key);
  return { value: r?.value ?? null, readError: r?.readError };
}
