/**
 * Idempotent ENSv2 setup orchestration on Sepolia: resolver deployment (VerifiableFactory,
 * deterministic CREATE2), name registration (commit/reveal, MockUSDC payment), subregistry +
 * subname fleet, record writes (diffed, so re-runs only send changes) and EAC delegation.
 * Every tx is confirmed via receipt before the next step.
 */
import {
  encodeFunctionData,
  getAddress,
  isAddressEqual,
  keccak256,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { normalize } from "viem/ens";
import { env, OPERATOR_DELEGATED_KEYS, sepoliaTxUrl } from "@continuum/shared";
import {
  ALL_ROLES,
  ENSV2_SEPOLIA,
  erc20Abi,
  ethRegistrarAbi,
  ONE_YEAR_SECONDS,
  permissionedResolverAbi,
  ROLE_SET_ADDRESS,
  ROLE_SET_TEXT,
  userRegistryAbi,
  V2_DEFAULT_OWNER_ROLE_BITMAP,
  V2_STATUS,
  verifiableFactoryAbi,
  v2RegistryAbi,
} from "./constants.ts";
import {
  coinTypeResource,
  computeOwnedResolverAddress,
  defaultUserRegistrySalt,
  dnsEncode,
  encodeMulticall,
  keyResource,
  setterCalldataForCoinType,
  setterCalldataForTextKey,
} from "./encoding.ts";
import { findV2Entry, readText } from "./registry.ts";

export interface Wallet {
  account: { address: Address };
  client: WalletClient;
}

export interface Step {
  step: string;
  txHash?: Hex;
  url?: string;
  detail?: string;
  skipped?: boolean;
}

type Report = Step[];

async function sendAndWait(
  client: PublicClient,
  wallet: Wallet,
  tx: { to: Address; data: Hex; value?: bigint },
  step: string,
  report: Report,
  detail?: string,
): Promise<Hex> {
  const hash = await wallet.client.sendTransaction({
    account: wallet.account as never,
    chain: undefined,
    ...tx,
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${step}: tx ${hash} reverted`);
  report.push({ step, txHash: hash, url: sepoliaTxUrl(hash), detail });
  return hash;
}

/** Deploy the owner's OwnedResolver via the VerifiableFactory (or reuse the existing one). */
export async function ensureOwnedResolver(opts: {
  client: PublicClient;
  wallet: Wallet;
  initCalls?: Hex[];
  report: Report;
}): Promise<Address> {
  const { client, wallet, report } = opts;
  const deployer = wallet.account.address;
  const predicted = await computeOwnedResolverAddress({
    client,
    factory: ENSV2_SEPOLIA.resolverFactory,
    deployer,
    owner: deployer,
  });
  const code = await client.getCode({ address: predicted.address });
  if (code && code !== "0x") {
    report.push({ step: "resolver.deploy", skipped: true, detail: `resolver already deployed at ${predicted.address}` });
    return predicted.address;
  }
  const initData = encodeFunctionData({
    abi: permissionedResolverAbi,
    functionName: "initialize",
    args: [[{ account: deployer, roleBitmap: ALL_ROLES }], opts.initCalls ?? []],
  });
  const data = encodeFunctionData({
    abi: verifiableFactoryAbi,
    functionName: "deployProxy",
    args: [ENSV2_SEPOLIA.resolverImplementation, predicted.salt, initData],
  });
  await sendAndWait(client, wallet, { to: ENSV2_SEPOLIA.resolverFactory, data }, "resolver.deploy", report, `resolver ${predicted.address}`);
  return predicted.address;
}

/** Mint MockUSDC (open mint), approve the registrar, then commit/reveal register. */
export async function ensureRegistered(opts: {
  client: PublicClient;
  wallet: Wallet;
  label: string;
  resolver: Address;
  duration?: bigint;
  report: Report;
}): Promise<{ name: string; already: boolean }> {
  const { client, wallet, label, resolver, report } = opts;
  const duration = opts.duration ?? ONE_YEAR_SECONDS;
  const name = `${label}.eth`;
  const owner = wallet.account.address;

  const entry = await findV2Entry(client, name);
  if (entry.status === V2_STATUS.REGISTERED) {
    if (entry.owner && isAddressEqual(entry.owner, owner)) {
      report.push({ step: "register", skipped: true, detail: `${name} already registered to ${owner}` });
      return { name, already: true };
    }
    throw new Error(`${name} is already registered to ${entry.owner ?? "another account"}`);
  }

  const [base, premium] = await client.readContract({
    address: ENSV2_SEPOLIA.registrar,
    abi: ethRegistrarAbi,
    functionName: "getRegisterPrice",
    args: [label, duration, ENSV2_SEPOLIA.paymentToken],
  });
  const price = base + premium;

  const balance = await client.readContract({
    address: ENSV2_SEPOLIA.paymentToken,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [owner],
  });
  if (balance < price) {
    const data = encodeFunctionData({
      abi: erc20Abi,
      functionName: "mint",
      args: [owner, price * 2n],
    });
    await sendAndWait(client, wallet, { to: ENSV2_SEPOLIA.paymentToken, data }, "usdc.mint", report, `${price * 2n} MockUSDC`);
  }
  const allowance = await client.readContract({
    address: ENSV2_SEPOLIA.paymentToken,
    abi: erc20Abi,
    functionName: "allowance",
    args: [owner, ENSV2_SEPOLIA.registrar],
  });
  if (allowance < price) {
    const data = encodeFunctionData({
      abi: erc20Abi,
      functionName: "approve",
      args: [ENSV2_SEPOLIA.registrar, price],
    });
    await sendAndWait(client, wallet, { to: ENSV2_SEPOLIA.paymentToken, data }, "usdc.approve", report);
  }

  const secret = keccak256(encodeFunctionData({
    abi: [{ type: "function", name: "x", inputs: [{ type: "string" }], outputs: [], stateMutability: "pure" }],
    functionName: "x",
    args: [`continuum-${label}-${Date.now()}-${Math.random()}`],
  }));
  const commitment = await client.readContract({
    address: ENSV2_SEPOLIA.registrar,
    abi: ethRegistrarAbi,
    functionName: "makeCommitment",
    args: [label, owner, secret, zeroAddress, resolver, duration, zeroHash],
  });
  const commitData = encodeFunctionData({ abi: ethRegistrarAbi, functionName: "commit", args: [commitment] });
  const commitHash = await sendAndWait(client, wallet, { to: ENSV2_SEPOLIA.registrar, data: commitData }, "register.commit", report);
  const commitReceipt = await client.getTransactionReceipt({ hash: commitHash });
  const commitBlock = await client.getBlock({ blockNumber: commitReceipt.blockNumber });

  // Wall-clock waits are not enough: the reveal is valid only once a mined block (as seen by
  // this RPC, which can lag) has timestamp >= commitTime + MIN_COMMITMENT_AGE. Poll blocks,
  // then simulate and retry while the registrar still says CommitmentTooNew.
  const validFrom = commitBlock.timestamp + 61n;
  for (;;) {
    const latest = await client.getBlock();
    if (latest.timestamp >= validFrom) break;
    const waitMs = Number(validFrom - latest.timestamp) * 1000 + 3000;
    report.push({ step: "register.wait", detail: `waiting ~${Math.ceil(waitMs / 1000)}s for the commit/reveal window` });
    await new Promise((r) => setTimeout(r, Math.min(waitMs, 20_000)));
  }

  const registerData = encodeFunctionData({
    abi: ethRegistrarAbi,
    functionName: "register",
    args: [label, owner, secret, zeroAddress, resolver, duration, ENSV2_SEPOLIA.paymentToken, zeroHash],
  });
  for (let attempt = 0; ; attempt++) {
    try {
      await client.simulateContract({
        account: owner as never,
        address: ENSV2_SEPOLIA.registrar,
        abi: ethRegistrarAbi,
        functionName: "register",
        args: [label, owner, secret, zeroAddress, resolver, duration, ENSV2_SEPOLIA.paymentToken, zeroHash],
      });
      break;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("0x6be614e3") && attempt < 6) {
        await new Promise((r) => setTimeout(r, 15_000));
        continue;
      }
      throw new Error(`register simulation failed for ${name}: ${msg.slice(0, 300)}`);
    }
  }
  await sendAndWait(client, wallet, { to: ENSV2_SEPOLIA.registrar, data: registerData }, "register.reveal", report, `${name} registered`);
  return { name, already: false };
}

/** Deploy the parent's UserRegistry subregistry and point the name at it. */
export async function ensureSubregistry(opts: {
  client: PublicClient;
  wallet: Wallet;
  parentName: string;
  report: Report;
}): Promise<Address> {
  const { client, wallet, parentName, report } = opts;
  const entry = await findV2Entry(client, parentName);
  if (entry.status !== V2_STATUS.REGISTERED || !entry.registry || entry.tokenId == null) {
    throw new Error(`${parentName} must be registered before deploying a subregistry`);
  }
  const label = normalize(parentName).split(".")[0]!;
  const existing = await client.readContract({
    address: entry.registry,
    abi: v2RegistryAbi,
    functionName: "getSubregistry",
    args: [label],
  });
  if (!isAddressEqual(existing, zeroAddress)) {
    report.push({ step: "subregistry.deploy", skipped: true, detail: `subregistry already set at ${existing}` });
    return existing;
  }

  const deployer = wallet.account.address;
  const salt = defaultUserRegistrySalt(parentName);
  // Proxy address depends only on (factory, deployer, salt), not on the implementation.
  const { address: subregistry } = await computeOwnedResolverAddress({
    client,
    factory: ENSV2_SEPOLIA.resolverFactory,
    deployer,
    owner: deployer,
    salt,
  });
  const existingCode = await client.getCode({ address: subregistry });
  if (existingCode && existingCode !== "0x") {
    report.push({ step: "subregistry.deploy", skipped: true, detail: `subregistry already deployed at ${subregistry}` });
  } else {
    const initData = encodeFunctionData({
      abi: userRegistryAbi,
      functionName: "initialize",
      args: [[{ account: deployer, roleBitmap: ALL_ROLES }]],
    });
    const data = encodeFunctionData({
      abi: verifiableFactoryAbi,
      functionName: "deployProxy",
      args: [ENSV2_SEPOLIA.subregistryImplementation, salt, initData],
    });
    await sendAndWait(client, wallet, { to: ENSV2_SEPOLIA.resolverFactory, data }, "subregistry.deploy", report, `subregistry ${subregistry}`);
  }

  const setData = encodeFunctionData({
    abi: v2RegistryAbi,
    functionName: "setSubregistry",
    args: [entry.tokenId, subregistry],
  });
  await sendAndWait(client, wallet, { to: entry.registry, data: setData }, "subregistry.set", report);
  return subregistry;
}

/** Create `label.parentName` owned by `owner` with `resolver`, via the parent subregistry. */
export async function ensureSubname(opts: {
  client: PublicClient;
  wallet: Wallet; // parent owner with registrar role on the subregistry
  subname: string;
  owner: Address;
  resolver: Address;
  report: Report;
}): Promise<void> {
  const { client, wallet, subname, owner, resolver, report } = opts;
  const name = normalize(subname);
  const dot = name.indexOf(".");
  const label = name.slice(0, dot);
  const parentName = name.slice(dot + 1);

  const existing = await findV2Entry(client, name);
  if (existing.status === V2_STATUS.REGISTERED) {
    if (existing.owner && isAddressEqual(existing.owner, owner)) {
      report.push({ step: "subname.create", skipped: true, detail: `${name} already registered to ${owner}` });
      return;
    }
    throw new Error(`${name} is already registered to ${existing.owner ?? "another account"}`);
  }
  const parentEntry = await findV2Entry(client, parentName);
  if (parentEntry.status !== V2_STATUS.REGISTERED || !parentEntry.expiry) {
    throw new Error(`parent ${parentName} is not registered`);
  }
  const subregistry = await opts.client.readContract({
    address: parentEntry.registry!,
    abi: v2RegistryAbi,
    functionName: "getSubregistry",
    args: [normalize(parentName).split(".")[0]!],
  });
  if (isAddressEqual(subregistry, zeroAddress)) throw new Error(`${parentName} has no subregistry`);

  const data = encodeFunctionData({
    abi: v2RegistryAbi,
    functionName: "register",
    args: [label, owner, zeroAddress, resolver, V2_DEFAULT_OWNER_ROLE_BITMAP, parentEntry.expiry],
  });
  await sendAndWait(client, wallet, { to: subregistry, data }, "subname.create", report, `${name} owned by ${owner}`);
}

export interface TextRecord {
  key: string;
  value: string;
  /** Write only when the record is empty: live values are maintained by the recovery flow. */
  initOnly?: boolean;
}

/**
 * Write text records on `resolver` for `name`, diffed against live state so re-runs only send
 * changes. `extraCalls` are appended as-is (e.g. setAddress/setData encodings).
 */
export async function ensureRecords(opts: {
  client: PublicClient;
  wallet: Wallet;
  name: string;
  resolver: Address;
  texts: TextRecord[];
  extraCalls?: Hex[];
  report: Report;
}): Promise<void> {
  const { client, wallet, name, resolver, texts, report } = opts;
  const changed: TextRecord[] = [];
  for (const t of texts) {
    const current = await readText(client, name, t.key).catch(() => null);
    // initOnly records (execution, version, status, treasury) are set once; after that the recovery
    // flow owns them, so a setup re-run from another environment can never roll them back.
    if (t.initOnly && current && process.env.ENS_SETUP_FORCE !== "1") continue;
    if (current !== t.value) changed.push(t);
  }
  const calls: Hex[] = [
    ...changed.map((t) =>
      encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setText",
        args: [dnsEncode(name), t.key, t.value],
      }),
    ),
    ...(opts.extraCalls ?? []),
  ];
  if (calls.length === 0) {
    report.push({ step: "records.set", skipped: true, detail: `${name}: all records already up to date` });
    return;
  }
  await sendAndWait(
    client,
    wallet,
    { to: resolver, data: encodeMulticall(calls) },
    "records.set",
    report,
    `${name}: ${changed.map((t) => t.key).join(", ")}${opts.extraCalls?.length ? ` (+${opts.extraCalls.length} non-text)` : ""}`,
  );
}

/**
 * EAC delegation: grant `operator` ROLE_SET_TEXT on each delegated key's resource plus
 * ROLE_SET_ADDRESS on the Hedera coinType (so the execution address record tracks rotations),
 * on names served by this resolver. Granting requires the caller to hold the admin role
 * (the resolver owner has ALL_ROLES from initialize).
 */
export async function ensureOperatorDelegation(opts: {
  client: PublicClient;
  wallet: Wallet; // resolver owner (the agent's ENS controller)
  resolver: Address;
  operator: Address;
  /** coinType for the execution address record (Hedera testnet: evmCoinType(296)) */
  executionCoinType: bigint;
  report: Report;
}): Promise<void> {
  const { client, wallet, resolver, operator, report } = opts;
  const calls: Hex[] = [];
  for (const key of OPERATOR_DELEGATED_KEYS) {
    const has = await client.readContract({
      address: resolver,
      abi: permissionedResolverAbi,
      functionName: "hasRoles",
      args: [keyResource(key), ROLE_SET_TEXT, operator],
    });
    if (!has) {
      calls.push(
        encodeFunctionData({
          abi: permissionedResolverAbi,
          functionName: "grantSetterRoles",
          args: [setterCalldataForTextKey(key), operator],
        }),
      );
    }
  }
  const hasAddr = await client.readContract({
    address: resolver,
    abi: permissionedResolverAbi,
    functionName: "hasRoles",
    args: [coinTypeResource(opts.executionCoinType), ROLE_SET_ADDRESS, operator],
  });
  if (!hasAddr) {
    calls.push(
      encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "grantSetterRoles",
        args: [setterCalldataForCoinType(opts.executionCoinType), operator],
      }),
    );
  }
  if (calls.length === 0) {
    report.push({ step: "eac.grant", skipped: true, detail: `operator ${operator} already holds all delegated roles` });
    return;
  }
  await sendAndWait(
    client,
    wallet,
    { to: resolver, data: encodeMulticall(calls) },
    "eac.grant",
    report,
    `granted ${operator} setText on: ${OPERATOR_DELEGATED_KEYS.join(", ")} + setAddress on coinType ${opts.executionCoinType}`,
  );
}

/** First available label from the candidates (or the one forced via env CONTINUUM_ENS_NAME). */
export async function pickLabel(client: PublicClient, candidates: string[]): Promise<string> {
  const forced = env.opt("CONTINUUM_ENS_NAME");
  if (forced) {
    const label = forced.replace(/\.eth$/, "");
    return label;
  }
  for (const label of candidates) {
    const available = await client.readContract({
      address: ENSV2_SEPOLIA.registrar,
      abi: ethRegistrarAbi,
      functionName: "isAvailable",
      args: [label],
    });
    if (available) return label;
  }
  throw new Error(`none of the candidate names are available: ${candidates.join(", ")}`);
}
