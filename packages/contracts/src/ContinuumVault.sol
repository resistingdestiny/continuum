// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IContinuumVault} from "./IContinuumVault.sol";
import {RollingWindow} from "./RollingWindow.sol";

/// @title ContinuumVault
/// @notice See IContinuumVault. Three separated authorities (recovery, guardian, executor).
/// Amounts are tinybars. No upgradeability, no proxies.
///
/// @dev Bound on the guardian role: the guardian cannot move funds itself, but it chooses
/// the executor, and the executor can spend. An executor key outside the owner's control
/// can still only pay allowlisted recipients, at most perTxLimit per payment and
/// dailyLimit in any 24 hour interval. In ContinuumVaultDefi it can also swap: HBAR->token
/// swaps share those HBAR limits, token->HBAR swaps are capped only by each token's own
/// rolling daily limit (no per-transaction cap), and a swap at a poor price passes the difference
/// to whoever set the pool price. The recovery authority (an offline owner key) can at
/// any time freeze, rotate to a fresh executor (which also lifts any freeze) and sweep
/// the treasury, and can nominate a new guardian, which takes effect when the nominee
/// accepts. Until then the current guardian can still rotate the executor, even while the
/// recovery authority's freeze holds (the freeze stays in place), so the owner should keep
/// the vault frozen, and not rotate the executor itself (a rotation by the owner lifts the
/// freeze), until the new guardian has accepted. The guardian cannot lift a freeze
/// the recovery authority set. Until the owner acts, the exposure in any 24 hour interval is up
/// to dailyLimit of HBAR (payments plus HBAR->token swaps) plus up to tokenDailyLimit of each
/// allowlisted token sold at a poor price.
///
/// @dev Rolling window: dailyLimit (and each tokenDailyLimit in ContinuumVaultDefi) caps the
/// outflow in ANY interval of 24 hours, not per UTC day, so the limit cannot be spent twice
/// across midnight. Accounting is in clock-hour buckets (see RollingWindow): spend made
/// during hour h is released at the first second of hour h + 25, i.e. it stays counted for
/// more than 24 hours and at most 25 hours (24 hours and 1 second when made in the last
/// second of an hour, exactly 25 hours when made in the first second). The rounding only
/// ever holds spend longer, never releases it early. Gas per payment is bounded: at most
/// 24 bucket reads and one bucket write.
contract ContinuumVault is IContinuumVault, ReentrancyGuard {
    address public executor;
    address public guardian;
    address public recoveryAuthority;
    /// @notice Nominated guardian. Zero when nothing is pending. Not an authority until accepted.
    address public pendingGuardian;
    /// @notice Nominated recovery authority. Zero when nothing is pending. Not an authority until accepted.
    address public pendingRecoveryAuthority;
    uint64 public credentialVersion;
    bool public frozen;
    /// @notice true when the current freeze was set by the recovery authority. A guardian
    /// cannot lift a recovery-authority freeze (including via rotateExecutor); the
    /// recovery authority can lift any freeze.
    bool public frozenByRecovery;
    uint256 public perTxLimit;
    uint256 public dailyLimit;

    /// @dev Spend counted in the rolling window as of hour `_windowHour` (same slot as the
    /// former UTC-day total). Read it through spentToday(), which drops expired hours.
    uint256 private _windowSpent;
    /// @dev Hour index (block.timestamp / 1 hours) `_windowSpent` was last updated at (same
    /// slot as the former UTC-day index).
    uint256 private _windowHour;

    mapping(address => bool) public isAllowedRecipient;
    address[] private _allowedRecipients;
    mapping(address => bool) private _revoked;
    /// @dev Hourly buckets of the rolling window for dailyLimit. Appended after the existing slots.
    RollingWindow.Bucket[25] private _windowBuckets;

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
        if (_perTxLimit > _dailyLimit) revert InvalidLimits();
        recoveryAuthority = _recoveryAuthority;
        guardian = _guardian;
        executor = _executor;
        perTxLimit = _perTxLimit;
        dailyLimit = _dailyLimit;
        _windowHour = RollingWindow.currentHour();
        for (uint256 i = 0; i < _allowed.length; i++) {
            _setRecipientAllowed(_allowed[i], true);
        }
        emit ExecutorAuthorized(_executor, credentialVersion, msg.sender);
    }

    /// @notice true if `account` was ever an executor and has since been revoked
    function isRevoked(address account) external view returns (bool) {
        return _revoked[account];
    }

    /// @notice Amount counted against dailyLimit in the rolling window now: spend made in the
    /// current clock hour and the previous 24 (the last 24 to 25 hours). A payment of `amount`
    /// passes the daily check now iff spentToday() + amount <= dailyLimit. Time-aware: expired
    /// hours drop out even before the next payment touches the accounting.
    function spentToday() public view returns (uint256) {
        return RollingWindow.totalAt(_windowBuckets, _windowSpent, _windowHour, RollingWindow.currentHour());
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
        // A recovery-authority freeze sticks: a later guardian freeze must not
        // downgrade it to a guardian freeze the guardian could lift by rotating.
        if (msg.sender == recoveryAuthority) frozenByRecovery = true;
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
        // A guardian rotation lifts only a guardian freeze; a recovery-authority
        // freeze can be lifted by the recovery authority alone.
        if (msg.sender == recoveryAuthority) {
            frozen = false;
            frozenByRecovery = false;
        } else if (!frozenByRecovery) {
            frozen = false;
        }
        emit ExecutorRotated(prev, replacement, credentialVersion, msg.sender, reason);
    }

    // ---------- recovery authority only ----------

    function unfreeze() external onlyRecovery {
        frozen = false;
        frozenByRecovery = false;
        emit Unfrozen(msg.sender);
    }

    /// @notice Nominate a replacement guardian. Does not change the active guardian.
    /// The nominee must call `acceptGuardian`. Passing the zero address cancels a
    /// pending nomination and leaves the active guardian unchanged.
    function setGuardian(address newGuardian) external onlyRecovery {
        if (newGuardian != address(0)) {
            if (newGuardian == executor || newGuardian == recoveryAuthority || newGuardian == guardian) {
                revert InvalidRole();
            }
        }
        address prev = pendingGuardian;
        pendingGuardian = newGuardian;
        emit GuardianNominated(prev, newGuardian);
    }

    /// @notice Accept a pending guardian nomination. Only the nominee can accept.
    function acceptGuardian() external {
        if (msg.sender != pendingGuardian || msg.sender == address(0)) revert InvalidRole();
        // Roles stay separate at the moment the nominee takes over, not only when nominated:
        // the executor may have been rotated since, and a revoked key never becomes an authority.
        if (msg.sender == executor || msg.sender == recoveryAuthority || _revoked[msg.sender]) revert InvalidRole();
        address prev = guardian;
        guardian = msg.sender;
        pendingGuardian = address(0);
        emit GuardianChanged(prev, msg.sender);
    }

    /// @notice Nominate a replacement recovery authority. Does not change the active
    /// authority. The nominee must call `acceptRecoveryAuthority`. Passing the zero
    /// address cancels a pending nomination.
    function setRecoveryAuthority(address newRecovery) external onlyRecovery {
        if (newRecovery != address(0)) {
            if (newRecovery == executor || newRecovery == guardian || newRecovery == recoveryAuthority) {
                revert InvalidRole();
            }
        }
        address prev = pendingRecoveryAuthority;
        pendingRecoveryAuthority = newRecovery;
        emit RecoveryAuthorityNominated(prev, newRecovery);
    }

    /// @notice Accept a pending recovery-authority nomination. Only the nominee can accept.
    function acceptRecoveryAuthority() external {
        if (msg.sender != pendingRecoveryAuthority || msg.sender == address(0)) revert InvalidRole();
        if (msg.sender == executor || msg.sender == guardian || _revoked[msg.sender]) revert InvalidRole();
        address prev = recoveryAuthority;
        recoveryAuthority = msg.sender;
        pendingRecoveryAuthority = address(0);
        // A guardian nomination made by the previous authority does not carry over.
        if (pendingGuardian != address(0)) {
            emit GuardianNominated(pendingGuardian, address(0));
            pendingGuardian = address(0);
        }
        emit RecoveryAuthorityChanged(prev, msg.sender);
    }

    function setLimits(uint256 _perTxLimit, uint256 _dailyLimit) external onlyRecovery {
        if (_perTxLimit > _dailyLimit) revert InvalidLimits();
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

    /// @dev Enforce the per-tx limit and the rolling 24 hour window for `amount`.
    function _consumeLimits(uint256 amount) internal virtual {
        if (amount > perTxLimit) revert PerTxLimitExceeded(amount, perTxLimit);
        uint256 hour = RollingWindow.currentHour();
        uint256 spent = RollingWindow.totalAt(_windowBuckets, _windowSpent, _windowHour, hour);
        if (spent + amount > dailyLimit) revert DailyLimitExceeded(spent + amount, dailyLimit);
        RollingWindow.record(_windowBuckets, hour, amount);
        _windowSpent = spent + amount;
        _windowHour = hour;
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
