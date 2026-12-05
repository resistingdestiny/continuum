// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ContinuumVault} from "./ContinuumVault.sol";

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
///  - The executor can only swap along allowlisted paths, with output always back to the
///    vault, and every swap consumes the same per-tx / daily limits as payments. For
///    token->hbar swaps `amountIn` is denominated in token units, so the limits act as a
///    per-tx and daily activity budget on the input side of each swap.
///  - The guardian's freeze also halts swaps. The guardian still cannot move funds.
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

    event RouterAllowed(address indexed router, bool allowed);
    event TokenAllowed(address indexed token, bool allowed);

    error RouterNotAllowed(address router);
    error TokenNotAllowed(address token);
    error InvalidPath();
    error DeadlineExpired();
    error NotExecutorOrRecovery();
    error HtsCallFailed(int64 responseCode);

    constructor(
        address _recoveryAuthority,
        address _guardian,
        address _executor,
        uint256 _perTxLimit,
        uint256 _dailyLimit,
        address[] memory _allowed,
        address[] memory _routers,
        address[] memory _tokens
    ) ContinuumVault(_recoveryAuthority, _guardian, _executor, _perTxLimit, _dailyLimit, _allowed) {
        for (uint256 i = 0; i < _routers.length; i++) {
            _setRouterAllowed(_routers[i], true);
        }
        for (uint256 i = 0; i < _tokens.length; i++) {
            _setTokenAllowed(_tokens[i], true);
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

    /// @notice Associate the vault with an HTS token so it can receive swap output.
    /// Callable by the recovery authority or the executor; token must be allowlisted.
    function associateToken(address token) external onlyExecutorOrRecovery {
        if (!isAllowedToken[token]) revert TokenNotAllowed(token);
        int64 rc = HTS.associateToken(address(this), token);
        if (rc != HTS_SUCCESS && rc != HTS_ALREADY_ASSOCIATED) revert HtsCallFailed(rc);
    }

    /// @notice Swap vault HBAR (tinybars) for an allowlisted token; output stays in the vault.
    function swapExactHbarForTokens(address router, uint256 amountIn, uint256 minOut, address[] calldata path, uint256 deadline)
        external
        nonReentrant
        returns (uint256 amountOut)
    {
        _requireExecutorActive();
        _checkSwap(router, path, deadline);
        _consumeLimits(amountIn);
        uint256[] memory amounts =
            ISaucerV1Router(router).swapExactETHForTokens{value: amountIn}(minOut, path, address(this), deadline);
        amountOut = amounts[amounts.length - 1];
        emit DefiAction(msg.sender, ACTION_SWAP_HBAR_FOR_TOKENS, path[path.length - 1], amountIn, amountOut);
    }

    /// @notice Swap an allowlisted token held by the vault back to HBAR; output stays in the vault.
    function swapExactTokensForHbar(address router, uint256 amountIn, uint256 minOut, address[] calldata path, uint256 deadline)
        external
        nonReentrant
        returns (uint256 amountOut)
    {
        _requireExecutorActive();
        _checkSwap(router, path, deadline);
        _consumeLimits(amountIn);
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
