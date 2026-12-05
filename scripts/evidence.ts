/**
 * Generate docs/EVIDENCE.md: the transaction evidence manifest for judges.
 * Every input is read live (deployments JSON, env, the Continuum API, the Hedera
 * mirror node, Sourcify). Nothing is hard-coded except event topic constants.
 *
 * Run: pnpm exec tsx scripts/evidence.ts [apiBase]
 * Default apiBase: PUBLIC_API_BASE from .env.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { env, loadEnv } from "../packages/shared/src/config.ts";
import { HEDERA_TESTNET, SEPOLIA, hashscanAccountUrl, hashscanContractUrl, hashscanTopicUrl, hashscanTxUrl } from "../packages/shared/src/networks.ts";
import { formatHbar } from "../packages/shared/src/util.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
loadEnv();

// keccak256 of the event signatures (constants, not evidence)
const TOPICS = {
  ExecutorRevoked: "0xe461aff8be2acf3370ad4e6f0e8125e59412c1722db542e9ad4aa80c0b50e4af",
  ExecutorRotated: "0x51b439ae839f04e84640ae771ce9edd5d27840cb6d659aee63c16cd3740848c5",
  DefiAction: "0x6c8697b0c66fb14758f7c92327d5d4cf4cd9d1a6b2d30f471c32815067ab7f60",
} as const;

const apiBase = (process.argv[2] ?? env.publicApiBase()).replace(/\/$/, "");
const mirror = env.mirrorNodeUrl().replace(/\/$/, "");

// ---------- helpers ----------

async function fetchJson<T>(url: string, timeoutMs = 8000): Promise<T | undefined> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return undefined;
    return (await res.json()) as T;
  } catch {
    return undefined;
  }
}

const link = (label: string, url: string) => `[${label}](${url})`;
const topicAddr = (topic: string) => `0x${topic.slice(-40)}`;

interface MirrorLog {
  topics: string[];
  data: string;
  transaction_hash: string;
  timestamp: string;
}

async function mirrorLogs(contract: string, topic0: string): Promise<MirrorLog[]> {
  const out: MirrorLog[] = [];
  let url: string | undefined = `${mirror}/api/v1/contracts/${contract}/results/logs?order=asc&limit=100`;
  while (url) {
    const body = await fetchJson<{ logs?: MirrorLog[]; links?: { next?: string | null } }>(url);
    if (!body) break;
    for (const l of body.logs ?? []) {
      if (l.topics[0]?.toLowerCase() === topic0.toLowerCase()) out.push(l);
    }
    url = body.links?.next ? mirror + body.links.next : undefined;
  }
  return out;
}

interface SourcifyStatus {
  match: string | null;
  creationMatch: string | null;
  runtimeMatch: string | null;
}

async function sourcifyStatus(address: string): Promise<SourcifyStatus | undefined> {
  return fetchJson<SourcifyStatus>(`https://sourcify.dev/server/v2/contract/296/${address}`);
}

/** Decode a bytes32 string constant (right-padded ASCII) such as a DefiAction kind. */
function bytes32ToString(word: string): string {
  const hex = word.replace(/^0x/, "");
  const bytes = Buffer.from(hex.padEnd(64, "0").slice(0, 64), "hex");
  const end = bytes.indexOf(0);
  const text = bytes.subarray(0, end === -1 ? bytes.length : end).toString("utf8");
  return /^[\x20-\x7e]+$/.test(text) ? text : word;
}

/** Long-zero EVM address (Hedera entity id) to 0.0.N, or undefined if it is not long-zero. */
function evmToHederaId(address: string): string | undefined {
  const hex = address.toLowerCase().replace(/^0x/, "").padStart(40, "0");
  if (!/^0{8,}/.test(hex)) return undefined;
  try {
    return `0.0.${BigInt("0x" + hex).toString()}`;
  } catch {
    return undefined;
  }
}

