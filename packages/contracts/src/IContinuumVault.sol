// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IContinuumVault
/// @notice Treasury for one autonomous agent on Hedera (EVM). Separates three authorities:
///  - recoveryAuthority: cold owner key. Sets policy and allowlist; nominates the guardian
///    (effective when the nominee accepts); can rotate (which lifts any freeze); can sweep.
///  - guardian: Continuum's security key. Can ONLY freeze, revoke, or rotate the executor under
///    the existing limits. It can never move funds, raise limits, or edit the allowlist.
///  - executor: the agent's hot operational key. Can only pay allowlisted recipients within
///    per-tx and rolling 24 hour limits, and run the restricted DeFi actions, while not frozen.
/// Amounts are tinybars (Hedera EVM uses 8-decimal tinybars for msg.value and balances).
interface IContinuumVault {
    // ---- events (security-relevant state changes) ----
    event ExecutorAuthorized(address indexed executor, uint64 indexed credentialVersion, address indexed by);
    event ExecutorRevoked(address indexed executor, uint64 indexed credentialVersion, address indexed by, string reason);
    event ExecutorRotated(address indexed previous, address indexed replacement, uint64 credentialVersion, address indexed by, string reason);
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
    /// @notice true if `account` was ever an executor and has since been revoked
    function isRevoked(address account) external view returns (bool);

    // ---- executor ----
    function pay(address payable recipient, uint256 amount, string calldata memo) external;

    // ---- guardian (Continuum) or recovery authority ----
    function freeze(string calldata reason) external;
    function revokeExecutor(string calldata reason) external;
    /// @notice revoke the current executor and authorise `replacement` atomically. Limits unchanged.
    /// Reverts if replacement is zero, the current executor, the guardian, the recovery authority,
    /// or any previously revoked account. A rotation by the recovery authority lifts any freeze;
    /// a rotation by the guardian lifts only a guardian freeze.
    function rotateExecutor(address replacement, string calldata reason) external;

    // ---- recovery authority only ----
    function unfreeze() external;
    /// @notice Nominate `guardian`. Zero cancels a pending nomination. Does not change the
    /// active guardian; the nominee must call `acceptGuardian`.
    function setGuardian(address guardian) external;
    /// @notice Accept a pending guardian nomination. Caller must be `pendingGuardian`.
    function acceptGuardian() external;
    /// @notice Nominate `recoveryAuthority`. Zero cancels a pending nomination. Does not
    /// change the active authority; the nominee must call `acceptRecoveryAuthority`.
    function setRecoveryAuthority(address recoveryAuthority) external;
    /// @notice Accept a pending recovery-authority nomination. Caller must be `pendingRecoveryAuthority`.
    function acceptRecoveryAuthority() external;
    function setLimits(uint256 perTxLimit, uint256 dailyLimit) external;
    function setRecipientAllowed(address recipient, bool allowed) external;
    function sweep(address payable to, uint256 amount) external;
}
