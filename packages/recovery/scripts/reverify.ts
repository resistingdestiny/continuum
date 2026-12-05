/**
 * Read-only re-verification of a published recovery attestation.
 * No keys, no transactions, no writes. Reads the public API, the Hedera mirror
 * node and Sepolia. Works from a fresh clone; a .env is not required.
 *
 *   pnpm exec tsx packages/recovery/scripts/reverify.ts
 *   pnpm exec tsx packages/recovery/scripts/reverify.ts --id att_...
 *   pnpm exec tsx packages/recovery/scripts/reverify.ts --id att_... --guardian 0x...
 *   pnpm exec tsx packages/recovery/scripts/reverify.ts --id att_... --attack 0x...
 *
 * With no flags it loads the published example. The guardian defaults to the
 * continuum.guardian text record on the agent's ENS name (Sepolia).
 */
import { createPublicClient, http, encodeFunctionData, decodeFunctionResult, namehash, toHex, parseAbi, type Hex } from "viem";
import { normalize, packetToBytes } from "viem/ens";
import { sepolia } from "viem/chains";
import { ENS_KEYS, env, loadEnv, type EvmAddress, type RecoveryAttestation, type TxRef } from "@continuum/shared";
import { checkLabel } from "../src/boundaries.ts";
import "../src/server-env.ts";
import { recoveryVerifier } from "../src/verify.ts";

loadEnv();

const DEFAULT_ID = "att_bd1876b4703b4aa1";
const PUBLIC_API = "https://continuum.benedictaltier.com";
const UNIVERSAL_RESOLVER = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function loadAttestation(id: string): Promise<RecoveryAttestation> {
  const base = (env.opt("PUBLIC_API_BASE") ?? PUBLIC_API).replace(/\/$/, "");
  const url = `${base}/api/attestations/${encodeURIComponent(id)}`;
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`could not load ${url}: HTTP ${res.status}`);
  return (await res.json()) as RecoveryAttestation;
}

/** ENSv2 text record. viem's getEnsText does not resolve these names. */
async function readEnsText(name: string, key: string): Promise<string | null> {
  const textAbi = parseAbi(["function text(bytes32 node, string key) view returns (string)"]);
  const urAbi = parseAbi(["function resolve(bytes name, bytes data) view returns (bytes result, address resolver)"]);
  const client = createPublicClient({ chain: sepolia, transport: http(env.sepoliaRpcUrl()) });
  const normalized = normalize(name);
  const inner = encodeFunctionData({
    abi: textAbi,
    functionName: "text",
    args: [namehash(normalized), key],
  });
  const [result] = await client.readContract({
    address: UNIVERSAL_RESOLVER,
    abi: urAbi,
    functionName: "resolve",
    args: [toHex(packetToBytes(normalized)), inner],
  });
  const value = decodeFunctionResult({ abi: textAbi, functionName: "text", data: result as Hex });
  return value === "" ? null : value;
}

function withId(ref: TxRef | undefined, id: string | undefined, status: TxRef["status"]): TxRef | undefined {
  if (!id) return ref;
  return {
    network: "hedera-testnet",
    id,
    evmHash: id,
    url: `https://hashscan.io/testnet/transaction/${id}`,
    status,
  };
}

const id = arg("id") ?? DEFAULT_ID;
const att = await loadAttestation(id);
console.log(`attestation ${att.attestationId} (${att.testResult}) from ${env.opt("PUBLIC_API_BASE") ?? PUBLIC_API}`);

if (!att.vault) throw new Error("attestation names no vault");
if (!att.replacementTransaction || !att.rejectedOldAuthorityTransaction || !att.verificationTransaction) {
  throw new Error("attestation is missing a rotation, refusal or payment reference");
}

let guardian = arg("guardian");
let guardianSource = "--guardian";
if (!guardian) {
  // Prefer the name the operator publishes, then the protected agent's own record.
  const names = ["continuum-security.eth", arg("ens") ?? (att.agentId === "atlas" ? "atlas.continuum-security.eth" : "")].filter(
    (n, i, all) => n && all.indexOf(n) === i,
  );
  for (const name of names) {
    const record = await readEnsText(name, ENS_KEYS.guardian);
    console.log(`ENS ${name} ${ENS_KEYS.guardian} = ${record ?? "(empty)"}`);
    if (!guardian && record) {
      guardian = record;
      guardianSource = `ENS text ${ENS_KEYS.guardian} on ${name} (Sepolia)`;
    }
  }
}
console.log(guardian ? `guardian ${guardian} from ${guardianSource}` : "no guardian found; rotation_by_guardian will be SKIP");

const attack = withId(att.attackTransaction, arg("attack"), "reverted");
const ensName = arg("ens") ?? (att.agentId === "atlas" ? "atlas.continuum-security.eth" : "");

const result = await recoveryVerifier.verify({
  agentId: att.agentId,
  ensName,
  vault: att.vault,
  previousExecutor: att.previousExecutionAccount,
  replacementExecutor: att.replacementExecutionAccount,
  revocationTx: att.revocationTransaction,
  rotationTx: att.replacementTransaction,
  rejectedOldAuthorityTx: att.rejectedOldAuthorityTransaction,
  permittedActionTx: att.verificationTransaction,
  treasuryBalanceBefore: BigInt(att.treasuryBalanceBefore),
  permittedOutflows: 0n,
  attackTx: attack,
  ensUpdateTx: att.ensUpdateTransaction,
  ...(guardian ? { guardian: guardian as EvmAddress } : {}),
});

const checks = result.checks as { name: string; passed: boolean; status?: "pass" | "fail" | "skip"; detail: string }[];
for (const c of checks) console.log(`${checkLabel(c)} ${c.name}: ${c.detail}`);
const skipped = checks.filter((c) => c.status === "skip").map((c) => c.name);
console.log(`\noverall: ${result.passed ? "PASSED" : "FAILED"}${skipped.length ? ` (skipped: ${skipped.join(", ")})` : ""}`);
if (!result.passed) process.exit(1);