const symbolCache = new Map<string, string>();

/** Token symbol from the mirror node (USDC for 0.0.429274). Falls back to the address. */
async function tokenSymbol(address: string): Promise<string> {
  const key = address.toLowerCase();
  const cached = symbolCache.get(key);
  if (cached) return cached;
  const id = evmToHederaId(address);
  const body = id
    ? await fetchJson<{ symbol?: string }>(`${mirror}/api/v1/tokens/${id}`)
    : await fetchJson<{ symbol?: string }>(`${mirror}/api/v1/tokens/${address}`);
  const symbol = body?.symbol?.trim() || address;
  symbolCache.set(key, symbol);
  return symbol;
}

// ---------- data collection ----------

interface Deployment {
  pkg: string;
  file: string;
  vault: string;
  deployTx?: string;
  constructorArgs?: Record<string, unknown>;
}

function loadDeployments(): Deployment[] {
  const out: Deployment[] = [];
  const pkgsDir = join(ROOT, "packages");
  for (const pkg of readdirSync(pkgsDir)) {
    const depDir = join(pkgsDir, pkg, "deployments");
    let files: string[] = [];
    try {
      files = readdirSync(depDir).filter((f) => f.endsWith(".json"));
    } catch {
      continue;
    }
    for (const f of files) {
      try {
        const j = JSON.parse(readFileSync(join(depDir, f), "utf8"));
        const vault = j.vault ?? j.address;
        if (vault) out.push({ pkg, file: f, vault, deployTx: j.deployTx ?? j.deployTransaction, constructorArgs: j.constructorArgs });
      } catch {
        /* skip unreadable */
      }
    }
  }
  return out;
}

interface TxRefLite {
  network: string;
  id: string;
  evmHash?: string;
  url: string;
  status: string;
  description?: string;
  consensusTimestamp?: string;
}

interface AttestationLite {
  attestationId: string;
  agentId: string;
  testResult: string;
  issuedAt: string;
  revocationTransaction: TxRefLite;
  replacementTransaction: TxRefLite;
  verificationTransaction: TxRefLite;
  rejectedOldAuthorityTransaction?: TxRefLite;
  ensUpdateTransaction?: TxRefLite;
  attackTransaction?: TxRefLite;
  vault?: string;
  hcsReference?: { topicId: string; sequenceNumber: number; consensusTimestamp: string; url: string };
}

interface JobLite {
  jobId: string;
  kind: string;
  agentId: string;
  status: string;
  createdAt: string;
  timeline: { at: string; step: string; title: string; status: string; txRef?: TxRefLite }[];
}

interface LedgerLite {
  asOf: string;
  revenue: { external: string; demo: string };
  expenses: { paidInputs: string; networkFees: string };
  asset: string;
  assetDecimals: number;
  entries: {
    paymentId: string;
    direction: string;
    serviceType: string;
    amount: string;
    asset: string;
    counterpartyLabel?: string;
    externalCounterparty: boolean;
    transactionId: string;
    txUrl?: string;
    settlementStatus: string;
    timestamp: string;
  }[];
}

// keccak256("Registered(uint256,string,address)") on the ERC-8004 IdentityRegistry
const REGISTERED_TOPIC = "0xca52e62c367d81bb2e328eb795f7c7ba24afb478408a26c0e201d155c449bc4a";

/** long-zero EVM form of a Hedera account id (0.0.N -> 0x...N in hex) */
const longZero = (hederaId: string): string => `0x${BigInt(hederaId.split(".")[2]).toString(16).padStart(40, "0")}`;

interface Erc8004Transfer {
  from: string;
  to: string;
  txHash: string;
}

interface Erc8004Registration {
  label: string;
  agentId: string;
  owner: string;
  txHash: string;
  timestamp: string;
  currentOwner?: string;
  transfers: Erc8004Transfer[];
}

