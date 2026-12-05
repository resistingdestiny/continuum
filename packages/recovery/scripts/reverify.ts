/**
 * Read-only re-verification of a completed recovery exercise against live chain data.
 * Defaults are the published example on the live vault. No keys, no transactions, no writes.
 *
 * Run: pnpm exec tsx packages/recovery/scripts/reverify.ts [--vault 0x... --previous 0x...
 *      --replacement 0x... --rotation 0x... --rejected 0x... --permitted 0x... --ens <name>]
 *
 * --before and --outflows are accepted but ignored: the verifier reads the pre-rotation
 * balance and the outflows from the mirror node itself.
 */
import { loadEnv, type EvmAddress, type TxRef } from "@continuum/shared";
import "../src/server-env.ts";
import { recoveryVerifier } from "../src/verify.ts";

loadEnv();

const defaults = {
  vault: "0xaa371836a5af0f049e32be72ddeb81a865610b4a",
  previous: "0x617bb52d9697032fbc95ad449f3965d799f70038",
  replacement: "0x4c6bcfeaeb766780fd106c11a308fef67973ddf4",
  // guardian rotateExecutor (previous -> replacement)
  rotation: "0x2e88934c3598341855f0307e90896df35bfe1443d3a6d387770d6780e7b7e859",
  // retired key's pay to the allowlisted payee, reverted NotExecutor
  rejected: "0x742c6cd78d1c32342f5033e94180dfb5fae52eaa8dbf37f06f3035e3076f6442",
  // replacement's permitted payment to the allowlisted payee
  permitted: "0xa857aacc19cdf2bd1c3936e89b3d1911a953fd9c297383096ff1007dfa3cc9f7",
  before: 2990000000n,
  outflows: 10000000n,
};

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const cfg = {
  vault: (arg("vault") ?? defaults.vault) as EvmAddress,
  previous: (arg("previous") ?? defaults.previous) as EvmAddress,
  replacement: (arg("replacement") ?? defaults.replacement) as EvmAddress,
  rotation: arg("rotation") ?? defaults.rotation,
  rejected: arg("rejected") ?? defaults.rejected,
  permitted: arg("permitted") ?? defaults.permitted,
  before: arg("before") ? BigInt(arg("before")!) : defaults.before,
  outflows: arg("outflows") ? BigInt(arg("outflows")!) : defaults.outflows,
  ens: arg("ens") ?? "",
};

const t = (id: string, status: TxRef["status"]): TxRef => ({
  network: "hedera-testnet",
  id,
  evmHash: id,
  url: `https://hashscan.io/testnet/transaction/${id}`,
  status,
});

const rotation = t(cfg.rotation, "success");
const result = await recoveryVerifier.verify({
  agentId: "atlas",
  ensName: cfg.ens,
  vault: cfg.vault,
  previousExecutor: cfg.previous,
  replacementExecutor: cfg.replacement,
  revocationTx: rotation,
  rotationTx: rotation,
  rejectedOldAuthorityTx: t(cfg.rejected, "reverted"),
  permittedActionTx: t(cfg.permitted, "success"),
  treasuryBalanceBefore: cfg.before,
  permittedOutflows: cfg.outflows,
});

for (const c of result.checks) console.log(`${c.passed ? "PASS" : "FAIL"} ${c.name}: ${c.detail}`);
console.log(`\noverall: ${result.passed ? "PASSED" : "FAILED"}`);
if (!result.passed) process.exit(1);
