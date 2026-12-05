/**
 * Typed viem client for ContinuumVault on Hedera testnet (EVM, chainId 296).
 * Amounts in contract calls are tinybars (1 HBAR = 1e8 tinybars).
 * JSON-RPC `value` fields are weibars (1 HBAR = 1e18 weibars), so native
 * balances are converted with / 1e10.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  decodeErrorResult,
  encodeFunctionData,
  http,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";
import {
  env,
  hashscanTxUrl,
  sha256Hex,
  type ExecutorVaultClient,
  type EvmAddress,
  type GuardianVaultClient,
  type TxRef,
  type VaultState,
} from "@continuum/shared";

// ---------- ABI ----------

export const vaultAbi = [
  {
    type: "constructor",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_recoveryAuthority", type: "address" },
      { name: "_guardian", type: "address" },
      { name: "_executor", type: "address" },
      { name: "_perTxLimit", type: "uint256" },
      { name: "_dailyLimit", type: "uint256" },
      { name: "_allowed", type: "address[]" },
    ],
  },
  { type: "receive", stateMutability: "payable" },
  // views
  { type: "function", name: "executor", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "guardian", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "recoveryAuthority", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "pendingGuardian", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  {
    type: "function",
    name: "pendingRecoveryAuthority",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "address" }],
  },
  { type: "function", name: "credentialVersion", stateMutability: "view", inputs: [], outputs: [{ type: "uint64" }] },
  { type: "function", name: "frozen", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { type: "function", name: "frozenByRecovery", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { type: "function", name: "perTxLimit", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "dailyLimit", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "spentToday", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  {
    type: "function",
    name: "isAllowedRecipient",
    stateMutability: "view",
    inputs: [{ name: "recipient", type: "address" }],
    outputs: [{ type: "bool" }],
  },
  { type: "function", name: "allowedRecipients", stateMutability: "view", inputs: [], outputs: [{ type: "address[]" }] },
  {
    type: "function",
    name: "isRevoked",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "bool" }],
  },
  // executor
  {
    type: "function",
    name: "pay",
    stateMutability: "nonpayable",
    inputs: [
      { name: "recipient", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "memo", type: "string" },
    ],
    outputs: [],
  },
  // guardian or recovery
  {
    type: "function",
    name: "freeze",
    stateMutability: "nonpayable",
    inputs: [{ name: "reason", type: "string" }],
    outputs: [],
  },
  {
    type: "function",
    name: "revokeExecutor",
    stateMutability: "nonpayable",
    inputs: [{ name: "reason", type: "string" }],
    outputs: [],
  },
  {
    type: "function",
    name: "rotateExecutor",
    stateMutability: "nonpayable",
    inputs: [
      { name: "replacement", type: "address" },
      { name: "reason", type: "string" },
    ],
    outputs: [],
  },
  // recovery only
  { type: "function", name: "unfreeze", stateMutability: "nonpayable", inputs: [], outputs: [] },
  {
    type: "function",
    name: "setGuardian",
    stateMutability: "nonpayable",
    inputs: [{ name: "guardian", type: "address" }],
    outputs: [],
  },
  { type: "function", name: "acceptGuardian", stateMutability: "nonpayable", inputs: [], outputs: [] },
  {
    type: "function",
    name: "setRecoveryAuthority",
    stateMutability: "nonpayable",
    inputs: [{ name: "recoveryAuthority", type: "address" }],
    outputs: [],
  },
  { type: "function", name: "acceptRecoveryAuthority", stateMutability: "nonpayable", inputs: [], outputs: [] },
  {
    type: "function",
    name: "setLimits",
    stateMutability: "nonpayable",
    inputs: [
      { name: "perTxLimit", type: "uint256" },
      { name: "dailyLimit", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "setRecipientAllowed",
    stateMutability: "nonpayable",
    inputs: [
      { name: "recipient", type: "address" },
      { name: "allowed", type: "bool" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "sweep",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  // events
  {
    type: "event",
    name: "ExecutorAuthorized",
    inputs: [
      { name: "executor", type: "address", indexed: true },
      { name: "credentialVersion", type: "uint64", indexed: true },
      { name: "by", type: "address", indexed: true },
    ],
  },
  {
    type: "event",
    name: "ExecutorRevoked",
    inputs: [
      { name: "executor", type: "address", indexed: true },
      { name: "credentialVersion", type: "uint64", indexed: true },
      { name: "by", type: "address", indexed: true },
      { name: "reason", type: "string", indexed: false },
    ],
  },
  {
    type: "event",
    name: "ExecutorRotated",
    inputs: [
      { name: "previous", type: "address", indexed: true },
      { name: "replacement", type: "address", indexed: true },
      { name: "credentialVersion", type: "uint64", indexed: false },
      { name: "by", type: "address", indexed: true },
      { name: "reason", type: "string", indexed: false },
    ],
  },
  {
    type: "event",
    name: "Frozen",
    inputs: [
      { name: "by", type: "address", indexed: true },
      { name: "reason", type: "string", indexed: false },
    ],
  },
  { type: "event", name: "Unfrozen", inputs: [{ name: "by", type: "address", indexed: true }] },
  {
    type: "event",
    name: "GuardianChanged",
    inputs: [
      { name: "previous", type: "address", indexed: true },
      { name: "guardian", type: "address", indexed: true },
    ],
  },
  {
    type: "event",
    name: "RecoveryAuthorityChanged",
    inputs: [
      { name: "previous", type: "address", indexed: true },
      { name: "recoveryAuthority", type: "address", indexed: true },
    ],
  },
  {
    type: "event",
    name: "GuardianNominated",
    inputs: [
      { name: "previous", type: "address", indexed: true },
      { name: "nominee", type: "address", indexed: true },
    ],
  },
  {
    type: "event",
    name: "RecoveryAuthorityNominated",
    inputs: [
      { name: "previous", type: "address", indexed: true },
      { name: "nominee", type: "address", indexed: true },
    ],
  },
  {
    type: "event",
    name: "LimitsChanged",
    inputs: [
      { name: "perTxLimit", type: "uint256", indexed: false },
      { name: "dailyLimit", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "RecipientAllowed",
    inputs: [
      { name: "recipient", type: "address", indexed: true },
      { name: "allowed", type: "bool", indexed: false },
    ],
  },
  {
    type: "event",
    name: "Payment",
    inputs: [
      { name: "executor", type: "address", indexed: true },
      { name: "recipient", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
      { name: "memo", type: "string", indexed: false },
    ],
  },
  {
    type: "event",
    name: "Deposit",
    inputs: [
      { name: "from", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "Swept",
    inputs: [
      { name: "to", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "DefiAction",
    inputs: [
      { name: "executor", type: "address", indexed: true },
      { name: "action", type: "bytes32", indexed: true },
      { name: "target", type: "address", indexed: true },
      { name: "amountIn", type: "uint256", indexed: false },
      { name: "amountOut", type: "uint256", indexed: false },
    ],
  },
  // errors (so viem decodes reverts)
  { type: "error", name: "NotExecutor", inputs: [] },
  { type: "error", name: "NotGuardian", inputs: [] },
  { type: "error", name: "NotRecoveryAuthority", inputs: [] },
  { type: "error", name: "NotGuardianOrRecovery", inputs: [] },
  { type: "error", name: "VaultFrozen", inputs: [] },
  { type: "error", name: "RecipientNotAllowed", inputs: [{ name: "recipient", type: "address" }] },
  {
    type: "error",
    name: "PerTxLimitExceeded",
    inputs: [
      { name: "amount", type: "uint256" },
      { name: "limit", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "DailyLimitExceeded",
    inputs: [
      { name: "wouldSpend", type: "uint256" },
      { name: "limit", type: "uint256" },
    ],
  },
  { type: "error", name: "InvalidExecutor", inputs: [] },
  { type: "error", name: "InvalidLimits", inputs: [] },
  { type: "error", name: "InvalidRole", inputs: [] },
  { type: "error", name: "TransferFailed", inputs: [] },
] as const;

export const vaultAbiHash = sha256Hex(JSON.stringify(vaultAbi));

// ---------- constants ----------

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEPLOYMENT_PATH = resolve(PACKAGE_DIR, "deployments/hedera-testnet.json");
/** Explicit gas limits: Hedera charges ~80% of the limit, so keep them realistic. */
export const GAS = {
  call: 500_000n,
  deploy: 3_000_000n,
  transfer: 200_000n,
} as const;

