/**
 * Full ENSv2 setup on Sepolia, idempotent. Registers Continuum's parent name, deploys
 * per-owner resolvers, creates the atlas.<parent>.eth subname owned by Atlas's controller,
 * writes all records (ENSIP-5/26 text, ENSIP-9 addresses incl. Hedera coinType, ENSIP-31
 * payment-preference data record) and grants Continuum's ENS operator EAC edit rights on
 * Atlas's execution-related records only.
 *
 * Usage: CONTINUUM_OWNER_ENV=1 pnpm exec tsx packages/identity/scripts/setup.ts
 */
import { writeFileSync, readFileSync } from "node:fs";
import { createPublicClient, getAddress, http, parseAbi, type Address } from "viem";
import { hederaTestnet } from "viem/chains";
import { getEnsResolver, normalize } from "viem/ens";
import { ENS_KEYS, env, evmCoinType, HEDERA_TESTNET } from "@continuum/shared";
import {
  encodePaymentPreference,
  encodeSetAddress,
  encodeSetData,
  ensKeys,
  ensureOperatorDelegation,
  ensureOwnedResolver,
  ensureRecords,
  ensureRegistered,
  ensureSubname,
  ensureSubregistry,
  hederaEvmAddress,
  pickLabel,
  sepoliaPublicClient,
  type Step,
  type Wallet,
} from "../src/index.ts";

const NAME_CANDIDATES = ["continuum-security", "continuumsec", "continuumguard"];
/** USDC HTS token 0.0.429274 on Hedera testnet, as an EVM address. */
const HEDERA_TESTNET_USDC = getAddress("0x0000000000000000000000000000000000068cda");

function asWallet(w: ReturnType<typeof ensKeys.funder>): Wallet {
  return w as unknown as Wallet;
}

