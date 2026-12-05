/**
 * Minimal ABI for the ContinuumVault, mirrored from packages/contracts/src/IContinuumVault.sol.
 * Kept local so this package has no build dependency on the contracts package while its
 * typed client is still in flight. Only the entries the verifier and exercise harness need.
 */
export const VAULT_ABI = [
  // ---- functions ----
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
  { type: "function", name: "executor", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "guardian", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  {
    type: "function",
    name: "recoveryAuthority",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "credentialVersion",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint64" }],
  },
  { type: "function", name: "frozen", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "bool" }] },
  {
    type: "function",
    name: "isRevoked",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "isAllowedRecipient",
    stateMutability: "view",
    inputs: [{ name: "recipient", type: "address" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "allowedRecipients",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address[]" }],
  },
  // ---- events ----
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
    name: "ExecutorAuthorized",
    inputs: [
      { name: "executor", type: "address", indexed: true },
      { name: "credentialVersion", type: "uint64", indexed: true },
      { name: "by", type: "address", indexed: true },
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
    name: "ExecutorRevoked",
    inputs: [
      { name: "executor", type: "address", indexed: true },
      { name: "credentialVersion", type: "uint64", indexed: true },
      { name: "by", type: "address", indexed: true },
      { name: "reason", type: "string", indexed: false },
    ],
  },
  // ---- errors the verifier must recognise on a rejected old-authority call ----
  { type: "error", name: "NotExecutor", inputs: [] },
  { type: "error", name: "RecipientNotAllowed", inputs: [{ name: "recipient", type: "address" }] },
] as const;