const WEIBARS_PER_TINYBAR = 10_000_000_000n; // 1e18 / 1e8

export const tinybarsToWeibars = (t: bigint): bigint => t * WEIBARS_PER_TINYBAR;
export const weibarsToTinybars = (w: bigint): bigint => w / WEIBARS_PER_TINYBAR;

// ---------- deployment ----------

export interface VaultDeployment {
  vault: EvmAddress;
  deployTx: string;
  deployedAt: string;
  constructorArgs: {
    recoveryAuthority: EvmAddress;
    guardian: EvmAddress;
    executor: EvmAddress;
    perTxLimit: string;
    dailyLimit: string;
    allowedRecipients: EvmAddress[];
  };
  abiHash: string;
}

export function loadDeployment(path: string = DEPLOYMENT_PATH): VaultDeployment {
  return JSON.parse(readFileSync(path, "utf8")) as VaultDeployment;
}

// ---------- clients ----------

function pkToAccount(pkHex: string) {
  const hex = pkHex.startsWith("0x") ? pkHex : `0x${pkHex}`;
  return privateKeyToAccount(hex as Hex);
}

function pub() {
  return createPublicClient({
    chain: hederaTestnet,
    transport: http(env.hederaRpcUrl()),
  });
}

function walletFor(pkHex: string) {
  const account = pkToAccount(pkHex);
  const wallet = createWalletClient({
    account,
    chain: hederaTestnet,
    transport: http(env.hederaRpcUrl()),
  });
  return { account, wallet };
}