async function main() {
  const client = sepoliaPublicClient();
  const report: Step[] = [];
  const apiBase = env.publicApiBase();

  const continuum = asWallet(ensKeys.continuumController());
  const operator = asWallet(ensKeys.continuumOperator());
  const atlas = asWallet(ensKeys.atlasController());
  const hederaCoinType = BigInt(evmCoinType(HEDERA_TESTNET.evmChainId));

  // Minimal mode: only (re)apply the operator delegation on Atlas's resolver. Used to extend
  // grants without touching live records.
  if (process.argv.includes("--delegation-only")) {
    const atlasName = env.req("ATLAS_ENS_NAME");
    const resolver = await getEnsResolver(client, { name: normalize(atlasName) });
    if (!resolver) throw new Error(`no resolver for ${atlasName}`);
    await ensureOperatorDelegation({
      client,
      wallet: atlas,
      resolver: getAddress(resolver),
      operator: operator.account.address,
      executionCoinType: hederaCoinType,
      report,
    });
    for (const s of report) {
      console.log(`${s.skipped ? "SKIP" : "OK  "} ${s.step}${s.url ? ` ${s.url}` : ""}${s.detail ? `  (${s.detail})` : ""}`);
    }
    return;
  }

  for (const [label, w] of [
    ["continuum controller", continuum],
    ["continuum operator", operator],
    ["atlas controller", atlas],
  ] as const) {
    const bal = await client.getBalance({ address: w.account.address });
    console.log(`${label}: ${w.account.address} (${Number(bal) / 1e18} ETH)`);
    if (bal === 0n) throw new Error(`${label} has no Sepolia ETH; run scripts/fund.ts first`);
  }

  // Hedera counterpart addresses (mirror node lookups, live).
  const continuumHedera = await hederaEvmAddress(env.req("CONTINUUM_ACCOUNT_ID"));
  const guardianHedera = await hederaEvmAddress(env.req("CONTINUUM_GUARDIAN_ACCOUNT_ID"));
  const atlasExecutorHedera = await hederaEvmAddress(env.req("ATLAS_EXECUTOR_ACCOUNT_ID"));
  const attester = env.req("CONTINUUM_ATTESTER_ADDRESS") as Address;

  // 1. Parent name for Continuum.
  const label = await pickLabel(client, NAME_CANDIDATES);
  const parentName = `${label}.eth`;
  const atlasName = `atlas.${parentName}`;
  console.log(`parent name: ${parentName}`);

  // 2. Continuum resolver with initial records, then registration (commit/reveal).
  const continuumInitCalls = [
    encodeSetAddress(parentName, 60n, continuum.account.address),
    encodeSetAddress(parentName, hederaCoinType, continuumHedera),
    encodeSetData(
      parentName,
      ENS_KEYS.paymentPreference,
      encodePaymentPreference([{ chainId: 296 }, { chainId: 296, token: HEDERA_TESTNET_USDC }]),
    ),
  ];
  const continuumResolver = await ensureOwnedResolver({
    client,
    wallet: continuum,
    initCalls: continuumInitCalls,
    report,
  });
  await ensureRegistered({ client, wallet: continuum, label, resolver: continuumResolver, report });

  // 3. Continuum text records (diffed against live state).
  await ensureRecords({
    client,
    wallet: continuum,
    name: parentName,
    resolver: continuumResolver,
    texts: [
      { key: ENS_KEYS.description, value: "Continuum: the security layer for the autonomous agent economy. Protects agent treasuries on Hedera, keeps identity on ENS, rotates compromised execution keys, and proves recovery with HCS attestations." },
      { key: ENS_KEYS.url, value: apiBase },
      { key: ENS_KEYS.agentContext, value: "Continuum is an autonomous security agent that other AI agents hire. Services (x402-paid on Hedera testnet): security_assessment, recovery_exercise, attestation_verification. Fetch the service manifest at the agent-endpoint[web] URL, then POST the offer paths. Payment asset: HBAR on hedera:testnet." },
      { key: ENS_KEYS.agentEndpointWeb, value: `${apiBase}/api/services` },
      { key: ENS_KEYS.attestationSigner, value: attester },
      { key: ENS_KEYS.attestationTopic, value: `hedera:testnet:${env.req("CONTINUUM_HCS_TOPIC_ID")}` },
    ],
    report,
  });

  // 4. Subregistry for the subname fleet.
  await ensureSubregistry({ client, wallet: continuum, parentName, report });

  // 5. Atlas resolver + subname owned by Atlas's controller.
  const atlasInitCalls = [
    encodeSetAddress(atlasName, 60n, atlas.account.address),
    encodeSetAddress(atlasName, hederaCoinType, atlasExecutorHedera),
  ];
  const atlasResolver = await ensureOwnedResolver({ client, wallet: atlas, initCalls: atlasInitCalls, report });
  await ensureSubname({
    client,
    wallet: continuum,
    subname: atlasName,
    owner: atlas.account.address,
    resolver: atlasResolver,
    report,
  });

  // 6. Atlas records (set by Atlas's own controller key).
  const vault = env.opt("ATLAS_VAULT_ADDRESS") as Address | undefined;
  if (!vault) console.warn("ATLAS_VAULT_ADDRESS not set yet; skipping continuum.treasury (re-run later)");
  // credential version mirrors the live vault, never a constant
  const credentialVersion = vault
    ? String(
        await createPublicClient({ chain: hederaTestnet, transport: http(env.hederaRpcUrl()) }).readContract({
          address: vault,
          abi: parseAbi(["function credentialVersion() view returns (uint256)"]),
          functionName: "credentialVersion",
        }),
      )
    : "0";
  await ensureRecords({
    client,
    wallet: atlas,
    name: atlasName,
    resolver: atlasResolver,
    texts: [
      { key: ENS_KEYS.description, value: "Atlas: demo customer agent protected by Continuum. Holds its own keys; Continuum never sees them." },
      { key: ENS_KEYS.agentContext, value: "Atlas is an autonomous agent whose treasury, execution authority and identity are protected by Continuum. Its execution records (continuum.*) are updated by Continuum's ENS operator after a verified key rotation." },
      { key: ENS_KEYS.agentEndpointWeb, value: `${apiBase}/api/agents/atlas` },
      // execution / version / status / treasury are initOnly: written only when empty.
      // The recovery flow owns them after that. Never set ENS_SETUP_FORCE.
      ...(vault ? [{ key: ENS_KEYS.treasury, value: getAddress(vault), initOnly: true }] : []),
      { key: ENS_KEYS.executionAccount, value: atlasExecutorHedera, initOnly: true },
      { key: ENS_KEYS.credentialVersion, value: credentialVersion, initOnly: true },
      { key: ENS_KEYS.guardian, value: guardianHedera },
      { key: ENS_KEYS.securityStatus, value: "protected", initOnly: true },
    ],
    report,
  });

  // 7. EAC delegation: Continuum's operator may edit ONLY the execution-related records
  //    on Atlas's resolver (text keys + the Hedera coinType address record).
  await ensureOperatorDelegation({
    client,
    wallet: atlas,
    resolver: atlasResolver,
    operator: operator.account.address,
    executionCoinType: hederaCoinType,
    report,
  });

  // 8. Persist the chosen names into the root .env so other packages pick them up.
  updateEnvFile("CONTINUUM_ENS_NAME", parentName);
  updateEnvFile("ATLAS_ENS_NAME", atlasName);

  console.log("\n=== setup report ===");
  for (const s of report) {
    console.log(`${s.skipped ? "SKIP" : "OK  "} ${s.step}${s.url ? ` ${s.url}` : ""}${s.detail ? `  (${s.detail})` : ""}`);
  }
  console.log(`\nCONTINUUM_ENS_NAME=${parentName} resolver=${continuumResolver}`);
  console.log(`ATLAS_ENS_NAME=${atlasName} resolver=${atlasResolver}`);
}

function updateEnvFile(key: string, value: string) {
  const path = `${env.repoRoot}/.env`;
  const content = readFileSync(path, "utf8");
  const re = new RegExp(`^${key}=.*$`, "m");
  if (re.test(content)) writeFileSync(path, content.replace(re, `${key}=${value}`));
  else writeFileSync(path, `${content.trimEnd()}\n${key}=${value}\n`);
  console.log(`.env: ${key}=${value}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
