/**
 * ABI of ContinuumVaultDefi (packages/contracts/src/ContinuumVaultDefi.sol) plus the
 * base-vault views the agent reads. Keep in sync with the Solidity source.
 */
import { parseAbi } from "viem";

export const DEFI_VAULT_ABI = parseAbi([
  // base vault views
  "function executor() view returns (address)",
  "function guardian() view returns (address)",
  "function recoveryAuthority() view returns (address)",
  "function credentialVersion() view returns (uint64)",
  "function frozen() view returns (bool)",
  "function perTxLimit() view returns (uint256)",
  "function dailyLimit() view returns (uint256)",
  "function spentToday() view returns (uint256)",
  "function allowedRecipients() view returns (address[])",
  "function pay(address recipient, uint256 amount, string memo)",
  // defi allowlists
  "function isAllowedRouter(address router) view returns (bool)",
  "function isAllowedToken(address token) view returns (bool)",
  "function allowedRouters() view returns (address[])",
  "function allowedTokens() view returns (address[])",
  // defi admin (recovery authority)
  "function setRouterAllowed(address router, bool allowed)",
  "function setTokenAllowed(address token, bool allowed)",
  "function setTokenLimit(address token, uint256 perDay)",
  "function tokenDailyLimit(address token) view returns (uint256)",
  "function currentTokenSpent(address token) view returns (uint256)",
  // defi actions
  "function associateToken(address token)",
  "function swapExactHbarForTokens(address router, uint256 amountIn, uint256 minOut, address[] path, uint256 deadline) returns (uint256 amountOut)",
  "function swapExactTokensForHbar(address router, uint256 amountIn, uint256 minOut, address[] path, uint256 deadline) returns (uint256 amountOut)",
  // events
  "event DefiAction(address indexed executor, bytes32 indexed action, address indexed target, uint256 amountIn, uint256 amountOut)",
  "event RouterAllowed(address indexed router, bool allowed)",
  "event TokenAllowed(address indexed token, bool allowed)",
  "event TokenLimitChanged(address indexed token, uint256 perDay)",
]);
