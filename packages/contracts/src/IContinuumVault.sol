// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IContinuumVault
/// @notice Treasury for one autonomous agent on Hedera (EVM). Separates three authorities:
///  - recoveryAuthority: cold owner key. Sets policy and allowlist; nominates the guardian
///    (effective when the nominee accepts); can rotate immediately (which lifts any freeze
///    and overrides a pending executor); can sweep.
///  - guardian: Continuum's security key. Can ONLY freeze, revoke, or rotate the executor under
///    the existing limits. Unless `executorActivationDelay` (10 minutes by default) is zero,
///    a key it installs can spend only after `activatePendingExecutor`, which succeeds from
///    `activationTime` on, and the recovery authority can cancel it until then. The
///    guardian cannot replace a pending executor or restart its clock. It cannot move funds
///    directly, but it can install an executor that can. It can never raise limits or edit
///    the allowlist.
///  - executor: the agent's hot operational key. Can only pay allowlisted recipients within
///    per-tx and rolling 24 hour limits, and run the restricted DeFi actions, while not frozen.
///    While a guardian rotation is pending, `executor` is zero and nobody can pay or swap.
/// Amounts are tinybars (Hedera EVM uses 8-decimal tinybars for msg.value and balances).
interface IContinuumVault {
    // ---- events (security-relevant state changes) ----
    event ExecutorAuthorized(address indexed executor, uint64 indexed credentialVersion, address indexed by);
    event ExecutorRevoked(address indexed executor, uint64 indexed credentialVersion, address indexed by, string reason);
    event ExecutorRotated(address indexed previous, address indexed replacement, uint64 credentialVersion, address indexed by, string reason);
    /// @notice A guardian rotation is pending. Emitted in the same transaction as its
    /// `ExecutorRotated`, which then does NOT mean `replacement` can spend: it can only after
    /// `activatePendingExecutor` (possible from `activationTime`) emits `ExecutorAuthorized`.
    /// The schedule also ends with `PendingExecutorCancelled`, or with a recovery-authority
    /// `ExecutorRotated` that names a replacement (the pending key itself or another).
    event ExecutorActivationScheduled(address indexed replacement, uint64 indexed credentialVersion, uint64 activationTime, address indexed by);
    /// @notice A pending executor was burned and can never be installed again.
    event PendingExecutorCancelled(address indexed pending, uint64 indexed credentialVersion, address indexed by, string reason);
    /// @notice The delay for future guardian rotations changed. Does not move a scheduled activation.
    event ExecutorActivationDelayChanged(uint64 previous, uint64 delay);
    event Frozen(address indexed by, string reason);
    event Unfrozen(address indexed by);
    event GuardianChanged(address indexed previous, address indexed guardian);
    event RecoveryAuthorityChanged(address indexed previous, address indexed recoveryAuthority);
    /// @notice A new guardian was nominated. It does not take effect until `acceptGuardian`.
    event GuardianNominated(address indexed previous, address indexed nominee);
    /// @notice A new recovery authority was nominated. It does not take effect until `acceptRecoveryAuthority`.
    event RecoveryAuthorityNominated(address indexed previous, address indexed nominee);
    event LimitsChanged(uint256 perTxLimit, uint256 dailyLimit);
    event RecipientAllowed(address indexed recipient, bool allowed);
    event Payment(address indexed executor, address indexed recipient, uint256 amount, string memo);
    event Deposit(address indexed from, uint256 amount);
    event Swept(address indexed to, uint256 amount);
    event DefiAction(address indexed executor, bytes32 indexed action, address indexed target, uint256 amountIn, uint256 amountOut);

    // ---- errors ----
    error NotExecutor();
    error NotGuardian();
    error NotRecoveryAuthority();
    error NotGuardianOrRecovery();
    error VaultFrozen();
    error RecipientNotAllowed(address recipient);
    error PerTxLimitExceeded(uint256 amount, uint256 limit);
    error DailyLimitExceeded(uint256 wouldSpend, uint256 limit);
    error InvalidExecutor();
    error InvalidLimits();
    error InvalidRole();
    error TransferFailed();
    error ExecutorActivationPending(address pending, uint64 activationTime);
    error NoPendingExecutor();
    error ExecutorNotYetActive(uint64 activationTime);
    error InvalidActivationDelay(uint64 delay, uint64 max);

