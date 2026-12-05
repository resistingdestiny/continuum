"use client";

/**
 * Live ENS resolution from the browser against Sepolia's public RPC.
 * Uses viem's ENS actions (ENSv2 Universal Resolver): getEnsAddress and getEnsText.
 * Nothing is cached server side; every read states the block it was resolved at.
 */
import { createPublicClient, http, type Address } from "viem";
import { sepolia } from "viem/chains";

/** Mirrors @continuum/shared ENS_KEYS (client bundles cannot import the shared root). */
const TEXT_KEYS = [
  "description",
  "url",
  "agent.endpoint",
  "agent.capabilities",
  "continuum.execution",
  "continuum.credential-version",
  "continuum.treasury",
  "continuum.status",
  "continuum.attestation",
  "continuum.guardian",
  "payment",
] as const;

/** ENSIP-11 coin type for Hedera testnet (0x80000000 | chainId 296). */
export const HEDERA_COIN_TYPE = 2147483944;

/** ERC-7930 registry addresses verified in docs/research/erc8004-hcs14.md. */
const REGISTRY_CANDIDATES = [
  // Hedera testnet ERC-8004 identity registry
  "0x00010000020128148004a818bfb912233c491871b3d84c89a494bd9e",
  // Sepolia ERC-8004 identity registry
  "0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e",
] as const;

const client = createPublicClient({
  chain: sepolia,
  transport: http("https://ethereum-sepolia-rpc.publicnode.com"),
});

export interface EnsRecord {
  key: string;
  label: string;
  value: string | null;
}

export interface EnsResolution {
  name: string;
  resolvedAt: Date;
  blockNumber: bigint;
  address: Address | null;
  hederaAddress: Address | null;
  records: EnsRecord[];
  agentRegistrations: { key: string; value: string }[];
}

const LABELS: Record<string, string> = {
  "agent.endpoint": "agent endpoint",
  "agent.capabilities": "agent capabilities",
  "continuum.execution": "execution account",
  "continuum.credential-version": "credential version",
  "continuum.treasury": "treasury",
  "continuum.status": "security status",
  "continuum.attestation": "attestation",
  "continuum.guardian": "guardian",
  payment: "payment preference",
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

/** Resolve one ENS name live. Agent ids are used to probe ENSIP-25 records; pass [] when unknown. */
export async function resolveEnsLive(name: string, agentIds: string[] = []): Promise<EnsResolution> {
  const [blockNumber, address, hederaAddress, texts] = await Promise.all([
    client.getBlockNumber(),
    client.getEnsAddress({ name }).catch(() => null),
    client.getEnsAddress({ name, coinType: BigInt(HEDERA_COIN_TYPE) }).catch(() => null),
    Promise.all(
      TEXT_KEYS.map(async (key) => ({
        key,
        label: LABELS[key] ?? key,
        value: await client.getEnsText({ name, key }).catch(() => null),
      })),
    ),
  ]);

  const agentRegistrations: { key: string; value: string }[] = [];
  await Promise.all(
    agentIds.flatMap((id) =>
      REGISTRY_CANDIDATES.map(async (registry) => {
        const key = `agent-registration[${registry}][${id}]`;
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
    agentRegistrations,
  };
}

/** Read one text record from an ENS resolution, or null. */
export function recordOf(res: EnsResolution, key: string): string | null {
  return res.records.find((r) => r.key === key)?.value ?? null;
}
