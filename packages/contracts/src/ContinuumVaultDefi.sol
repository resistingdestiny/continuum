// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ContinuumVault} from "./ContinuumVault.sol";
import {RollingWindow} from "./RollingWindow.sol";

/// @notice Uniswap-V2 style router surface used by SaucerSwap V1 on Hedera.
interface ISaucerV1Router {
    function swapExactETHForTokens(uint256 amountOutMin, address[] calldata path, address to, uint256 deadline)
        external
        payable
        returns (uint256[] memory amounts);
    function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to, uint256 deadline)
        external
        returns (uint256[] memory amounts);
}

/// @notice Hedera Token Service system contract at 0x167.
interface IHederaTokenService {
    function associateToken(address account, address token) external returns (int64);
    function approve(address token, address spender, uint256 amount) external returns (int64);
}

/// @title ContinuumVaultDefi
/// @notice Extends ContinuumVault with guard-railed DeFi swaps through allowlisted routers.
///  - The recovery authority allowlists routers and swappable tokens.
///  - The executor can only swap through allowlisted routers, along paths made of
///    allowlisted tokens (in any order), with output always back to the vault. HBAR->token swaps consume the same tinybar per-tx / daily limits as payments.
///    Token->hbar swaps consume a separate per-token daily limit (`tokenDailyLimit`,
///    token-denominated, own rolling 24 hour window with the same hourly buckets as the HBAR
///    limit, no per-transaction cap) set by the recovery
///    authority; a token without a limit set cannot be swapped back to HBAR (default deny).
///    Removing a token from the allowlist keeps its daily limit and its window spend: allowing
///    it again brings both back, so the recovery authority should re-check the limit then.
///  - The guardian's freeze also halts swaps. The guardian cannot move funds directly,
///    but it can install an executor that can (see ContinuumVault's guardian bound).
///  - Per-token daily limits are set in the constructor, so a deploy needs no signature
///    from the recovery authority. The recovery authority can recover the vault's fungible
///    token balances with sweepToken (on Hedera the recipient must be associated with the
///    token; NFTs are not covered).
/// @dev minOut must be non-zero and is computed off-chain from a fresh quote with max
/// slippage. That floor protects an executor acting for the owner only: an executor key
/// outside the owner's control (taken from the agent, or installed through the guardian
/// role) can pass whatever minOut the pool currently gives, including after a third party
/// has moved the price, so value can pass to that third party through the swap. The loss is bounded by the per-tx/daily
/// HBAR limits on the way in and by the per-token rolling limit on the way out, until the
/// recovery authority freezes the vault. A router-quote floor checked on chain would not
/// change this, since it reads the same pool.
contract ContinuumVaultDefi is ContinuumVault {
    bytes32 public constant ACTION_SWAP_HBAR_FOR_TOKENS = bytes32("SWAP_HBAR_FOR_TOKENS");
    bytes32 public constant ACTION_SWAP_TOKENS_FOR_HBAR = bytes32("SWAP_TOKENS_FOR_HBAR");

    IHederaTokenService private constant HTS = IHederaTokenService(address(0x167));
    int64 private constant HTS_SUCCESS = 22;
    int64 private constant HTS_ALREADY_ASSOCIATED = 194;

    mapping(address => bool) public isAllowedRouter;
    mapping(address => bool) public isAllowedToken;
    address[] private _allowedRouters;
    address[] private _allowedTokens;

    /// @notice per-token swap-out budget for any 24 hour interval, in the token's smallest units
    mapping(address => uint256) public tokenDailyLimit;
    /// @dev per-token rolling-window total and the hour it was last updated at (same slots as
    /// the former UTC-day total and day index); buckets appended below
    mapping(address => uint256) private _tokenSpent;
    mapping(address => uint256) private _tokenWindowHour;
    /// @dev per-token hourly buckets of the rolling window
    mapping(address => RollingWindow.Bucket[25]) private _tokenBuckets;

    event RouterAllowed(address indexed router, bool allowed);
    event TokenAllowed(address indexed token, bool allowed);
    event TokenLimitChanged(address indexed token, uint256 perDay);
    event TokenSwept(address indexed token, address indexed to, uint256 amount);

    error RouterNotAllowed(address router);
    error TokenNotAllowed(address token);
    error InvalidPath();
    error DeadlineExpired();
    error MinOutRequired();
    error TokenDailyLimitExceeded(uint256 wouldSpend, uint256 limit);
    error NotExecutorOrRecovery();
    error HtsCallFailed(int64 responseCode);
    error TokenTransferFailed(address token);
    error TokenLimitsLength();
    error DuplicateToken(address token);

    constructor(
        address _recoveryAuthority,
        address _guardian,
        address _executor,
        uint256 _perTxLimit,
        uint256 _dailyLimit,
        address[] memory _allowed,
        address[] memory _routers,
        address[] memory _tokens,
        uint256[] memory _tokenLimits
    ) ContinuumVault(_recoveryAuthority, _guardian, _executor, _perTxLimit, _dailyLimit, _allowed) {
        if (_tokenLimits.length != _tokens.length) revert TokenLimitsLength();
        for (uint256 i = 0; i < _routers.length; i++) {
            _setRouterAllowed(_routers[i], true);
        }
        for (uint256 i = 0; i < _tokens.length; i++) {
            if (isAllowedToken[_tokens[i]]) revert DuplicateToken(_tokens[i]);
            _setTokenAllowed(_tokens[i], true);
            if (_tokenLimits[i] != 0) {
                tokenDailyLimit[_tokens[i]] = _tokenLimits[i];
                emit TokenLimitChanged(_tokens[i], _tokenLimits[i]);
            }
        }
    }

    modifier onlyExecutorOrRecovery() {
        if (msg.sender != executor && msg.sender != recoveryAuthority) revert NotExecutorOrRecovery();
        _;
    }

    function allowedRouters() external view returns (address[] memory) {
        return _allowedRouters;
    }

    function allowedTokens() external view returns (address[] memory) {
        return _allowedTokens;
    }

    function setRouterAllowed(address router, bool allowed) external onlyRecovery {
        _setRouterAllowed(router, allowed);
    }

    function setTokenAllowed(address token, bool allowed) external onlyRecovery {
        _setTokenAllowed(token, allowed);
    }

    /// @notice Set the budget (token smallest units) for swapping `token` back to HBAR in any
    /// 24 hour interval. Zero (the default) denies token->hbar swaps of that token. Lowering
    /// it below the current window spend blocks further sales until that spend expires.
    function setTokenLimit(address token, uint256 perDay) external onlyRecovery {
        if (!isAllowedToken[token]) revert TokenNotAllowed(token);
        tokenDailyLimit[token] = perDay;
        emit TokenLimitChanged(token, perDay);
    }

    /// @notice Token units counted against `tokenDailyLimit` in the rolling window now: spend
    /// made in the current clock hour and the previous 24 (the last 24 to 25 hours).
    function currentTokenSpent(address token) external view returns (uint256) {
        return RollingWindow.totalAt(
            _tokenBuckets[token], _tokenSpent[token], _tokenWindowHour[token], RollingWindow.currentHour()
        );
    }

    /// @notice Recovery authority moves `amount` of any token the vault holds to `to`.
    /// The token counterpart of sweep(): works whether or not the vault is frozen, and
    /// for tokens that are not (or no longer) allowlisted. HTS tokens are moved through
    /// their ERC-20 facade; `to` must be able to receive the token.
    function sweepToken(address token, address to, uint256 amount) external nonReentrant onlyRecovery {
        if (to == address(0)) revert TransferFailed();
        // A call to an address without code succeeds and returns nothing; refuse it so a
        // sweep of a non-token cannot report a transfer that never happened. HTS token
        // facades have code (EXTCODESIZE 23 on Hedera testnet).
        if (token.code.length == 0) revert TokenTransferFailed(token);
        (bool ok, bytes memory ret) = token.call(abi.encodeWithSelector(0xa9059cbb, to, amount));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TokenTransferFailed(token);
        emit TokenSwept(token, to, amount);
    }

    /// @notice Associate the vault with an HTS token so it can receive swap output.
    /// Callable by the recovery authority or the executor; token must be allowlisted.
    function associateToken(address token) external onlyExecutorOrRecovery {
        if (!isAllowedToken[token]) revert TokenNotAllowed(token);
        int64 rc = HTS.associateToken(address(this), token);
        if (rc != HTS_SUCCESS && rc != HTS_ALREADY_ASSOCIATED) revert HtsCallFailed(rc);
    }

    /// @notice Swap vault HBAR (tinybars) for an allowlisted token; output stays in the vault.
    /// `minOut` is the slippage floor from a fresh off-chain quote and must be non-zero.
    function swapExactHbarForTokens(address router, uint256 amountIn, uint256 minOut, address[] calldata path, uint256 deadline)
        external
        nonReentrant
        returns (uint256 amountOut)
    {
        _requireExecutorActive();
        _checkSwap(router, path, deadline);
        if (minOut == 0) revert MinOutRequired();
        _consumeLimits(amountIn);
        uint256[] memory amounts =
            ISaucerV1Router(router).swapExactETHForTokens{value: amountIn}(minOut, path, address(this), deadline);
        amountOut = amounts[amounts.length - 1];
        emit DefiAction(msg.sender, ACTION_SWAP_HBAR_FOR_TOKENS, path[path.length - 1], amountIn, amountOut);
    }

    /// @notice Swap an allowlisted token held by the vault back to HBAR; output stays in the vault.
    /// Consumes the token-denominated `tokenDailyLimit`, not the tinybar payment limits.
    function swapExactTokensForHbar(address router, uint256 amountIn, uint256 minOut, address[] calldata path, uint256 deadline)
        external
        nonReentrant
        returns (uint256 amountOut)
    {
        _requireExecutorActive();
        _checkSwap(router, path, deadline);
        if (minOut == 0) revert MinOutRequired();
        _consumeTokenLimit(path[0], amountIn);
        int64 rc = HTS.approve(path[0], router, amountIn);
        if (rc != HTS_SUCCESS) revert HtsCallFailed(rc);
        uint256[] memory amounts = ISaucerV1Router(router).swapExactTokensForETH(amountIn, minOut, path, address(this), deadline);
        amountOut = amounts[amounts.length - 1];
        // clear the allowance so the router never retains a standing approval
        int64 rc2 = HTS.approve(path[0], router, 0);
        if (rc2 != HTS_SUCCESS) revert HtsCallFailed(rc2);
        emit DefiAction(msg.sender, ACTION_SWAP_TOKENS_FOR_HBAR, path[0], amountIn, amountOut);
    }

    function _checkSwap(address router, address[] calldata path, uint256 deadline) internal view {
        if (!isAllowedRouter[router]) revert RouterNotAllowed(router);
        if (path.length < 2) revert InvalidPath();
        if (deadline < block.timestamp) revert DeadlineExpired();
        for (uint256 i = 0; i < path.length; i++) {
            if (!isAllowedToken[path[i]]) revert TokenNotAllowed(path[i]);
        }
    }

    /// @dev Enforce the token's rolling 24 hour window for `amount` (same rules as the HBAR window).
    function _consumeTokenLimit(address token, uint256 amount) internal {
        uint256 limit = tokenDailyLimit[token];
        uint256 hour = RollingWindow.currentHour();
        RollingWindow.Bucket[25] storage buckets = _tokenBuckets[token];
        uint256 spent = RollingWindow.totalAt(buckets, _tokenSpent[token], _tokenWindowHour[token], hour);
        if (spent + amount > limit) revert TokenDailyLimitExceeded(spent + amount, limit);
        RollingWindow.record(buckets, hour, amount);
        _tokenSpent[token] = spent + amount;
        _tokenWindowHour[token] = hour;
    }

    function _setRouterAllowed(address router, bool allowed) internal {
        if (router == address(0)) revert RouterNotAllowed(router);
        bool was = isAllowedRouter[router];
        if (was == allowed) return;
        isAllowedRouter[router] = allowed;
        if (allowed) {
            _allowedRouters.push(router);
        } else {
            _removeFromList(_allowedRouters, router);
        }
        emit RouterAllowed(router, allowed);
    }

    function _setTokenAllowed(address token, bool allowed) internal {
        if (token == address(0)) revert TokenNotAllowed(token);
        bool was = isAllowedToken[token];
        if (was == allowed) return;
        isAllowedToken[token] = allowed;
        if (allowed) {
            _allowedTokens.push(token);
        } else {
            _removeFromList(_allowedTokens, token);
        }
        emit TokenAllowed(token, allowed);
    }

    function _removeFromList(address[] storage list, address value) internal {
        uint256 len = list.length;
        for (uint256 i = 0; i < len; i++) {
            if (list[i] == value) {
                list[i] = list[len - 1];
                list.pop();
                break;
            }
        }
    }
}
