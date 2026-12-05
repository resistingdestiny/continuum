/**
 * Smoke test (read-only + simulations, no state changes):
 *  1. resolves Continuum's and Atlas's names live on Sepolia and prints all records
 *  2. dry-runs identity.setExecutionRecords against Atlas's name (eth_call simulation signed
 *     as the ENS operator; nothing is broadcast)
 *  3. negative EAC check: simulates the operator writing a NON-delegated key and expects a revert
 *
 * Usage: pnpm exec tsx packages/identity/scripts/smoke.ts
 */
import { encodeFunctionData, isAddressEqual, type Address } from "viem";
import { getEnsResolver, normalize } from "viem/ens";
import { ENS_KEYS, env } from "@continuum/shared";
import {
  dnsEncode,
  encodeMulticall,
  encodeSetText,
  ensKeys,
  identity,
  permissionedResolverAbi,
  sepoliaPublicClient,
} from "../src/index.ts";

async function main() {
  const client = sepoliaPublicClient();
  const continuumName = env.req("CONTINUUM_ENS_NAME");
  const atlasName = env.req("ATLAS_ENS_NAME");

  for (const name of [continuumName, atlasName]) {
    console.log(`\n=== ${name} ===`);
    const resolved = await identity.resolve(name);
    console.log("owner:", resolved.owner ?? "(none)");
    console.log("resolver:", resolved.resolver ?? "(none)");
    for (const [k, v] of Object.entries(resolved.records)) {
      console.log(`  ${k} = ${v.length > 120 ? `${v.slice(0, 120)}...` : v}`);
    }
  }

  // Dry-run of the operator-signed execution record update against Atlas's name.
  const operator = ensKeys.continuumOperator().account.address;
  const resolver = await getEnsResolver(client, { name: normalize(atlasName) });
  if (!resolver) throw new Error(`no resolver for ${atlasName}`);
  const current = await identity.resolve(atlasName);
  const currentExec = current.records[ENS_KEYS.executionAccount] as Address | undefined;
  const currentVersion = Number(current.records[ENS_KEYS.credentialVersion] ?? "1");
  const calls = [
    encodeSetText(atlasName, ENS_KEYS.executionAccount, currentExec ?? operator),
    encodeSetText(atlasName, ENS_KEYS.credentialVersion, String(currentVersion + 1)),
    encodeSetText(atlasName, ENS_KEYS.securityStatus, "recovering"),
  ];
  await client.simulateContract({
    account: operator,
    address: resolver,
    abi: permissionedResolverAbi,
    functionName: "multicall",
    args: [calls],
  });
  console.log(`\ndry-run setExecutionRecords on ${atlasName} by operator ${operator}: OK (would succeed)`);

  // Negative check: the operator must NOT be able to write a non-delegated key.
  try {
    await client.simulateContract({
      account: operator,
      address: resolver,
      abi: permissionedResolverAbi,
      functionName: "setText",
      args: [dnsEncode(atlasName), ENS_KEYS.treasury, operator],
    });
    console.log(`EAC negative check FAILED: operator could set ${ENS_KEYS.treasury} (not delegated)`);
    process.exitCode = 1;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const unauthorized = /EACUnauthorizedAccountRoles|revert/i.test(msg);
    console.log(`EAC negative check: operator write to ${ENS_KEYS.treasury} reverted as expected (${unauthorized ? "EACUnauthorizedAccountRoles" : msg.slice(0, 120)})`);
    if (!unauthorized) process.exitCode = 1;
  }

  // Continuity check against the live records.
  if (currentExec) {
    const result = await identity.verifyContinuity(atlasName, {
      executionAccount: currentExec,
      credentialVersion: currentVersion,
      identityController: current.owner,
    });
    console.log(`\nverifyContinuity(${atlasName}): ${result.verified ? "VERIFIED" : "FAILED"}`);
    for (const c of result.checks) console.log(`  ${c.passed ? "PASS" : "FAIL"} ${c.name}: ${c.detail}`);
  }

  // Optional: one real operator-signed write through the delegated EAC path.
  if (process.argv.includes("--live")) {
    if (!currentExec) throw new Error("cannot do a live write: continuum.execution unset");
    const tx = await identity.setExecutionRecords(atlasName, {
      executionAccount: currentExec as `0x${string}`,
      credentialVersion: currentVersion,
      status: "protected",
    });
    console.log(`\nlive setExecutionRecords: ${tx.url} (${tx.status})`);
    if (tx.status !== "success") process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
