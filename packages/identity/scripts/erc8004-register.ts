/**
 * ENSIP-25: register both agents in the canonical ERC-8004 IdentityRegistry on Sepolia
 * (same CREATE2 address as Hedera testnet: 0x8004A818BFB912233c491871b3d84c89A494BD9e)
 * and link each ENS name to its agentId via
 * `agent-registration[<erc7930 registry>][<agentId>] = 1`.
 *
 * Idempotent. A previously written companion record that points at a different registry
 * is ignored; the canonical agent id is rediscovered from this name's ENSIP-25 key, or
 * a fresh registration is minted (empty URI, then setAgentURI with the real agentId).
 *
 * Usage: CONTINUUM_OWNER_ENV=1 pnpm exec tsx packages/identity/scripts/erc8004-register.ts
 */
import { encodeFunctionData, parseAbi, type Account, type Address, type Hex } from "viem";
import { getEnsResolver, normalize } from "viem/ens";
import { ENSIP26, ENS_KEYS, env, sepoliaTxUrl } from "@continuum/shared";
import {
  ENSV2_SEPOLIA,
  encodeMulticall,
  encodeSetText,
  ensKeys,
  erc7930Eip155,
  readText,
  sepoliaPublicClient,
  type Wallet,
} from "../src/index.ts";

/** ERC-7201 namespaced storage slot of IdentityRegistryUpgradeable._lastId. */
const LAST_ID_SLOT = "0xa040f782729de4970518741823ec1276cbcd41a0c7493f62d173341566a04e00" as Hex;

const REGISTRY = ENSV2_SEPOLIA.erc8004IdentityRegistry;
const registryAbi = parseAbi([
  "function register() returns (uint256 agentId)",
  "function register(string agentURI) returns (uint256 agentId)",
  "function setAgentURI(uint256 agentId, string newURI)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function tokenURI(uint256 tokenId) view returns (string)",
]);

/** ERC-7930 interop address of the Sepolia registry, lowercased for the ENSIP-25 key. */
const REGISTRY_7930 = erc7930Eip155(11155111, REGISTRY).toLowerCase();

function registrationUri(opts: {
  name: string;
  description: string;
  endpoint: string;
  agentId: bigint;
}): string {
  const doc = {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: opts.name,
    description: opts.description,
    services: [
      { name: "web", endpoint: opts.endpoint },
      { name: "ENS", endpoint: opts.name, version: "v1" },
    ],
    registrations: [
      {
        agentId: Number(opts.agentId),
        agentRegistry: `eip155:11155111:${REGISTRY}`,
      },
    ],
    active: true,
    ens: opts.name,
    updatedAt: Math.floor(Date.now() / 1000),
  };
  return `data:application/json;base64,${Buffer.from(JSON.stringify(doc)).toString("base64")}`;
}

async function findLinkedAgentId(ensName: string, owner: Address): Promise<bigint | null> {
  const client = sepoliaPublicClient();
  const companion = await readText(client, ensName, ENS_KEYS.erc8004AgentId).catch(() => null);
  const candidates = new Set<string>();
  if (companion && /^\d+$/.test(companion)) candidates.add(companion);
  // A handful of ids around the current counter, in case the companion record names a
  // different registry's id (it did, before the canonical registry was used).
  const lastId = await client.getStorageAt({ address: REGISTRY, slot: LAST_ID_SLOT });
  const tip = lastId ? BigInt(lastId) : 0n;
  for (let id = tip > 40n ? tip - 40n : 0n; id < tip + 2n; id++) candidates.add(id.toString());

  for (const id of candidates) {
    const key = ENSIP26.agentRegistration(REGISTRY_7930, id);
    const linked = await readText(client, ensName, key).catch(() => null);
    if (!linked) continue;
    const current = await client
      .readContract({ address: REGISTRY, abi: registryAbi, functionName: "ownerOf", args: [BigInt(id)] })
      .catch(() => null);
    if (current && current.toLowerCase() === owner.toLowerCase()) return BigInt(id);
  }
  return null;
}

