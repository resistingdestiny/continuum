/**
 * IdentityService: live ENS reads on Sepolia (never fixtures) and operator-signed
 * execution-record updates on protected agents' names (EAC-delegated keys only).
 */
import { getAddress, isAddressEqual, zeroAddress, type Address } from "viem";
import { getEnsResolver, normalize } from "viem/ens";
import {
  ENS_KEYS,
  evmCoinType,
  HEDERA_TESTNET,
  ServiceManifest,
  sepoliaTxUrl,
  type EvmAddress,
  type ExecutionRecordUpdate,
  type IdentityService,
  type ResolvedIdentity,
  type TxRef,
} from "@continuum/shared";
import { sepoliaPublicClient, walletFromEnv } from "./clients.ts";
import { encodeMulticall, encodeSetAddress, encodeSetText } from "./encoding.ts";
import { findV2Entry, readAddress, readData, readText } from "./registry.ts";

const HEDERA_TESTNET_COIN_TYPE = BigInt(evmCoinType(HEDERA_TESTNET.evmChainId));
const ETH_COIN_TYPE = 60n;

const TEXT_KEYS = [
  ENS_KEYS.description,
  ENS_KEYS.url,
  ENS_KEYS.agentContext,
  ENS_KEYS.agentEndpointWeb,
  ENS_KEYS.executionAccount,
  ENS_KEYS.credentialVersion,
  ENS_KEYS.treasury,
  ENS_KEYS.securityStatus,
  ENS_KEYS.attestation,
  ENS_KEYS.guardian,
  ENS_KEYS.attestationSigner,
] as const;

export async function resolveIdentity(ensName: string): Promise<ResolvedIdentity> {
  const client = sepoliaPublicClient();
  const name = normalize(ensName);

  let resolver: Address | undefined;
  try {
    const r = await getEnsResolver(client, { name });
    if (r && !isAddressEqual(r, zeroAddress)) resolver = r;
  } catch {
    resolver = undefined;
  }

  const [entry, ethAddr, hederaAddr, paymentPreference, texts] = await Promise.all([
    findV2Entry(client, name),
    readAddress(client, name, ETH_COIN_TYPE).catch(() => null),
    readAddress(client, name, HEDERA_TESTNET_COIN_TYPE).catch(() => null),
    readData(client, name, ENS_KEYS.paymentPreference).catch(() => null),
    Promise.all(
      TEXT_KEYS.map(async (key) => [key, await readText(client, name, key).catch(() => null)] as const),
    ),
  ]);

  const records: Record<string, string> = {};
  for (const [key, value] of texts) if (value != null) records[key] = value;
  if (ethAddr) records["address[60]"] = ethAddr;
  if (hederaAddr) records[`address[${HEDERA_TESTNET_COIN_TYPE}]`] = hederaAddr;
  if (paymentPreference) records[ENS_KEYS.paymentPreference] = paymentPreference;

  const credentialVersionRaw = records[ENS_KEYS.credentialVersion];
  return {
    ensName: name,
    resolvedAt: new Date().toISOString(),
    resolver,
    owner: entry.owner ?? undefined,
    records,
    identity: {
      ensName: name,
      identityController: entry.owner ?? undefined,
      executionAccount: (records[ENS_KEYS.executionAccount] as EvmAddress | undefined) ?? undefined,
      treasuryAddress: (records[ENS_KEYS.treasury] as EvmAddress | undefined) ?? undefined,
      serviceEndpoint: records[ENS_KEYS.agentEndpointWeb] ?? undefined,
      credentialVersion: credentialVersionRaw != null ? Number(credentialVersionRaw) : undefined,
      network: "hedera-testnet",
    },
  };
}