// ---------- mirror node ----------

interface MirrorContractResult {
  timestamp?: string;
  result?: string; // "SUCCESS" | ...
  error_message?: string | null; // hex-encoded revert data
}

async function fetchMirrorResult(evmHash: string, attempts = 6): Promise<MirrorContractResult | undefined> {
  const base = env.mirrorNodeUrl().replace(/\/$/, "");
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(`${base}/api/v1/contracts/results/${evmHash}`);
      if (res.ok) return (await res.json()) as MirrorContractResult;
    } catch {
      // mirror lags the relay by a few seconds; retry
    }
    await new Promise((r) => setTimeout(r, 2500));
  }
  return undefined;
}

function decodeErrorMessage(hexMessage: string | null | undefined): string | undefined {
  if (!hexMessage) return undefined;
  const data = (hexMessage.startsWith("0x") ? hexMessage : `0x${hexMessage}`) as Hex;
  try {
    const decoded = decodeErrorResult({ abi: vaultAbi, data });
    const args = decoded.args?.length ? `(${decoded.args.map(String).join(", ")})` : "";
    return `${decoded.errorName}${args}`;
  } catch {
    return data;
  }
}

// ---------- tx helper ----------

async function sendAndRef(
  pkHex: string,
  build: (ctx: {
    account: ReturnType<typeof pkToAccount>;
    wallet: ReturnType<typeof createWalletClient>;
  }) => Promise<Hex>,
  description?: string,
): Promise<TxRef> {
  const { account, wallet } = walletFor(pkHex);
  const hash = await build({ account, wallet });
  const receipt = await pub().waitForTransactionReceipt({ hash });
  const mirror = await fetchMirrorResult(hash);
  const status: TxRef["status"] = receipt.status === "success" ? "success" : "reverted";
  const errorMessage = status === "reverted" ? decodeErrorMessage(mirror?.error_message) : undefined;
  return {
    network: "hedera-testnet",
    id: hash,
    evmHash: hash,
    url: hashscanTxUrl(hash),
    status,
    description: errorMessage ? `${description ?? "tx"} (reverted: ${errorMessage})` : description,
    consensusTimestamp: mirror?.timestamp,
  };
}

type WriteFn = "freeze" | "revokeExecutor" | "rotateExecutor" | "pay";

