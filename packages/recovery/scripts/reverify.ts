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
 *
 * Exit codes: 0 = a current document passed; 3 = a consistent legacy document
 * (issued before the refused-call field; a legacy document is never a pass);
 * 4 = a current document whose only non-pass checks are skips (incomplete);
 * 1 = any failure.
 */
import { createPublicClient, http, encodeFunctionData, decodeFunctionResult, namehash, recoverMessageAddress, toHex, parseAbi, type Hex } from "viem";
import { normalize, packetToBytes } from "viem/ens";
import { sepolia } from "viem/chains";
import { ENS_KEYS, env, loadEnv, type EvmAddress, type RecoveryAttestation, type TxRef } from "@continuum/shared";
import { checkLabel, legacyConsistent, legacyOutcome, predatesRefusedCallField } from "../src/boundaries.ts";
import { evidenceDigest } from "../src/digest.ts";
import { getTopicMessage, vaultFromRotationTx } from "../src/mirror.ts";
import "../src/server-env.ts";
import { recoveryVerifier } from "../src/verify.ts";

loadEnv();

const DEFAULT_ID = "att_3b339923ca6148c7";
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

// The API JSON is not trusted. Recompute the digest, read the anchored message from the
// topic Continuum publishes on ENS, and require document, recomputation and anchor to agree.
const recomputed = (await evidenceDigest(att)).toLowerCase();
// The record is a CAIP-style id, e.g. hedera:testnet:0.0.11743343.
const ensTopicRecord = await readEnsText("continuum-security.eth", ENS_KEYS.attestationTopic);
const ensTopic = ensTopicRecord?.match(/^hedera:testnet:(0\.0\.\d+)$/)?.[1];
const topicMatch = !!att.hcsReference && !!ensTopic && att.hcsReference.topicId === ensTopic;
console.log(
  topicMatch
    ? `HCS topic ${ensTopic} matches ${ENS_KEYS.attestationTopic} on continuum-security.eth`
    : `HCS topic ${att.hcsReference?.topicId ?? "(none)"} does not match ${ENS_KEYS.attestationTopic} ${ensTopicRecord ?? "(unset)"} on continuum-security.eth`,
);
let anchored: { evidenceHash?: string; signature?: string; attestationId?: string } = {};
if (topicMatch && att.hcsReference) {
  const msg = await getTopicMessage(att.hcsReference.topicId, att.hcsReference.sequenceNumber);
  anchored = JSON.parse(Buffer.from(msg.message, "base64").toString("utf8")) as typeof anchored;
}
const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const digestMatch =
  topicMatch &&
  same(recomputed, att.evidenceHash) &&
  same(recomputed, anchored.evidenceHash) &&
  same(att.signature, anchored.signature) &&
  anchored.attestationId === att.attestationId;
console.log(
  digestMatch
    ? `evidence digest ${recomputed} = document evidenceHash = HCS evidenceHash; signature and attestationId match the anchored message`
    : `anchor mismatch: recomputed ${recomputed}, document ${att.evidenceHash ?? "(none)"}, HCS ${anchored.evidenceHash ?? "(unread)"}; ` +
        `signature ${same(att.signature, anchored.signature) ? "matches" : "differs"}, attestationId ${anchored.attestationId === att.attestationId ? "matches" : "differs"}`,
);

// Recover the signer over the RECOMPUTED digest, from the anchored signature, and compare it
// with the attestation-signer record on Continuum's ENS name.
let recovered = "";
try {
  if (!anchored.signature) throw new Error("no anchored signature");
  recovered = await recoverMessageAddress({ message: { raw: recomputed as Hex }, signature: anchored.signature as Hex });
} catch (err) {
  console.log(`signer recovery failed: ${(err as Error).message}`);
}
const ensSigner = await readEnsText("continuum-security.eth", ENS_KEYS.attestationSigner);
const signerMatch = digestMatch && !!recovered && !!ensSigner && recovered.toLowerCase() === ensSigner.toLowerCase();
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

// Like the web check: when the name's treasury now names another vault, the name has
// moved on and no longer carries this document's executor records, so it is not used.
let movedTo: string | undefined;
if (ensName) {
  try {
    const treasury = await readEnsText(ensName, ENS_KEYS.treasury);
    if (treasury && /^0x[0-9a-fA-F]{40}$/.test(treasury) && treasury.toLowerCase() !== vault.toLowerCase()) {
      movedTo = treasury;
      console.log(`ENS ${ensName} ${ENS_KEYS.treasury} = ${treasury}: the name has since moved to another vault`);
    }
  } catch {
    // unreadable: the verifier reads the name itself and reports what it finds
  }
}

const result = await recoveryVerifier.verify({
  agentId: att.agentId,
  ensName: movedTo ? "" : ensName,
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
if (movedTo) {
  const c = checks.find((x) => x.name === "identity_continuity");
  if (c) c.detail = `${ensName} has since moved to vault ${movedTo} (${ENS_KEYS.treasury}), so it no longer carries this document's executor records`;
}
for (const c of checks) console.log(`${checkLabel(c)} ${c.name}: ${c.detail}`);
const skipped = checks.filter((c) => c.status === "skip").map((c) => c.name);
const failed = checks.filter((c) => c.status === "fail" || (c.status === undefined && !c.passed)).map((c) => c.name);
if (predatesRefusedCallField(att)) {
  const anchorNote = digestMatch && signerMatch ? "" : "; anchor or signer check FAILED";
  console.log(`\noverall: ${legacyOutcome(checks)}${anchorNote} (a legacy document is never reported as passed)`);
  if (failed.length > 0 || !digestMatch || !signerMatch) process.exit(1);
  if (!legacyConsistent(checks)) process.exit(4); // nothing failed, but more than the refused call did not run
  process.exit(3); // legacy: consistent, never a pass
} else if (failed.length > 0 || !digestMatch || !signerMatch) {
  console.log(`\noverall: FAILED${!digestMatch || !signerMatch ? " (anchor or signer check failed)" : ""}${skipped.length ? ` (skipped: ${skipped.join(", ")})` : ""}`);
  process.exit(1);
} else if (skipped.length > 0) {
  // A skip is not a pass, but it is not a failure either: something did not run.
  console.log(`\noverall: INCOMPLETE (skipped: ${skipped.join(", ")})`);
  process.exit(4);
} else {
  console.log(`\noverall: PASSED`);
}
