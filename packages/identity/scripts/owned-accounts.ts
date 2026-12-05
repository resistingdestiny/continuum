/**
 * ENSIP-28 Name Owned Accounts: lists the Sepolia accounts each name operates with,
 * each with an EIP-712 consent signature from that account's key. Data records
 * (setData) written by each name's controller (resolver admin). Idempotent: skips
 * accounts whose consent record already matches.
 *
 * Usage: CONTINUUM_OWNER_ENV=1 pnpm exec tsx packages/identity/scripts/owned-accounts.ts
 */
import { namehash, normalize, getEnsResolver } from "viem/ens";
import { createWalletClient, getAddress, http, type Account, type Address, type Hex } from "viem";
import { sepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { ENSIP28, env, sepoliaTxUrl } from "@continuum/shared";
import {
  encodeAccountConsent,
  encodeMulticall,
  encodeOwnedAccountChains,
  encodeOwnedAccounts,
  encodeSetData,
  ensKeys,
  ENSIP28_CONSENT_TYPES,
  ENSIP28_DOMAIN,
  readData,
  sepoliaPublicClient,
  type Wallet,
} from "../src/index.ts";

const SEPOLIA_CHAIN_ID = 11155111n;
const EXPIRES_AT = BigInt(Math.floor(Date.now() / 1000)) + 365n * 24n * 3600n; // 1 year, ENSIP-28 max is 2

async function signConsent(
  signer: Wallet & { account: Account },
  name: string,
  account: Address,
): Promise<Hex> {
  return signer.client.signTypedData({
    account: signer.account,
    domain: ENSIP28_DOMAIN,
    types: ENSIP28_CONSENT_TYPES,
    primaryType: "Consent",
    message: {
      node: namehash(normalize(name)),
      accountChainId: SEPOLIA_CHAIN_ID,
      account,
      expiresAt: EXPIRES_AT,
    },
  }) as Promise<Hex>;
}

async function setOwnedAccounts(opts: {
  name: string;
  controller: Wallet & { account: Account };
  signers: (Wallet & { account: Account })[];
  resolver: Address;
}): Promise<void> {
  const client = sepoliaPublicClient();
  const { name, controller, signers, resolver } = opts;
  const accounts = signers.map((s) => s.account.address);

  const current = await readData(client, name, ENSIP28.accounts(11155111)).catch(() => null);
  const want = encodeOwnedAccounts(accounts);
  const calls: Hex[] = [];
  if (current?.toLowerCase() !== want.toLowerCase()) {
    calls.push(encodeSetData(name, ENSIP28.accounts(11155111), want));
    calls.push(encodeSetData(name, ENSIP28.accountsChains, encodeOwnedAccountChains([SEPOLIA_CHAIN_ID])));
  }
  for (const signer of signers) {
    const key = ENSIP28.accountConsent(11155111, signer.account.address);
    const existing = await readData(client, name, key).catch(() => null);
    if (existing && existing !== "0x") continue;
    const signature = await signConsent(signer, name, signer.account.address);
    calls.push(encodeSetData(name, key, encodeAccountConsent(EXPIRES_AT, signature)));
  }
  if (calls.length === 0) {
    console.log(`${name}: ENSIP-28 records already up to date`);
    return;
  }
  const hash = await controller.client.sendTransaction({
    account: controller.account as never,
    chain: undefined,
    to: resolver,
    data: encodeMulticall(calls),
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  console.log(`${name}: ENSIP-28 accounts[11155111] = [${accounts.join(", ")}] (${calls.length} writes)`);
  console.log(`  ${sepoliaTxUrl(hash)} (${receipt.status})`);
  if (receipt.status !== "success") throw new Error("ENSIP-28 write reverted");
}

async function main() {
  const client = sepoliaPublicClient();
  const continuum = ensKeys.continuumController() as Wallet & { account: Account };
  const operator = ensKeys.continuumOperator() as Wallet & { account: Account };
  const atlas = ensKeys.atlasController() as Wallet & { account: Account };
  const attesterAccount = privateKeyToAccount(env.req("CONTINUUM_ATTESTER_PK") as Hex);
  const attesterWallet = {
    account: attesterAccount,
    client: createWalletClient({ account: attesterAccount, chain: sepolia, transport: http(env.sepoliaRpcUrl()) }),
  };

  const continuumName = env.req("CONTINUUM_ENS_NAME");
  const atlasName = env.req("ATLAS_ENS_NAME");
  const continuumResolver = await getEnsResolver(client, { name: normalize(continuumName) });
  const atlasResolver = await getEnsResolver(client, { name: normalize(atlasName) });
  if (!continuumResolver || !atlasResolver) throw new Error("resolver lookup failed; run setup.ts first");

  await setOwnedAccounts({
    name: continuumName,
    controller: continuum,
    signers: [continuum, operator, attesterWallet],
    resolver: getAddress(continuumResolver),
  });
  await setOwnedAccounts({
    name: atlasName,
    controller: atlas,
    signers: [atlas],
    resolver: getAddress(atlasResolver),
  });
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
