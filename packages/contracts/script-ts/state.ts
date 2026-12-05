/**
 * Print the full human-readable state of any ContinuumVault deployment.
 * Roles, credential version, freeze status + attribution, limits, spend today,
 * balance, allowlist, and every revoked executor reconstructed from
 * ExecutorRevoked / ExecutorRotated events via the mirror node.
 *
 * Run: pnpm --filter @continuum/contracts exec tsx script-ts/state.ts [vaultAddress]
 */
import { createPublicClient, http, toEventSelector, type Address } from "viem";
import { hederaTestnet } from "viem/chains";
import { env, formatHbar, hashscanTxUrl, type EvmAddress } from "@continuum/shared";
import { readVaultState, vaultAbi } from "../ts/index.ts";

interface MirrorLog {
  topics: string[];
  transaction_hash: string;
  timestamp: string;
}

/** Fetch all logs for the contract (mirror requires a timestamp range for topic
 * queries, so we page everything and filter by topic locally). */
async function fetchLogs(vault: string, topic0: string): Promise<MirrorLog[]> {
  const base = env.mirrorNodeUrl().replace(/\/$/, "");
  const out: MirrorLog[] = [];
  let url: string | null = `${base}/api/v1/contracts/${vault}/results/logs?order=asc&limit=100`;
  while (url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`mirror logs query failed: ${res.status}`);
    const body = (await res.json()) as { logs?: MirrorLog[]; links?: { next?: string | null } };
    for (const l of body.logs ?? []) {
      if (l.topics[0]?.toLowerCase() === topic0.toLowerCase()) out.push(l);
    }
    url = body.links?.next ? base + body.links.next : null;
  }
  return out;
}

const topicAddress = (topic: string): Address => `0x${topic.slice(-40)}` as Address;

async function main() {
  const vault = (process.argv[2] ?? env.req("ATLAS_VAULT_ADDRESS")) as EvmAddress;
  const client = createPublicClient({ chain: hederaTestnet, transport: http(env.hederaRpcUrl()) });

  const state = await readVaultState(vault);

  // frozenByRecovery only exists on vaults deployed after the freeze-attribution fix
  let frozenByRecovery: boolean | "n/a (pre-fix deployment)" = "n/a (pre-fix deployment)";
  try {
    frozenByRecovery = (await client.readContract({
      address: vault as Address,
      abi: vaultAbi,
      functionName: "frozenByRecovery",
    })) as boolean;
  } catch {
    /* older deployment */
  }

  const revokedTopic = toEventSelector("ExecutorRevoked(address,uint64,address,string)");
  const rotatedTopic = toEventSelector("ExecutorRotated(address,address,uint64,address,string)");
  const [revokedLogs, rotatedLogs] = await Promise.all([
    fetchLogs(vault, revokedTopic),
    fetchLogs(vault, rotatedTopic),
  ]);

  const candidates = new Set<Address>();
  for (const l of revokedLogs) candidates.add(topicAddress(l.topics[1])); // executor
  for (const l of rotatedLogs) candidates.add(topicAddress(l.topics[1])); // previous

  const revoked: Address[] = [];
  for (const addr of candidates) {
    const is = (await client.readContract({
      address: vault as Address,
      abi: vaultAbi,
      functionName: "isRevoked",
      args: [addr],
    })) as boolean;
    if (is) revoked.push(addr);
  }

  console.log(`vault:              ${vault}`);
  console.log(`recovery authority: ${state.recoveryAuthority}`);
  console.log(`guardian:           ${state.guardian}`);
  console.log(`executor:           ${state.executor}`);
  console.log(`credential version: ${state.credentialVersion}`);
  console.log(`frozen:             ${state.frozen}`);
  console.log(`frozen by recovery: ${frozenByRecovery}`);
  console.log(`per-tx limit:       ${formatHbar(state.perTxLimit)} (${state.perTxLimit} tinybars)`);
  console.log(`daily limit:        ${formatHbar(state.dailyLimit)} (${state.dailyLimit} tinybars)`);
  console.log(`spent today:        ${formatHbar(state.spentToday)} (${state.spentToday} tinybars)`);
  console.log(`balance:            ${formatHbar(state.balance)} (${state.balance} tinybars)`);
  console.log(`allowlisted recipients (${state.allowlistedRecipients.length}):`);
  for (const r of state.allowlistedRecipients) console.log(`  ${r}`);
  console.log(`revoked executors (${revoked.length}):`);
  for (const r of revoked) console.log(`  ${r}`);

  const events = [...revokedLogs, ...rotatedLogs].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  if (events.length > 0) {
    console.log(`rotation history:`);
    for (const l of events) {
      const kind = l.topics[0] === revokedTopic ? "ExecutorRevoked" : "ExecutorRotated";
      console.log(`  ${kind} ${topicAddress(l.topics[1])}  ${hashscanTxUrl(l.transaction_hash)}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
