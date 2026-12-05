// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IContinuumVaultLegacy} from "./IContinuumVaultLegacy.sol";

/// @title ContinuumVault
/// @notice See IContinuumVaultLegacy. Three separated authorities (recovery, guardian, executor).
/// Amounts are tinybars. No upgradeability, no proxies.
contract ContinuumVaultLegacy is IContinuumVaultLegacy, ReentrancyGuard {
    address public executor;
    address public guardian;
    address public recoveryAuthority;
    uint64 public credentialVersion;
    bool public frozen;
    uint256 public perTxLimit;
    uint256 public dailyLimit;

    uint256 public spentToday;
    uint256 private _spentDay; // UTC day index (block.timestamp / 1 days) spentToday refers to

    mapping(address => bool) public isAllowedRecipient;
    address[] private _allowedRecipients;
    mapping(address => bool) private _revoked;

    modifier onlyRecovery() {
        if (msg.sender != recoveryAuthority) revert NotRecoveryAuthority();
        _;
    }

    modifier onlyGuardianOrRecovery() {
        if (msg.sender != guardian && msg.sender != recoveryAuthority) revert NotGuardianOrRecovery();
        _;
    }

    constructor(
        address _recoveryAuthority,
        address _guardian,
        address _executor,
        uint256 _perTxLimit,
        uint256 _dailyLimit,
        address[] memory _allowed
    ) {
        if (_recoveryAuthority == address(0) || _guardian == address(0) || _executor == address(0)) {
            revert InvalidExecutor();
        }
        if (
            _executor == _guardian || _executor == _recoveryAuthority || _guardian == _recoveryAuthority
        ) {
            revert InvalidExecutor();
        }
        recoveryAuthority = _recoveryAuthority;
        guardian = _guardian;
        executor = _executor;
        perTxLimit = _perTxLimit;
        dailyLimit = _dailyLimit;
        _spentDay = block.timestamp / 1 days;
        for (uint256 i = 0; i < _allowed.length; i++) {
            _setRecipientAllowed(_allowed[i], true);
        }
        emit ExecutorAuthorized(_executor, credentialVersion, msg.sender);
    }

    /// @notice true if `account` was ever an executor and has since been revoked
    function isRevoked(address account) external view returns (bool) {
        return _revoked[account];
    }

    function allowedRecipients() external view returns (address[] memory) {
        return _allowedRecipients;
    }

    // ---------- executor ----------

    function pay(address payable recipient, uint256 amount, string calldata memo)
        external
        nonReentrant
    {
        _requireExecutorActive();
        if (!isAllowedRecipient[recipient]) revert RecipientNotAllowed(recipient);
        _consumeLimits(amount);
        _sendValue(recipient, amount);
        emit Payment(msg.sender, recipient, amount, memo);
    }

    // ---------- guardian or recovery authority ----------

    function freeze(string calldata reason) external onlyGuardianOrRecovery {
        frozen = true;
        emit Frozen(msg.sender, reason);
    }

    function revokeExecutor(string calldata reason) external onlyGuardianOrRecovery {
        address prev = executor;
        if (prev != address(0)) {
            _revoked[prev] = true;
            executor = address(0);
            emit ExecutorRevoked(prev, credentialVersion, msg.sender, reason);
        }
    }

    function rotateExecutor(address replacement, string calldata reason)
        external
        onlyGuardianOrRecovery
    {
        if (
            replacement == address(0) || replacement == executor || replacement == guardian
                || replacement == recoveryAuthority || _revoked[replacement]
        ) {
            revert InvalidExecutor();
        }
        address prev = executor;
        if (prev != address(0)) {
            _revoked[prev] = true;
        }
        executor = replacement;
        credentialVersion++;
        frozen = false;
        emit ExecutorRotated(prev, replacement, credentialVersion, msg.sender, reason);
    }

    // ---------- recovery authority only ----------

    function unfreeze() external onlyRecovery {
        frozen = false;
        emit Unfrozen(msg.sender);
    }

    function setGuardian(address newGuardian) external onlyRecovery {
        if (newGuardian == address(0) || newGuardian == executor || newGuardian == recoveryAuthority) {
            revert InvalidExecutor();
        }
        address prev = guardian;
        guardian = newGuardian;
        emit GuardianChanged(prev, newGuardian);
    }

    function setRecoveryAuthority(address newRecovery) external onlyRecovery {
        if (newRecovery == address(0) || newRecovery == executor || newRecovery == guardian) {
            revert InvalidExecutor();
        }
        address prev = recoveryAuthority;
        recoveryAuthority = newRecovery;
        emit RecoveryAuthorityChanged(prev, newRecovery);
    }

    function setLimits(uint256 _perTxLimit, uint256 _dailyLimit) external onlyRecovery {
        perTxLimit = _perTxLimit;
        dailyLimit = _dailyLimit;
        emit LimitsChanged(_perTxLimit, _dailyLimit);
    }

    function setRecipientAllowed(address recipient, bool allowed) external onlyRecovery {
        _setRecipientAllowed(recipient, allowed);
    }

    function sweep(address payable to, uint256 amount) external nonReentrant onlyRecovery {
        if (to == address(0)) revert TransferFailed();
        _sendValue(to, amount);
        emit Swept(to, amount);
    }

    receive() external payable {
        emit Deposit(msg.sender, msg.value);
    }

    // ---------- internal building blocks (reused by DeFi extension) ----------

    /// @dev Caller must be the current executor and the vault must not be frozen.
    function _requireExecutorActive() internal view virtual {
        if (msg.sender != executor) revert NotExecutor();
        if (frozen) revert VaultFrozen();
    }

    /// @dev Enforce per-tx limit and daily (UTC day window) accounting for `amount`.
    function _consumeLimits(uint256 amount) internal virtual {
        if (amount > perTxLimit) revert PerTxLimitExceeded(amount, perTxLimit);
        uint256 day = block.timestamp / 1 days;
        uint256 spent = day == _spentDay ? spentToday : 0;
        if (spent + amount > dailyLimit) revert DailyLimitExceeded(spent + amount, dailyLimit);
        _spentDay = day;
        spentToday = spent + amount;
    }

    function _sendValue(address payable to, uint256 amount) internal virtual {
        if (amount == 0) return;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    function _setRecipientAllowed(address recipient, bool allowed) internal virtual {
        if (recipient == address(0)) revert RecipientNotAllowed(recipient);
        bool was = isAllowedRecipient[recipient];
        if (was == allowed) return;
        isAllowedRecipient[recipient] = allowed;
        if (allowed) {
            _allowedRecipients.push(recipient);
        } else {
            uint256 len = _allowedRecipients.length;
            for (uint256 i = 0; i < len; i++) {
                if (_allowedRecipients[i] == recipient) {
                    _allowedRecipients[i] = _allowedRecipients[len - 1];
                    _allowedRecipients.pop();
                    break;
                }
            }
        }
        emit RecipientAllowed(recipient, allowed);
    }
}