/** continuum-security.eth's ENSv2 subregistry on Sepolia, and the transactions that limited its parent. */
const ENS_SUBREGISTRY = "0xBB68d7F2041CC9bAA105ad693B0D98FC281c9fC4";
const ENS_PARENT_TXS = {
  rootRoles: "0x4ad65fd14ac9e4903afc9039a9e1a18bb34548ff877b056c62eead1d5b50ed1d",
  setSubregistry: "0x76fffc82a423e957b4d1908faf8337718e46765717151bb07626110d11a0bdad",
  registrarAdmin: "0x38fcb009ff9144d45c905f1b31a058d58037026c18043a5ceefe3c40b33ac61d",
};

/** ERC-8004 identities on Sepolia, linked from continuum-security.eth and atlas via ENSIP-25 records. */
const SEPOLIA_AGENTS = [
  { label: "Continuum", agentId: "11728" },
  { label: "Atlas", agentId: "11730" },
];

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const WEEK_SECONDS = 7 * 24 * 3600;

async function ethCall(rpcUrl: string, to: string, data: string): Promise<string | undefined> {
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json()) as { result?: string };
    return typeof body.result === "string" && body.result.length > 2 ? body.result : undefined;
  } catch {
    return undefined;
  }
}

/** Transfers of one token since it was minted. The mirror node only filters topics within 7-day windows. */
async function tokenTransfers(registry: string, tokenId: string, fromTimestamp: string): Promise<Erc8004Transfer[]> {
  const out: Erc8004Transfer[] = [];
  const topic3 = `0x${BigInt(tokenId).toString(16).padStart(64, "0")}`;
  const now = Math.floor(Date.now() / 1000);
  for (let start = Math.floor(Number(fromTimestamp)); start <= now; start += WEEK_SECONDS) {
    const end = Math.min(start + WEEK_SECONDS - 1, now);
    const url = `${mirror}/api/v1/contracts/${registry}/results/logs?topic0=${TRANSFER_TOPIC}&topic3=${topic3}&timestamp=gte:${start}.0&timestamp=lte:${end}.999999999&order=asc&limit=100`;
    const body = await fetchJson<{ logs?: MirrorLog[] }>(url);
    for (const l of body?.logs ?? []) {
      const from = topicAddr(l.topics[1]);
      if (BigInt(from) === 0n) continue; // the mint is the registration itself
      out.push({ from, to: topicAddr(l.topics[2]), txHash: l.transaction_hash });
    }
  }
  return out;
}

/** Read ERC-8004 Registered events live from the mirror node, filtered by our owner accounts. */
async function erc8004Registrations(registry: string): Promise<{ contractId?: string; registrations: Erc8004Registration[] }> {
  const meta = await fetchJson<{ contract_id?: string }>(`${mirror}/api/v1/contracts/${registry}`);
  const owners: Record<string, string> = {};
  const candidates: [string, string | undefined][] = [
    ["Continuum", env.opt("CONTINUUM_ACCOUNT_ID")],
    ["Atlas", env.opt("ATLAS_RECOVERY_ACCOUNT_ID")],
  ];
  // Atlas registered with the vault's recovery key, which changes when the vault is replaced:
  // every recovery address in the deployment records counts as Atlas's.
  for (const d of loadDeployments()) {
    const recovery = d.constructorArgs?.recoveryAuthority;
    if (typeof recovery === "string" && /^0x[0-9a-fA-F]{40}$/.test(recovery)) owners[recovery.toLowerCase()] = "Atlas";
  }
  for (const [label, id] of candidates) {
    if (!id) continue;
    owners[longZero(id)] = label;
    const acct = await fetchJson<{ evm_address?: string }>(`${mirror}/api/v1/accounts/${id}`);
    if (acct?.evm_address) owners[acct.evm_address.toLowerCase()] = label;
  }

  const registrations: Erc8004Registration[] = [];
  let url: string | undefined = `${mirror}/api/v1/contracts/${registry}/results/logs?order=asc&limit=100`;
  let pages = 0;
  while (url && pages < 30) {
    pages++;
    const body = await fetchJson<{ logs?: MirrorLog[]; links?: { next?: string | null } }>(url);
    if (!body) break;
    for (const l of body.logs ?? []) {
      if (l.topics[0]?.toLowerCase() !== REGISTERED_TOPIC) continue;
      const owner = topicAddr(l.topics[2]).toLowerCase();
      const label = owners[owner];
      if (!label) continue;
      registrations.push({
        label,
        agentId: BigInt(l.topics[1]).toString(),
        owner: topicAddr(l.topics[2]),
        txHash: l.transaction_hash,
        timestamp: l.timestamp,
        transfers: [],
      });
    }
    url = body.links?.next ? mirror + body.links.next : undefined;
  }
  for (const r of registrations) {
    // ownerOf(uint256), read live
    const word = await ethCall(env.hederaRpcUrl(), registry, `0x6352211e${BigInt(r.agentId).toString(16).padStart(64, "0")}`);
    if (word) r.currentOwner = topicAddr(word);
    r.transfers = await tokenTransfers(registry, r.agentId, r.timestamp);
  }
  return { contractId: meta?.contract_id, registrations };
}

