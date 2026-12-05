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
import { createPublicClient, http, encodeFunctionData, decodeFunctionResult, namehash, recoverMessageAddress, toHex, parseAbi, type Hex } from "viem";
import { normalize, packetToBytes } from "viem/ens";
import { sepolia } from "viem/chains";
import { ENS_KEYS, env, loadEnv, type EvmAddress, type RecoveryAttestation, type TxRef } from "@continuum/shared";
import { checkLabel, legacyOutcome, predatesRefusedCallField } from "../src/boundaries.ts";
import { evidenceDigest } from "../src/digest.ts";
import { getTopicMessage, vaultFromRotationTx } from "../src/mirror.ts";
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

if (!att.replacementTransaction || !att.rejectedOldAuthorityTransaction || !att.verificationTransaction) {
  throw new Error("attestation is missing a rotation, refusal or payment reference");
}

// The API JSON is not trusted for the hash. Recompute it and compare with the HCS message.
const recomputed = await evidenceDigest(att);
let anchoredHash: string | undefined;
if (att.hcsReference) {
  const msg = await getTopicMessage(att.hcsReference.topicId, att.hcsReference.sequenceNumber);
  const decoded = JSON.parse(Buffer.from(msg.message, "base64").toString("utf8")) as { evidenceHash?: string };
  anchoredHash = decoded.evidenceHash;
}
const digestMatch = !!anchoredHash && recomputed.toLowerCase() === anchoredHash.toLowerCase();
console.log(
  digestMatch
    ? `evidence digest matches HCS evidenceHash ${anchoredHash}`
    : `evidence digest ${recomputed} does not match HCS evidenceHash ${anchoredHash ?? "(unreadable)"}`,
);

// Recover the signer and compare it with the attestation-signer record on the operator name.
let recovered = "";
try {
  if (!att.signature) throw new Error("document has no signature");
  recovered = await recoverMessageAddress({ message: { raw: att.evidenceHash as Hex }, signature: att.signature as Hex });
} catch (err) {
  console.log(`signer recovery failed: ${(err as Error).message}`);
}
const ensSigner = await readEnsText("continuum-security.eth", ENS_KEYS.attestationSigner);
const signerMatch = !!recovered && !!ensSigner && recovered.toLowerCase() === ensSigner.toLowerCase();
console.log(
  signerMatch
    ? `recovered signer ${recovered} matches ${ENS_KEYS.attestationSigner} on continuum-security.eth`
    : `recovered signer ${recovered || "(none)"} does not match ${ENS_KEYS.attestationSigner} ${ensSigner ?? "(unset)"} on continuum-security.eth`,
);

let guardian = arg("guardian");
let guardianSource = "--guardian";
if (!guardian) {
  const fromEnv = env.opt("CONTINUUM_GUARDIAN_ADDRESS")?.trim();
  if (fromEnv) {
    guardian = fromEnv;
    guardianSource = "env";
  }
}
if (!guardian) {
  const name = arg("ens") ?? (att.agentId === "atlas" ? "atlas.continuum-security.eth" : "");
  if (name) {
    const record = await readEnsText(name, ENS_KEYS.guardian);
    console.log(`ENS ${name} ${ENS_KEYS.guardian} = ${record ?? "(empty)"}`);
    if (record) {
      guardian = record;
      guardianSource = `ENS text ${ENS_KEYS.guardian} on ${name} (Sepolia)`;
    }
  }
}
console.log(guardian ? `guardian ${guardian} from ${guardianSource}` : "no guardian found; rotation_by_guardian will be SKIP");

const attack = withId(att.attackTransaction, arg("attack"), "reverted");
const ensName = arg("ens") ?? (att.agentId === "atlas" ? "atlas.continuum-security.eth" : "");
let vault = att.vault;
if (!vault) {
  const rotation = att.replacementTransaction ?? att.revocationTransaction;
  vault = await vaultFromRotationTx(rotation.evmHash ?? rotation.id);
  if (!vault) throw new Error("rotation transaction names no vault");
  console.log(`vault ${vault} from the rotation transaction`);
}

const result = await recoveryVerifier.verify({
  agentId: att.agentId,
  ensName,
  vault,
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
if (predatesRefusedCallField(att)) {
  console.log(`\noverall: ${legacyOutcome(checks)}`);
  if (checks.some((c) => c.status === "fail") || !digestMatch || !signerMatch) process.exit(1);
} else {
  console.log(`\noverall: ${result.passed ? "PASSED" : "FAILED"}${skipped.length ? ` (skipped: ${skipped.join(", ")})` : ""}`);
  if (!result.passed || !digestMatch || !signerMatch) process.exit(1);
}