    // ---- views ----
    function executor() external view returns (address);
    function guardian() external view returns (address);
    function recoveryAuthority() external view returns (address);
    /// @notice nominated guardian, or zero if none is pending. Not the active guardian.
    function pendingGuardian() external view returns (address);
    /// @notice nominated recovery authority, or zero if none is pending. Not the active authority.
    function pendingRecoveryAuthority() external view returns (address);
    function credentialVersion() external view returns (uint64);
    function frozen() external view returns (bool);
    function perTxLimit() external view returns (uint256);
    function dailyLimit() external view returns (uint256);
    /// @notice amount counted against dailyLimit in the rolling window: spend made in the
    /// current clock hour and the previous 24 (the last 24 to 25 hours, see ContinuumVault)
    function spentToday() external view returns (uint256);
    function isAllowedRecipient(address recipient) external view returns (bool);
    function allowedRecipients() external view returns (address[] memory);
    /// @notice true if `account` was an executor that has since been revoked, or a pending
    /// executor that was cancelled before activation. Such a key can never be activated or
    /// installed again.
    function isRevoked(address account) external view returns (bool);
    /// @notice Replacement executor waiting out the activation delay, or zero if none.
    function pendingExecutor() external view returns (address);
    /// @notice Timestamp at which the pending executor may be activated, or zero if none.
    function activationTime() external view returns (uint64);
    /// @notice Delay applied to the next guardian rotation. Zero means immediate.
    function executorActivationDelay() external view returns (uint64);

    // ---- executor ----
    function pay(address payable recipient, uint256 amount, string calldata memo) external;

    // ---- guardian (Continuum) or recovery authority ----
    function freeze(string calldata reason) external;
    /// @notice Revoke the current executor. Also burns a pending executor, if any
    /// (`PendingExecutorCancelled`); the guardian uses this to give up a pending key.
    function revokeExecutor(string calldata reason) external;
    /// @notice Revoke the current executor and name `replacement`. Limits unchanged.
    /// Reverts if replacement is zero, the current executor, the guardian, the recovery
    /// authority, a pending guardian or recovery-authority nominee, or any previously
    /// revoked account (including a cancelled pending key).
    /// The recovery authority rotates immediately, lifts any freeze, and overrides a pending
    /// executor: that key is burned unless it is `replacement`. A guardian rotation reverts
    /// with `ExecutorActivationPending` while one is already pending. Otherwise, if
    /// `executorActivationDelay` is zero, it is immediate; if not, the current executor is
    /// revoked at once, `credentialVersion` increments, `executor` is cleared, and
    /// `replacement` stays pending until it is activated (from `activationTime` on),
    /// cancelled or overridden. A guardian rotation lifts only a guardian freeze.
    function rotateExecutor(address replacement, string calldata reason) external;
    /// @notice Authorise the pending executor once `block.timestamp >= activationTime`.
    /// Callable by anyone. Does not change `credentialVersion` or the freeze. Reverts if
    /// none is pending, the delay has not elapsed, or the pending key is the guardian, the
    /// recovery authority, or revoked.
    function activatePendingExecutor() external;

    // ---- recovery authority only ----
    function unfreeze() external;
    /// @notice Burn the pending executor and clear the schedule. The key can never be
    /// activated or installed again. `executor` stays zero.
    function cancelPendingExecutor(string calldata reason) external;
    /// @notice Set the delay for future guardian rotations. Zero restores immediate
    /// rotation. Does not move an already scheduled `activationTime`. Reverts if `delay`
    /// is above 1 day.
    function setExecutorActivationDelay(uint64 delay) external;
    /// @notice Nominate `guardian`. Zero cancels a pending nomination. Does not change the
    /// active guardian; the nominee must call `acceptGuardian`. The pending executor cannot
    /// be nominated.
    function setGuardian(address guardian) external;
    /// @notice Accept a pending guardian nomination. Caller must be `pendingGuardian`.
    /// A pending executor rotation is cancelled when the guardian changes.
    function acceptGuardian() external;
    /// @notice Nominate `recoveryAuthority`. Zero cancels a pending nomination. Does not
    /// change the active authority; the nominee must call `acceptRecoveryAuthority`.
    /// The pending executor cannot be nominated.
    function setRecoveryAuthority(address recoveryAuthority) external;
    /// @notice Accept a pending recovery-authority nomination. Caller must be `pendingRecoveryAuthority`.
    function acceptRecoveryAuthority() external;
    function setLimits(uint256 perTxLimit, uint256 dailyLimit) external;
    function setRecipientAllowed(address recipient, bool allowed) external;
    function sweep(address payable to, uint256 amount) external;
}