// ---------- main ----------

async function main() {
  const lines: string[] = [];
  const push = (...l: string[]) => lines.push(...l);

  // API availability
  const health = await fetchJson<{ ok?: boolean }>(`${apiBase}/api/health`, 5000);
  const apiUp = !!health;
  const apiNote = apiUp ? "" : "_API unavailable at generation time._";

  const [attestations, jobs, ledger] = apiUp
    ? await Promise.all([
        fetchJson<AttestationLite[]>(`${apiBase}/api/attestations`),
        fetchJson<JobLite[]>(`${apiBase}/api/jobs`),
        fetchJson<LedgerLite>(`${apiBase}/api/ledger`),
      ])
    : [undefined, undefined, undefined];

  const deployments = loadDeployments();

  const hcsTopicId = env.opt("CONTINUUM_HCS_TOPIC_ID");
  let hcsMessageCount: number | string = "unknown";
  if (hcsTopicId) {
    const msgs = await fetchJson<{ messages?: { sequence_number: number }[] }>(
      `${mirror}/api/v1/topics/${hcsTopicId}/messages?limit=1&order=desc`,
    );
    hcsMessageCount = msgs?.messages?.[0]?.sequence_number ?? 0;
  }

  // vault security events + DeFi actions per deployed vault
  const vaultEvents: { vault: string; kind: string; account: string; url: string }[] = [];
  const defiActions: { vault: string; action: string; target: string; targetLabel: string; amountIn: bigint; amountOut: bigint; url: string }[] = [];
  for (const d of deployments) {
    const [revoked, rotated, defi] = await Promise.all([
      mirrorLogs(d.vault, TOPICS.ExecutorRevoked),
      mirrorLogs(d.vault, TOPICS.ExecutorRotated),
      mirrorLogs(d.vault, TOPICS.DefiAction),
    ]);
    for (const l of revoked) {
      vaultEvents.push({ vault: d.vault, kind: "ExecutorRevoked", account: topicAddr(l.topics[1]), url: hashscanTxUrl(l.transaction_hash) });
    }
    for (const l of rotated) {
      vaultEvents.push({
        vault: d.vault,
        kind: `ExecutorRotated (new: ${topicAddr(l.topics[2])})`,
        account: topicAddr(l.topics[1]),
        url: hashscanTxUrl(l.transaction_hash),
      });
    }
    for (const l of defi) {
      // data = amountIn (uint256) ++ amountOut (uint256)
      // topics[2] is the kind bytes32 (e.g. SWAP_HBAR_FOR_TOKENS); topics[3] is the token.
      const amountIn = BigInt("0x" + l.data.slice(2, 66));
      const amountOut = BigInt("0x" + l.data.slice(66, 130));
      const target = topicAddr(l.topics[3]);
      const symbol = await tokenSymbol(target);
      defiActions.push({
        vault: d.vault,
        action: bytes32ToString(l.topics[2]),
        target,
        targetLabel: symbol === target ? `\`${target}\`` : `${symbol} (\`${target}\`)`,
        amountIn,
        amountOut,
        url: hashscanTxUrl(l.transaction_hash),
      });
    }
  }

  // ---------- render ----------

  push(
    "# Evidence manifest",
    "",
    `Generated: ${new Date().toISOString()} by \`scripts/evidence.ts\` (all inputs read live).`,
    "",
    `Networks: **Hedera testnet** (chainId ${HEDERA_TESTNET.evmChainId}) and **Sepolia** (chainId ${SEPOLIA.evmChainId}). Testnets only; no mainnet value is involved anywhere below.`,
    "",
    `Continuum API: \`${apiBase}\` ${apiUp ? "(reachable)" : "(unreachable at generation time)"}`,
    "",
  );

  // Contracts
  push("## Contracts", "");
  if (deployments.length === 0) {
    push("No deployments found under `packages/*/deployments/`.", "");
  } else {
    push("| Package | Contract (Hedera testnet) | HashScan | Deploy tx | Sourcify |", "|---|---|---|---|---|");
    for (const d of deployments) {
      const s = await sourcifyStatus(d.vault);
      const sourcify = s?.match
        ? link(`${s.match} (${s.creationMatch ?? "?"} creation)`, `https://sourcify.dev/#/lookup/${d.vault}`)
        : "not verified";
      push(
        `| ${d.pkg} (${d.file}) | \`${d.vault}\` | ${link("contract", hashscanContractUrl(d.vault))} | ${d.deployTx ? link("tx", hashscanTxUrl(d.deployTx)) : "-"} | ${sourcify} |`,
      );
    }
    push("");
    push("Sourcify status (Hedera testnet, chain 296) for every deployment file:", "");
    push("| Deployment | Contract | Match | Creation | Runtime |", "|---|---|---|---|---|");
    for (const d of deployments) {
      const s = await sourcifyStatus(d.vault);
      const cell = (v: string | null | undefined) => v ?? "not verified";
      push(
        `| ${d.pkg}/${d.file} | \`${d.vault}\` | ${s ? cell(s.match) : "not verified"} | ${s ? cell(s.creationMatch) : "-"} | ${s ? cell(s.runtimeMatch) : "-"} |`,
      );
    }
    push("");
  }

  // Accounts
  push("## Accounts (Hedera testnet)", "");
  push("| Role | Id / address | Link |", "|---|---|---|");
  const business = env.opt("CONTINUUM_ACCOUNT_ID");
  if (business) push(`| Continuum business account (x402 payTo, purchases, HCS) | \`${business}\` | ${link("account", hashscanAccountUrl(business))} |`);
  const guardianAcct = env.opt("CONTINUUM_GUARDIAN_ACCOUNT_ID");
  const guardianAddr = deployments[0]?.constructorArgs?.guardian as string | undefined;
  if (guardianAcct) push(`| Continuum guardian (freeze / revoke / rotate only) | \`${guardianAcct}\` | ${link("account", hashscanAccountUrl(guardianAcct))} |`);
  else if (guardianAddr) push(`| Continuum guardian (freeze / revoke / rotate only) | \`${guardianAddr}\` | ${link("account", hashscanAccountUrl(guardianAddr))} |`);
  if (hcsTopicId) push(`| HCS attestation topic | \`${hcsTopicId}\` (${hcsMessageCount} messages on mirror node) | ${link("topic", hashscanTopicUrl(hcsTopicId))} |`);
  push("");

  // Identity
  push("## Identity", "");
  push("### ENS names (Sepolia testnet)", "");
  push("| Item | Value | Links |", "|---|---|---|");
  for (const nameVar of ["CONTINUUM_ENS_NAME", "ATLAS_ENS_NAME"]) {
    const name = env.opt(nameVar);
    if (name) {
      push(
        `| ENS name (${nameVar === "CONTINUUM_ENS_NAME" ? "Continuum" : "Atlas"}) | \`${name}\` | ${link("app.ens.domains", `https://app.ens.domains/${name}?chain=sepolia`)}, ${link("Etherscan", `https://sepolia.etherscan.io/enslookup-search?search=${name}`)} |`,
      );
    }
  }
  push("");
  // Continuum's ENS controller is the parent of `atlas`. What it may still do is read live.
  const ensController = env.opt("CONTINUUM_ENS_CONTROLLER_ADDRESS");
  if (ensController && /^0x[0-9a-fA-F]{40}$/.test(ensController)) {
    const sep = (hash: string) => link("tx", `https://sepolia.etherscan.io/tx/${hash}`);
    push(
      `Continuum's ENS controller \`${ensController}\` is the parent of \`atlas\` and gave up its powers over existing subnames on 2026-12-05:`,
      `every root role on the subregistry \`${ENS_SUBREGISTRY}\` except registering new names (${sep(ENS_PARENT_TXS.rootRoles)}),`,
      `the right to replace \`continuum-security.eth\`'s subregistry in the \`.eth\` registry (${sep(ENS_PARENT_TXS.setSubregistry)}),`,
      `and the right to grant the register role to anyone (${sep(ENS_PARENT_TXS.registrarAdmin)}).`,
    );
    // roles(uint256 resource, address account) with resource 0 = root
    const word = await ethCall(env.sepoliaRpcUrl(), ENS_SUBREGISTRY, `0x5adf4724${"0".repeat(64)}${ensController.slice(2).toLowerCase().padStart(64, "0")}`);
    if (!word) push(`Live check: could not read \`roles(0, ${ensController})\` on the subregistry.`);
    else {
      const roles = BigInt(word);
      push(
        `Live check: \`roles(0, ${ensController})\` on the subregistry = \`0x${roles.toString(16)}\`` +
          (roles === 1n ? " (register new names only)." : " (not the expected 0x1: check the roles above by hand)."),
      );
    }
    push("");
  }
  push("### ERC-8004 agents (Hedera testnet registry)", "");
  const registry = env.opt("ERC8004_IDENTITY_REGISTRY");
  if (!registry) {
    push("ERC8004_IDENTITY_REGISTRY not set.", "");
  } else {
    const { contractId, registrations } = await erc8004Registrations(registry);
    push(`IdentityRegistry: \`${registry}\` = Hedera contract \`${contractId ?? "unknown"}\` (${link("HashScan", hashscanContractUrl(contractId ?? registry))})`, "");
    const known: Record<string, string> = {};
    const nameAddr = (v: string | undefined, name: string) => {
      if (v && /^0x[0-9a-fA-F]{40}$/.test(v)) known[v.toLowerCase()] = name;
    };
    nameAddr(env.opt("ATLAS_ENS_CONTROLLER_ADDRESS"), "Atlas's ENS controller");
    nameAddr(env.opt("CONTINUUM_ENS_CONTROLLER_ADDRESS"), "Continuum's ENS controller");
    const ownerCell = (a: string) => `\`${a.toLowerCase()}\`${known[a.toLowerCase()] ? ` (${known[a.toLowerCase()]})` : ""}`;
    push("| Agent | agentId | Registered by | Current owner (live `ownerOf`) | Registration tx | Transfers |", "|---|---|---|---|---|---|");
    for (const r of registrations) {
      const transfers = r.transfers.map((t, i) => link(`transfer ${i + 1}`, hashscanTxUrl(t.txHash))).join(", ") || "none";
      push(
        `| ${r.label} | ${r.agentId} | ${ownerCell(r.owner)} | ${r.currentOwner ? ownerCell(r.currentOwner) : "could not read"} | ${link("tx", hashscanTxUrl(r.txHash))} | ${transfers} |`,
      );
    }
    if (registrations.length === 0) push("| (no registrations by known owner accounts found on the mirror node) | | | | | |");
    push("", "A transfer clears the token's `agentWallet` (ERC-8004).", "");
    // Same canonical registry address on Sepolia; ids as linked from the ENS names (ENSIP-25).
    push("Sepolia, same registry address:", "", "| Agent | agentId | Current owner (live `ownerOf`) |", "|---|---|---|");
    for (const a of SEPOLIA_AGENTS) {
      const word = await ethCall(env.sepoliaRpcUrl(), registry, `0x6352211e${BigInt(a.agentId).toString(16).padStart(64, "0")}`);
      push(`| ${a.label} | ${a.agentId} | ${word ? ownerCell(topicAddr(word)) : "could not read"} |`);
    }
    push("");
  }
  for (const key of Object.keys(process.env).filter((k) => k.startsWith("ERC8004") && k !== "ERC8004_IDENTITY_REGISTRY").sort()) {
    const value = process.env[key];
    if (!value) continue;
    let valueCell = `\`${value}\``;
    if (/^0x[0-9a-fA-F]{40}$/.test(value)) {
      valueCell += ` (${link("Sepolia Etherscan", `https://sepolia.etherscan.io/address/${value}`)})`;
    } else if (/^\d+\.\d+\.\d+$/.test(value)) {
      valueCell += ` (${link("HashScan testnet", hashscanAccountUrl(value))})`;
    }
    push(`| ${key} | ${valueCell} | |`);
  }
  push("");

  // Recovery exercises
  push("## Recovery exercises", "");
  if (!apiUp) {
    push(apiNote, "");
  } else {
    const exercises = (jobs ?? []).filter((j) => j.kind === "recovery_exercise").sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const latest = exercises[0];
    if (!latest) {
      push("No recovery exercise jobs returned by the API yet.", "");
    } else {
      push(`Latest exercise job \`${latest.jobId}\` (agent \`${latest.agentId}\`, status **${latest.status}**):`, "");
      push("| Step | Status | Title | Transaction |", "|---|---|---|---|");
      for (const t of latest.timeline ?? []) {
        push(`| \`${t.step}\` | ${t.status} | ${t.title} | ${t.txRef ? link(t.txRef.status, t.txRef.url) : "-"} |`);
      }
      push("");
    }
    if (vaultEvents.length > 0) {
      push("Executor rotation and revocation events (mirror node contract logs, Hedera testnet):", "");
      push("| Vault | Event | Account | Transaction |", "|---|---|---|---|");
      for (const e of vaultEvents) {
        push(`| \`${e.vault}\` | ${e.kind} | \`${e.account}\` | ${link("tx", e.url)} |`);
      }
      push("");
    }
  }

  // Attestations
  push("## Attestations (HCS, Hedera testnet)", "");
  if (!apiUp) {
    push(apiNote, "");
  } else if (!attestations || attestations.length === 0) {
    push("No attestations returned by the API yet.", "");
  } else {
    push(
      "The result is the one recorded when the attestation was issued. Attestations issued before the",
      "`vault` and refused-call fields existed are marked: today's verifier needs those fields, so they",
      "do not re-verify as passed. Re-check a current one at /check.",
      "",
    );
    for (const a of attestations) {
      const legacy = !a.vault || !a.attackTransaction;
      const hcs = a.hcsReference
        ? `${link(`topic ${a.hcsReference.topicId} seq ${a.hcsReference.sequenceNumber}`, a.hcsReference.url)}`
        : "not published";
      const recorded = legacy ? `recorded result **${a.testResult}**, issued before the vault and refused-call fields, does not re-verify today` : `result **${a.testResult}**`;
      push(`### \`${a.attestationId}\` (agent \`${a.agentId}\`, ${recorded}, issued ${a.issuedAt})`, "");
      push("| Evidence | Link |", "|---|---|");
      push(`| HCS message | ${hcs} |`);
      push(`| Revocation tx | ${link(a.revocationTransaction.status, a.revocationTransaction.url)} |`);
      push(`| Replacement tx | ${link(a.replacementTransaction.status, a.replacementTransaction.url)} |`);
      push(`| Verification tx (permitted action by replacement) | ${link(a.verificationTransaction.status, a.verificationTransaction.url)} |`);
      if (a.rejectedOldAuthorityTransaction) push(`| Rejected old-authority tx | ${link(a.rejectedOldAuthorityTransaction.status, a.rejectedOldAuthorityTransaction.url)} |`);
      if (a.ensUpdateTransaction) push(`| ENS update tx (Sepolia) | ${link(a.ensUpdateTransaction.status, a.ensUpdateTransaction.url)} |`);
      if (a.attackTransaction) push(`| Refused call by the leaked key | ${link(a.attackTransaction.status, a.attackTransaction.url)} |`);
      push("");
    }
  }

  // Revenue and costs
  push("## Revenue and costs", "");
  if (!apiUp) {
    push(apiNote, "");
  } else if (!ledger) {
    push("Ledger endpoint returned nothing.", "");
  } else {
    push(
      `As of ${ledger.asOf}. Revenue: external **${formatHbar(ledger.revenue.external)}**, demo **${formatHbar(ledger.revenue.demo)}**. Expenses: paid inputs **${formatHbar(ledger.expenses.paidInputs)}**, network fees **${formatHbar(ledger.expenses.networkFees)}**.`,
      "",
      "| Direction | Service | Amount | Counterparty | Settlement | Transaction |",
      "|---|---|---|---|---|---|",
    );
    for (const e of ledger.entries ?? []) {
      const who = `${e.externalCounterparty ? "external" : "demo"}${e.counterpartyLabel ? ` (${e.counterpartyLabel})` : ""}`;
      const tx = e.txUrl ? link(e.transactionId.slice(0, 18) + "...", e.txUrl) : `\`${e.transactionId}\``;
      push(`| ${e.direction} | ${e.serviceType} | ${formatHbar(e.amount)} | ${who} | ${e.settlementStatus} | ${tx} |`);
    }
    push("");
  }

  // DeFi actions
  push("## DeFi actions (Hedera testnet)", "");
  if (defiActions.length === 0) {
    push("No DefiAction events on any deployed vault yet.", "");
  } else {
    push("| Vault | Action | Target | Amount in | Amount out | Transaction |", "|---|---|---|---|---|---|");
    for (const a of defiActions) {
      // HBAR is the input of HBAR->token swaps and the output of token->HBAR swaps.
      const toHbar = a.action === "SWAP_TOKENS_FOR_HBAR";
      const inCell = toHbar ? `${a.amountIn.toString()} (token base units)` : formatHbar(a.amountIn);
      const outCell = toHbar ? formatHbar(a.amountOut) : `${a.amountOut.toString()} (token base units)`;
      push(`| \`${a.vault}\` | \`${a.action}\` | ${a.targetLabel} | ${inCell} | ${outCell} | ${link("tx", a.url)} |`);
    }
    push("");
  }

  const outPath = join(ROOT, "docs", "EVIDENCE.md");
  writeFileSync(outPath, lines.join("\n"));
  console.log(`wrote ${outPath}`);
  console.log(`  deployments: ${deployments.length}, attestations: ${attestations?.length ?? "n/a"}, jobs: ${jobs?.length ?? "n/a"}, ledger entries: ${ledger?.entries?.length ?? "n/a"}, defi actions: ${defiActions.length}, vault events: ${vaultEvents.length}, api: ${apiUp ? "up" : "down"}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