async function registerAgent(opts: {
  ensName: string;
  description: string;
  endpoint: string;
  controller: Wallet & { account: Account };
}): Promise<bigint> {
  const client = sepoliaPublicClient();
  const { ensName, controller } = opts;
  const resolver = await getEnsResolver(client, { name: normalize(ensName) });
  if (!resolver) throw new Error(`no resolver for ${ensName}; run setup.ts first`);
  const owner = controller.account.address;

  let agentId = await findLinkedAgentId(ensName, owner);
  if (agentId == null) {
    // register() mints with an empty URI. The file is written after, so it can name the real id.
    const data = encodeFunctionData({ abi: registryAbi, functionName: "register" });
    const hash = await controller.client.sendTransaction({
      account: controller.account as never,
      chain: undefined,
      to: REGISTRY,
      data,
    });
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`register reverted: ${hash}`);
    const transfer = receipt.logs.find(
      (l) => l.address.toLowerCase() === REGISTRY.toLowerCase() && l.topics.length === 4,
    );
    if (!transfer?.topics[3]) throw new Error("no Transfer event in register receipt");
    agentId = BigInt(transfer.topics[3]);
    console.log(`${ensName}: ERC-8004 agentId ${agentId} -> ${sepoliaTxUrl(hash)}`);
  } else {
    console.log(`${ensName}: already linked to ERC-8004 agentId ${agentId}`);
  }

  const wantUri = registrationUri({
    name: ensName,
    description: opts.description,
    endpoint: opts.endpoint,
    agentId,
  });
  const currentUri = await client
    .readContract({ address: REGISTRY, abi: registryAbi, functionName: "tokenURI", args: [agentId] })
    .catch(() => "");
  if (!currentUri.includes(`"agentId":${agentId}`) || !currentUri.includes(ensName)) {
    const uriData = encodeFunctionData({
      abi: registryAbi,
      functionName: "setAgentURI",
      args: [agentId, wantUri],
    });
    const uriHash = await controller.client.sendTransaction({
      account: controller.account as never,
      chain: undefined,
      to: REGISTRY,
      data: uriData,
    });
    const uriReceipt = await client.waitForTransactionReceipt({ hash: uriHash });
    if (uriReceipt.status !== "success") throw new Error(`setAgentURI reverted: ${uriHash}`);
    console.log(`${ensName}: token URI set -> ${sepoliaTxUrl(uriHash)}`);
  } else {
    console.log(`${ensName}: token URI already names agentId ${agentId}`);
  }

  const linkKey = ENSIP26.agentRegistration(REGISTRY_7930, agentId.toString());
  const [currentLink, currentId] = await Promise.all([
    readText(client, ensName, linkKey).catch(() => null),
    readText(client, ensName, ENS_KEYS.erc8004AgentId).catch(() => null),
  ]);
  const calls: Hex[] = [];
  if (currentLink !== "1") calls.push(encodeSetText(ensName, linkKey, "1"));
  if (currentId !== agentId.toString()) calls.push(encodeSetText(ensName, ENS_KEYS.erc8004AgentId, agentId.toString()));
  if (calls.length === 0) {
    console.log(`${ensName}: ${linkKey} already set`);
    return agentId;
  }
  const hash = await controller.client.sendTransaction({
    account: controller.account as never,
    chain: undefined,
    to: resolver,
    data: encodeMulticall(calls),
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`ENSIP-25 record write reverted: ${hash}`);
  console.log(`${ensName}: ${linkKey} = 1 -> ${sepoliaTxUrl(hash)}`);
  return agentId;
}

async function main() {
  const apiBase = env.publicApiBase();
  const continuumName = env.req("CONTINUUM_ENS_NAME");
  const atlasName = env.req("ATLAS_ENS_NAME");
  await registerAgent({
    ensName: continuumName,
    description:
      "Continuum: autonomous security agent for AI agents. x402-paid security assessments, recovery exercises and attestations on Hedera testnet.",
    endpoint: `${apiBase}/api/services`,
    controller: ensKeys.continuumController() as Wallet & { account: Account },
  });
  await registerAgent({
    ensName: atlasName,
    description: "Atlas: autonomous customer agent protected by Continuum.",
    endpoint: `${apiBase}/api/agents/atlas`,
    controller: ensKeys.atlasController() as Wallet & { account: Account },
  });
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