/** Simulate then send a vault write. Used when a revert should throw locally. */
async function simulateAndSend(
  pkHex: string,
  vault: EvmAddress,
  functionName: WriteFn,
  args: readonly unknown[],
  description: string,
): Promise<TxRef> {
  const { account, wallet } = walletFor(pkHex);
  const publicClient = pub();
  const { request } = await publicClient.simulateContract({
    account,
    address: vault as Address,
    abi: vaultAbi,
    functionName,
    args,
  } as never);
  const hash = await wallet.writeContract({ ...request, gas: GAS.call } as never);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  const mirror = await fetchMirrorResult(hash);
  const status: TxRef["status"] = receipt.status === "success" ? "success" : "reverted";
  const errorMessage = status === "reverted" ? decodeErrorMessage(mirror?.error_message) : undefined;
  return {
    network: "hedera-testnet",
    id: hash,
    evmHash: hash,
    url: hashscanTxUrl(hash),
    status,
    description: errorMessage ? `${description} (reverted: ${errorMessage})` : description,
    consensusTimestamp: mirror?.timestamp,
  };
}

// ---------- read ----------

export async function readVaultState(vault: EvmAddress): Promise<VaultState> {
  const publicClient = pub();
  const read = <T>(functionName: string, args: readonly unknown[] = []) =>
    publicClient.readContract({
      address: vault as Address,
      abi: vaultAbi,
      functionName,
      args,
    } as never) as Promise<T>;

  const [executor, guardian, recoveryAuthority, credentialVersion, frozen, perTxLimit, dailyLimit, spentToday, allowed, balanceWei] =
    await Promise.all([
      read<Address>("executor"),
      read<Address>("guardian"),
      read<Address>("recoveryAuthority"),
      read<bigint>("credentialVersion"),
      read<boolean>("frozen"),
      read<bigint>("perTxLimit"),
      read<bigint>("dailyLimit"),
      read<bigint>("spentToday"),
      read<Address[]>("allowedRecipients"),
      publicClient.getBalance({ address: vault as Address }),
    ]);

  return {
    address: vault,
    network: "hedera-testnet",
    balance: weibarsToTinybars(balanceWei).toString(),
    executor,
    guardian,
    recoveryAuthority,
    credentialVersion: Number(credentialVersion),
    frozen,
    perTxLimit: perTxLimit.toString(),
    dailyLimit: dailyLimit.toString(),
    spentToday: spentToday.toString(),
    allowlistedRecipients: allowed,
    readAt: new Date().toISOString(),
  };
}

// ---------- interface implementations ----------

export function createGuardianClient(pkHex: string): GuardianVaultClient {
  return {
    readState: (vault) => readVaultState(vault),
    freeze: (vault, reason) => simulateAndSend(pkHex, vault, "freeze", [reason], "freeze vault"),
    revokeExecutor: (vault, reason) =>
      simulateAndSend(pkHex, vault, "revokeExecutor", [reason], "revoke executor"),
    rotateExecutor: (vault, newExecutor, reason) =>
      simulateAndSend(pkHex, vault, "rotateExecutor", [newExecutor, reason], `rotate executor to ${newExecutor}`),
  };
}

export interface ExecutorClientOptions {
  /** Skip simulation and send with an explicit gas limit, so a forbidden call
   * produces a REAL reverted transaction on chain (returned as status "reverted"). */
  forceSend?: boolean;
}

export interface ContinuumExecutorVaultClient extends ExecutorVaultClient {
  pay(
    vault: EvmAddress,
    recipient: EvmAddress,
    amountTinybars: bigint,
    memo: string,
    opts?: ExecutorClientOptions,
  ): Promise<TxRef>;
}

export function createExecutorClient(pkHex: string): ContinuumExecutorVaultClient {
  const { account } = walletFor(pkHex);
  return {
    address: account.address,
    async pay(vault, recipient, amountTinybars, memo, opts) {
      if (opts?.forceSend) {
        const data = encodeFunctionData({
          abi: vaultAbi,
          functionName: "pay",
          args: [recipient as Address, amountTinybars, memo],
        });
        return sendAndRef(
          pkHex,
          ({ wallet }) =>
            wallet.sendTransaction({
              account,
              chain: hederaTestnet,
              to: vault as Address,
              data,
              gas: GAS.call,
            }),
          `pay ${amountTinybars} tinybars to ${recipient} (forceSend)`,
        );
      }
      return simulateAndSend(pkHex, vault, "pay", [recipient, amountTinybars, memo], `pay ${amountTinybars} tinybars to ${recipient}`);
    },
  };
}
