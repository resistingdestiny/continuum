// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IContinuumVault} from "./IContinuumVault.sol";

/// @title ContinuumVault
/// @notice See IContinuumVault. Three separated authorities (recovery, guardian, executor).
/// Amounts are tinybars. No upgradeability, no proxies.
///
/// @dev Bound on the guardian role: the guardian cannot move funds itself, but it chooses
/// the executor, and the executor can spend. An executor key outside the owner's control
/// can still only pay allowlisted recipients, at most perTxLimit per payment and
/// dailyLimit per UTC day window. In ContinuumVaultDefi it can also swap: HBAR->token
/// swaps share those HBAR limits, token->HBAR swaps are capped only by each token's own
/// daily limit (no per-transaction cap), and a swap at a poor price passes the difference
/// to whoever set the pool price. The recovery authority (an offline owner key) can at
/// any time freeze, rotate to a fresh executor (which also lifts any freeze) and sweep
/// the treasury, and can nominate a new guardian, which takes effect when the nominee
/// accepts. Until then the current guardian can still rotate the executor, even while the
/// recovery authority's freeze holds (the freeze stays in place), so the owner should keep
/// the vault frozen, and not rotate the executor itself (a rotation by the owner lifts the
/// freeze), until the new guardian has accepted. The guardian cannot lift a freeze
/// the recovery authority set. Until the owner acts, the exposure per UTC day is up to
/// dailyLimit of HBAR (payments plus HBAR->token swaps) plus up to tokenDailyLimit of each
/// allowlisted token sold at a poor price.
///
/// @dev Known limitation: daily windows are fixed UTC days (block.timestamp / 1 days), not
/// rolling 24h windows. Up to twice a daily limit can leave the vault across a midnight
/// boundary (the limit just before, the limit just after). This applies to dailyLimit and
/// to each tokenDailyLimit. Deliberate: the fixed window is simple, cheap and easy to audit.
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

    uint256 private _spentToday;
    uint256 private _spentDay; // UTC day index (block.timestamp / 1 days) _spentToday refers to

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
        if (_perTxLimit > _dailyLimit) revert InvalidLimits();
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

    /// @notice amount spent in the current UTC day window. Day-aware: returns 0 once the
    /// UTC day has rolled over, even before the next payment touches the accounting.
    function spentToday() public view returns (uint256) {
        return block.timestamp / 1 days == _spentDay ? _spentToday : 0;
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

    /// @dev Enforce per-tx limit and daily (UTC day window) accounting for `amount`.
    function _consumeLimits(uint256 amount) internal virtual {
        if (amount > perTxLimit) revert PerTxLimitExceeded(amount, perTxLimit);
        uint256 day = block.timestamp / 1 days;
        uint256 spent = day == _spentDay ? _spentToday : 0;
        if (spent + amount > dailyLimit) revert DailyLimitExceeded(spent + amount, dailyLimit);
        _spentDay = day;
        _spentToday = spent + amount;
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