export async function discoverService(ensName: string) {
  const resolved = await resolveIdentity(ensName);
  const endpoint = resolved.records[ENS_KEYS.agentEndpointWeb];
  if (!endpoint) throw new Error(`${ensName} has no ${ENS_KEYS.agentEndpointWeb} record`);
  const res = await fetch(endpoint, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`manifest fetch failed for ${endpoint}: HTTP ${res.status}`);
  const manifest = ServiceManifest.parse(await res.json());
  return { resolved, manifest };
}

export async function setExecutionRecords(
  ensName: string,
  update: ExecutionRecordUpdate,
): Promise<TxRef> {
  const client = sepoliaPublicClient();
  const name = normalize(ensName);
  const resolver = await getEnsResolver(client, { name });
  if (!resolver || isAddressEqual(resolver, zeroAddress)) {
    throw new Error(`no resolver set for ${name}`);
  }

  const calls: `0x${string}`[] = [
    encodeSetText(name, ENS_KEYS.executionAccount, getAddress(update.executionAccount)),
    encodeSetText(name, ENS_KEYS.credentialVersion, String(update.credentialVersion)),
    // keep the Hedera coinType address record in sync with the current executor
    encodeSetAddress(name, HEDERA_TESTNET_COIN_TYPE, getAddress(update.executionAccount)),
  ];
  // continuum.treasury is NOT written here: it belongs to the agent's own controller, and the
  // operator's delegation (OPERATOR_DELEGATED_KEYS) does not cover it, so the resolver would revert.
  if (update.attestationRef) calls.push(encodeSetText(name, ENS_KEYS.attestation, update.attestationRef));
  if (update.status) calls.push(encodeSetText(name, ENS_KEYS.securityStatus, update.status));

  const { account, client: wallet } = walletFromEnv("CONTINUUM_ENS_OPERATOR_PK");
  const hash = await wallet.sendTransaction({
    account,
    to: resolver,
    data: encodeMulticall(calls),
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  return {
    network: "sepolia",
    id: hash,
    url: sepoliaTxUrl(hash),
    status: receipt.status === "success" ? "success" : "reverted",
    description: `ENS execution records updated on ${name}`,
  };
}

export async function verifyContinuity(
  ensName: string,
  expected: { executionAccount: EvmAddress; credentialVersion: number; identityController?: EvmAddress },
) {
  const resolved = await resolveIdentity(ensName);
  const checks: { name: string; passed: boolean; detail: string }[] = [];

  const resolves = resolved.resolver != null;
  checks.push({
    name: "name-resolves",
    passed: resolves,
    detail: resolves ? `${ensName} resolves via ${resolved.resolver}` : `${ensName} has no resolver`,
  });

  const ownerOk =
    expected.identityController == null
      ? resolved.owner != null
      : resolved.owner != null && isAddressEqual(resolved.owner as Address, expected.identityController as Address);
  checks.push({
    name: "owner-unchanged",
    passed: ownerOk,
    detail: expected.identityController
      ? `owner ${resolved.owner ?? "none"} vs expected ${expected.identityController}`
      : `owner ${resolved.owner ?? "none"}`,
  });

  const exec = resolved.records[ENS_KEYS.executionAccount];
  const execOk = !!exec && isAddressEqual(exec as Address, expected.executionAccount as Address);
  checks.push({
    name: "execution-record-matches",
    passed: execOk,
    detail: `${ENS_KEYS.executionAccount} = ${exec ?? "unset"} vs expected ${expected.executionAccount}`,
  });

  const version = resolved.records[ENS_KEYS.credentialVersion];
  const versionOk = version != null && Number(version) === expected.credentialVersion;
  checks.push({
    name: "credential-version-matches",
    passed: versionOk,
    detail: `${ENS_KEYS.credentialVersion} = ${version ?? "unset"} vs expected ${expected.credentialVersion}`,
  });

  return { verified: checks.every((c) => c.passed), checks, resolved };
}

export const identity: IdentityService = {
  resolve: resolveIdentity,
  discoverService,
  setExecutionRecords,
  verifyContinuity,
};
