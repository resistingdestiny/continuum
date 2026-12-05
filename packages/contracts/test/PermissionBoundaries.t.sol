// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ContinuumVault} from "../src/ContinuumVault.sol";
import {IContinuumVault} from "../src/IContinuumVault.sol";

/// @dev Allowlisted recipient that calls pay() again from receive().
/// Records the revert data of the inner call so the test can check why it failed.
contract ReentrantRecipient {
    ContinuumVault public vault;
    bytes public lastInnerRevert;
    bool public innerSucceeded;
    uint256 public hits;

    constructor(ContinuumVault v) {
        vault = v;
    }

    receive() external payable {
        hits++;
        if (hits > 1) return;
        try vault.pay(payable(address(this)), msg.value, "inner") {
            innerSucceeded = true;
        } catch (bytes memory err) {
            lastInnerRevert = err;
        }
    }

    /// @dev Lets a test install this contract as the executor and start a payment from it.
    function doPay(address payable to, uint256 amount) external {
        vault.pay(to, amount, "outer");
    }
}

/// @dev Allowlisted recipient that refuses HBAR.
contract RevertingRecipient {
    receive() external payable {
        revert("nope");
    }
}

/// @notice Permission boundaries of ContinuumVault. Each test tries an action the vault must
/// refuse and checks the expected error, the balance and the spend accounting.
contract PermissionBoundariesTest is Test {
    ContinuumVault vault;

    // Atlas parameters (tinybars): perTx 2 HBAR, daily 10 HBAR
    uint256 constant PER_TX = 2e8;
    uint256 constant DAILY = 10e8;
    uint256 constant FUNDED = 100e8;

    address recovery = makeAddr("recovery");
    address guardian = makeAddr("guardian");
    address executor = makeAddr("executor");
    address keyB = makeAddr("keyB");
    address keyC = makeAddr("keyC");
    address payee = makeAddr("payee");
    address payee2 = makeAddr("payee2");
    address stranger = makeAddr("stranger");
    address otherKey = makeAddr("otherKey");

    function setUp() public {
        vm.warp(1_796_400_000); // a mid-day timestamp in Dec 2026
        address[] memory allowed = new address[](2);
        allowed[0] = payee;
        allowed[1] = payee2;
        vault = new ContinuumVault(recovery, guardian, executor, PER_TX, DAILY, allowed);
        vm.deal(address(vault), FUNDED);
    }

    function _pay(address who, address to, uint256 amount) internal {
        vm.prank(who);
        vault.pay(payable(to), amount, "m");
    }

    /// @dev Guardian rotation is delayed; warp to activationTime and activate.
    function _activatePending() internal {
        vm.warp(vault.activationTime());
        vault.activatePendingExecutor();
    }

    /// @dev Spends the rest of today's budget in per-tx sized payments.
    function _spendRestOfDay(address who, address to) internal returns (uint256 sent) {
        uint256 room = DAILY - vault.spentToday();
        while (room > 0) {
            uint256 a = room > PER_TX ? PER_TX : room;
            _pay(who, to, a);
            sent += a;
            room -= a;
        }
    }

    // ====================================================================
    // recipients and callers
    // ====================================================================

    function test_RevertWhen_PayToNonAllowlistedRecipient() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.RecipientNotAllowed.selector, stranger));
        vault.pay(payable(stranger), 1, "x");
    }

    function test_RevertWhen_PayToRemovedRecipient() public {
        _pay(executor, payee2, 1e8); // works while allowlisted
        vm.prank(recovery);
        vault.setRecipientAllowed(payee2, false);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.RecipientNotAllowed.selector, payee2));
        vault.pay(payable(payee2), 1, "x");
        // the list view no longer contains it
        address[] memory list = vault.allowedRecipients();
        for (uint256 i = 0; i < list.length; i++) {
            assertTrue(list[i] != payee2);
        }
    }

    function test_RevertWhen_ZeroAmountPayToNonAllowlistedRecipient() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.RecipientNotAllowed.selector, stranger));
        vault.pay(payable(stranger), 0, "x");
    }

    function test_RevertWhen_PayToZeroAddress() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.RecipientNotAllowed.selector, address(0)));
        vault.pay(payable(address(0)), 1, "x");
    }

    function test_RevertWhen_PayToRoleAddressOrVault() public {
        address[4] memory targets = [executor, guardian, recovery, address(vault)];
        for (uint256 i = 0; i < targets.length; i++) {
            vm.prank(executor);
            vm.expectRevert(abi.encodeWithSelector(IContinuumVault.RecipientNotAllowed.selector, targets[i]));
            vault.pay(payable(targets[i]), 1, "x");
        }
        assertEq(address(vault).balance, FUNDED);
    }

    function test_RevertWhen_PayByStrangerOrRecovery() public {
        vm.prank(stranger);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
        vm.prank(recovery);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
    }

    /// @dev A payment larger than the balance reverts and is not counted against today's spend.
    function test_RevertWhen_PayExceedsBalance() public {
        vm.prank(recovery);
        vault.sweep(payable(recovery), FUNDED - 1e8); // vault now holds 1 HBAR
        vm.prank(executor);
        vm.expectRevert(IContinuumVault.TransferFailed.selector);
        vault.pay(payable(payee), 2e8, "x");
        assertEq(vault.spentToday(), 0);
    }

    // ====================================================================
    // limits
    // ====================================================================

    function test_RevertWhen_PayOneAbovePerTxLimit() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.PerTxLimitExceeded.selector, PER_TX + 1, PER_TX));
        vault.pay(payable(payee), PER_TX + 1, "x");
    }

    function test_RevertWhen_PayMaxUintAmount() public {
        vm.prank(executor);
        vm.expectRevert(
            abi.encodeWithSelector(IContinuumVault.PerTxLimitExceeded.selector, type(uint256).max, PER_TX)
        );
        vault.pay(payable(payee), type(uint256).max, "x");
    }

    function test_RevertWhen_ManySmallPaymentsExceedDailyLimit() public {
        // 1000 payments of 0.01 HBAR = 10 HBAR, then one more tinybar
        for (uint256 i = 0; i < 1000; i++) {
            _pay(executor, payee, 1e6);
        }
        assertEq(vault.spentToday(), DAILY);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee), 1, "x");
        assertEq(payee.balance, DAILY);
    }

    function test_RevertWhen_DailyLimitExceededAcrossRecipients() public {
        _pay(executor, payee, 2e8);
        _pay(executor, payee2, 2e8);
        _pay(executor, payee, 2e8);
        _pay(executor, payee2, 2e8);
        _pay(executor, payee, 2e8);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee2), 1, "x");
    }

    function test_RevertWhen_PayAboveLimitsLoweredMidDay() public {
        _pay(executor, payee, 2e8);
        _pay(executor, payee, 2e8);
        _pay(executor, payee, 2e8); // spent 6
        vm.prank(recovery);
        vault.setLimits(1e8, 5e8);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, 6e8 + 1, 5e8));
        vault.pay(payable(payee), 1, "x");
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.PerTxLimitExceeded.selector, 2e8, 1e8));
        vault.pay(payable(payee), 2e8, "x");
        // the next UTC day does not reset the window any more
        vm.warp((block.timestamp / 1 days + 1) * 1 days);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, 6e8 + 1, 5e8));
        vault.pay(payable(payee), 1, "x");
        // once the window has passed the lowered limits apply
        vm.warp(block.timestamp + 25 hours);
        _pay(executor, payee, 1e8);
        assertEq(vault.spentToday(), 1e8);
    }

    function test_RevertWhen_LimitsSetToZero() public {
        vm.prank(recovery);
        vault.setLimits(0, 0);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.PerTxLimitExceeded.selector, 1, 0));
        vault.pay(payable(payee), 1, "x");
    }

    /// @dev Today's spend belongs to the vault, not to the key: a new executor starts with it.
    function test_RevertWhen_NewExecutorExceedsTodaysSpend() public {
        _spendRestOfDay(executor, payee);
        vm.prank(guardian);
        vault.rotateExecutor(keyB, "r");
        _activatePending();
        vm.prank(keyB);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee), 1, "x");
        // a revoke then rotate cycle keeps it too
        vm.prank(guardian);
        vault.revokeExecutor("r");
        vm.prank(guardian);
        vault.rotateExecutor(keyC, "r");
        _activatePending();
        vm.prank(keyC);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee), 1, "x");
    }

    // ====================================================================
    // executor rotation and revocation
    // ====================================================================

    function test_RevertWhen_OldExecutorPaysAfterRotate() public {
        vm.prank(guardian);
        vault.rotateExecutor(keyB, "r");
        vm.prank(executor);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
        assertTrue(vault.isRevoked(executor));
    }

    function test_RevertWhen_OldExecutorPaysAfterRevoke() public {
        vm.prank(guardian);
        vault.revokeExecutor("r");
        assertEq(vault.executor(), address(0));
        vm.prank(executor);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
    }

    /// @dev After two rotations both earlier keys are revoked: they cannot pay and neither the
    /// guardian nor the recovery authority can install them again.
    function test_RevertWhen_RetiredExecutorsPayOrAreReinstalled() public {
        vm.prank(guardian);
        vault.rotateExecutor(keyB, "A->B");
        _activatePending();
        vm.prank(recovery);
        vault.rotateExecutor(keyC, "B->C");
        address[2] memory retired = [executor, keyB];
        for (uint256 i = 0; i < 2; i++) {
            vm.prank(retired[i]);
            vm.expectRevert(IContinuumVault.NotExecutor.selector);
            vault.pay(payable(payee), 1, "x");
            assertTrue(vault.isRevoked(retired[i]));
            vm.prank(guardian);
            vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
            vault.rotateExecutor(retired[i], "back");
            vm.prank(recovery);
            vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
            vault.rotateExecutor(retired[i], "back");
        }
        _pay(keyC, payee, 1);
        assertEq(vault.credentialVersion(), 2);
    }

    function test_RevertWhen_RotateBackToRevokedExecutor() public {
        vm.prank(guardian);
        vault.revokeExecutor("r");
        vm.prank(guardian);
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(executor, "undo");
    }

    /// @dev A key installed and replaced before it was used is revoked like any other:
    /// it cannot pay and cannot be installed again.
    function test_RevertWhen_SupersededExecutorIsReused() public {
        vm.prank(guardian);
        vault.rotateExecutor(keyB, "pending");
        _activatePending();
        vm.prank(guardian);
        vault.rotateExecutor(keyC, "superseded");
        vm.prank(keyB);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
        vm.prank(recovery);
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(keyB, "reuse");
    }

    // ====================================================================
    // guardian scope
    // ====================================================================

    /// @dev The guardian cannot pay, sweep, change limits, recipients or roles, unfreeze,
    /// or make itself or the recovery authority the executor.
    function test_RevertWhen_GuardianCallsPayOrRecoveryFunctions() public {
        vm.startPrank(guardian);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.sweep(payable(guardian), 1);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.setLimits(type(uint256).max, type(uint256).max);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.setRecipientAllowed(guardian, true);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.setGuardian(otherKey);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.setRecoveryAuthority(otherKey);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.unfreeze();
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(guardian, "self");
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(recovery, "ra");
        vm.stopPrank();
        assertEq(address(vault).balance, FUNDED);
    }

    /// @dev A recovery-authority freeze stays in place through guardian revoke, rotate and
    /// freeze calls; the new executor cannot pay.
    function test_RevertWhen_PayAfterGuardianRevokeAndRotateUnderRecoveryFreeze() public {
        vm.prank(recovery);
        vault.freeze("owner freeze");
        vm.startPrank(guardian);
        vault.revokeExecutor("r");
        vault.rotateExecutor(otherKey, "r");
        vm.stopPrank();
        _activatePending();
        vm.startPrank(guardian);
        vault.freeze("g"); // a guardian freeze does not replace the recovery freeze
        vault.rotateExecutor(keyB, "r2");
        vm.stopPrank();
        _activatePending();
        assertTrue(vault.frozen());
        vm.prank(keyB);
        vm.expectRevert(IContinuumVault.VaultFrozen.selector);
        vault.pay(payable(payee), 1, "x");
    }

    // ====================================================================
    // reentrancy and reverting recipients
    // ====================================================================

    /// @dev The recipient contract is also the executor, so the reentrancy guard is the only
    /// check that stops the inner pay().
    function test_RevertWhen_RecipientExecutorReentersPay() public {
        ReentrantRecipient r = new ReentrantRecipient(vault);
        vm.prank(recovery);
        vault.setRecipientAllowed(address(r), true);
        vm.prank(guardian);
        vault.rotateExecutor(address(r), "r");
        _activatePending();
        r.doPay(payable(address(r)), PER_TX);
        assertFalse(r.innerSucceeded());
        assertEq(r.lastInnerRevert(), abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector));
        assertEq(address(r).balance, PER_TX);
        assertEq(vault.spentToday(), PER_TX);
    }

    function test_RevertWhen_RecipientReentersPay() public {
        ReentrantRecipient r = new ReentrantRecipient(vault);
        vm.prank(recovery);
        vault.setRecipientAllowed(address(r), true);
        _pay(executor, address(r), 1e8);
        assertFalse(r.innerSucceeded());
        assertEq(r.lastInnerRevert(), abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector));
        assertEq(address(vault).balance, FUNDED - 1e8);
    }

    function test_RevertWhen_RecipientRejectsHbar() public {
        RevertingRecipient r = new RevertingRecipient();
        vm.prank(recovery);
        vault.setRecipientAllowed(address(r), true);
        vm.prank(executor);
        vm.expectRevert(IContinuumVault.TransferFailed.selector);
        vault.pay(payable(address(r)), 1e8, "x");
        assertEq(vault.spentToday(), 0);
        assertEq(address(vault).balance, FUNDED);
    }

    // ====================================================================
    // fuzz
    // ====================================================================

    /// @dev Any pay that succeeds came from the executor, went to an allowlisted recipient and
    /// stayed within the per-tx limit; any pay that reverts moves nothing.
    /// forge-config: default.fuzz.runs = 256
    function testFuzz_PayOnlyByExecutorToAllowlistedWithinLimit(address caller, address to, uint256 amount) public {
        uint256 balBefore = address(vault).balance;
        vm.prank(caller);
        try vault.pay(payable(to), amount, "f") {
            assertEq(caller, executor);
            assertTrue(vault.isAllowedRecipient(to));
            assertLe(amount, PER_TX);
            assertEq(address(vault).balance, balBefore - amount);
        } catch {
            assertEq(address(vault).balance, balBefore);
        }
    }

    /// @dev No guardian call moves the balance or changes roles, limits or recipients.
    /// forge-config: default.fuzz.runs = 256
    function testFuzz_GuardianCannotMoveFundsOrChangeSettings(uint8 action, address arg, uint256 n) public {
        uint256 balBefore = address(vault).balance;
        vm.startPrank(guardian);
        action = action % 10;
        if (action == 0) try vault.pay(payable(arg), n, "") {} catch {}
        else if (action == 1) try vault.sweep(payable(arg), n) {} catch {}
        else if (action == 2) try vault.setLimits(n, n) {} catch {}
        else if (action == 3) try vault.setRecipientAllowed(arg, true) {} catch {}
        else if (action == 4) try vault.setGuardian(arg) {} catch {}
        else if (action == 5) try vault.setRecoveryAuthority(arg) {} catch {}
        else if (action == 6) try vault.unfreeze() {} catch {}
        else if (action == 7) try vault.freeze("f") {} catch {}
        else if (action == 8) try vault.revokeExecutor("f") {} catch {}
        else try vault.rotateExecutor(arg, "f") {} catch {}
        vm.stopPrank();
        assertEq(address(vault).balance, balBefore);
        assertEq(vault.guardian(), guardian);
        assertEq(vault.recoveryAuthority(), recovery);
        assertEq(vault.perTxLimit(), PER_TX);
        assertEq(vault.dailyLimit(), DAILY);
        assertFalse(vault.isAllowedRecipient(arg) && arg != payee && arg != payee2);
    }
}

// ========================================================================
// invariants
// ========================================================================

/// @dev Drives the vault with executor payments, guardian actions, calls from accounts with no
/// role, recovery unfreezes and time jumps, and records what moved.
contract PermissionBoundaryHandler is Test {
    ContinuumVault public vault;
    address public guardian;
    address public recovery;
    address[] public allowed;
    address[] public strangers;
    address[] public keyPool;
    address[] public revokedGhost;

    uint256 public constant PER_TX = 2e8;
    uint256 public constant DAILY = 10e8;

    mapping(uint256 => uint256) public outflowByDay;
    uint256 public maxDayOutflow;
    uint256[] internal _payTimes;
    uint256[] internal _payAmounts;
    /// @dev largest sum of payments inside any 24 hour interval (closed, ending at a payment)
    uint256 public maxRollingOutflow;
    bool public guardianMovedFunds;
    bool public strangerMovedFunds;
    bool public activatedEarly;
    bool public pendingPaid;

    constructor(ContinuumVault v, address g, address r, address[] memory a, address[] memory s) {
        vault = v;
        guardian = g;
        recovery = r;
        allowed = a;
        strangers = s;
        for (uint256 i = 0; i < 6; i++) {
            keyPool.push(address(uint160(0xC0FFEE00 + i)));
        }
        // the key pool also holds a recipient and a stranger address
        keyPool.push(a[0]);
        keyPool.push(s[0]);
    }

    function revokedCount() external view returns (uint256) {
        return revokedGhost.length;
    }

    function _recordRevoke(address prev) internal {
        if (prev != address(0)) revokedGhost.push(prev);
    }

    function pay(uint256 toSeed, uint256 amount, bool useStranger) external {
        address ex = vault.executor();
        if (ex == address(0)) return;
        address to = useStranger ? strangers[toSeed % strangers.length] : allowed[toSeed % allowed.length];
        amount = bound(amount, 0, PER_TX + 1);
        uint256 day = block.timestamp / 1 days;
        vm.prank(ex);
        try vault.pay(payable(to), amount, "h") {
            outflowByDay[day] += amount;
            if (outflowByDay[day] > maxDayOutflow) maxDayOutflow = outflowByDay[day];
            _payTimes.push(block.timestamp);
            _payAmounts.push(amount);
            uint256 sum;
            for (uint256 i = _payTimes.length; i > 0 && _payTimes[i - 1] + 24 hours >= block.timestamp; i--) {
                sum += _payAmounts[i - 1];
            }
            if (sum > maxRollingOutflow) maxRollingOutflow = sum;
        } catch {}
    }

    function strangerTries(uint256 seed, uint256 amount) external {
        address s = strangers[seed % strangers.length];
        uint256 b = address(vault).balance;
        vm.startPrank(s);
        try vault.pay(payable(s), amount, "") {} catch {}
        try vault.sweep(payable(s), amount) {} catch {}
        try vault.rotateExecutor(s, "") {} catch {}
        vm.stopPrank();
        if (address(vault).balance != b) strangerMovedFunds = true;
    }

    function guardianFreeze() external {
        uint256 b = address(vault).balance;
        vm.prank(guardian);
        vault.freeze("h");
        if (address(vault).balance != b) guardianMovedFunds = true;
    }

    function guardianRevoke() external {
        uint256 b = address(vault).balance;
        address prev = vault.executor();
        address pending = vault.pendingExecutor();
        vm.prank(guardian);
        vault.revokeExecutor("h");
        _recordRevoke(prev);
        _recordRevoke(pending);
        if (address(vault).balance != b) guardianMovedFunds = true;
    }

    function guardianRotate(uint256 seed) external {
        uint256 b = address(vault).balance;
        address prev = vault.executor();
        address k = keyPool[seed % keyPool.length];
        vm.prank(guardian);
        try vault.rotateExecutor(k, "h") {
            _recordRevoke(prev);
        } catch {}
        if (address(vault).balance != b) guardianMovedFunds = true;
    }

    function guardianTriesFunds(uint256 amount, uint256 seed) external {
        uint256 b = address(vault).balance;
        vm.startPrank(guardian);
        try vault.sweep(payable(guardian), amount) {} catch {}
        try vault.pay(payable(allowed[seed % allowed.length]), amount, "") {} catch {}
        try vault.setLimits(type(uint256).max, type(uint256).max) {} catch {}
        try vault.setRecipientAllowed(guardian, true) {} catch {}
        vm.stopPrank();
        if (address(vault).balance != b) guardianMovedFunds = true;
    }

    /// @dev Anyone may activate a pending executor; record an activation before its time.
    function activate(uint256 seed) external {
        address pending = vault.pendingExecutor();
        uint64 at = vault.activationTime();
        vm.prank(strangers[seed % strangers.length]);
        try vault.activatePendingExecutor() {
            if (pending == address(0) || block.timestamp < at) activatedEarly = true;
        } catch {}
    }

    /// @dev The pending key tries to pay before anyone activated it.
    function pendingTriesPay(uint256 seed) external {
        address pending = vault.pendingExecutor();
        if (pending == address(0)) return;
        uint256 b = address(vault).balance;
        vm.prank(pending);
        try vault.pay(payable(allowed[seed % allowed.length]), 1, "p") {
            pendingPaid = true;
        } catch {}
        if (address(vault).balance != b) pendingPaid = true;
    }

    function recoveryCancel() external {
        address pending = vault.pendingExecutor();
        vm.prank(recovery);
        try vault.cancelPendingExecutor("h") {
            _recordRevoke(pending);
        } catch {}
    }

    function recoveryUnfreeze() external {
        vm.prank(recovery);
        vault.unfreeze();
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 0, 2 days));
    }
}

contract PermissionBoundaryInvariantTest is Test {
    ContinuumVault vault;
    PermissionBoundaryHandler handler;
    address recovery = makeAddr("inv-recovery");
    address guardian = makeAddr("inv-guardian");
    address executor = makeAddr("inv-executor");
    address[] allowed;
    address[] strangers;
    uint256 constant FUNDED = 1_000e8;

    function setUp() public {
        vm.warp(1_796_400_000);
        allowed.push(makeAddr("inv-payee1"));
        allowed.push(makeAddr("inv-payee2"));
        strangers.push(makeAddr("inv-stranger1"));
        strangers.push(makeAddr("inv-stranger2"));
        vault = new ContinuumVault(recovery, guardian, executor, 2e8, 10e8, allowed);
        vm.deal(address(vault), FUNDED);
        handler = new PermissionBoundaryHandler(vault, guardian, recovery, allowed, strangers);
        targetContract(address(handler));
    }

    /// forge-config: default.invariant.runs = 32
    /// forge-config: default.invariant.depth = 32
    function invariant_BalanceOnlyLeavesToAllowlisted() public view {
        uint256 out;
        for (uint256 i = 0; i < allowed.length; i++) {
            out += allowed[i].balance;
        }
        assertEq(address(vault).balance + out, FUNDED);
        for (uint256 i = 0; i < strangers.length; i++) {
            assertEq(strangers[i].balance, 0);
        }
        assertEq(guardian.balance, 0);
        assertEq(recovery.balance, 0);
    }

    /// forge-config: default.invariant.runs = 32
    /// forge-config: default.invariant.depth = 32
    function invariant_GuardianAndStrangersNeverMoveBalance() public view {
        assertFalse(handler.guardianMovedFunds());
        assertFalse(handler.strangerMovedFunds());
        assertEq(vault.perTxLimit(), 2e8);
        assertEq(vault.dailyLimit(), 10e8);
    }

    /// forge-config: default.invariant.runs = 32
    /// forge-config: default.invariant.depth = 32
    function invariant_RevokedNeverExecutorAgain() public view {
        address ex = vault.executor();
        uint256 n = handler.revokedCount();
        for (uint256 i = 0; i < n; i++) {
            address r = handler.revokedGhost(i);
            assertTrue(vault.isRevoked(r));
            assertTrue(ex != r);
        }
        assertTrue(ex != guardian && ex != recovery);
    }

    /// forge-config: default.invariant.runs = 32
    /// forge-config: default.invariant.depth = 32
    function invariant_PendingExecutorNeverSpendsEarly() public view {
        address pending = vault.pendingExecutor();
        if (pending != address(0)) {
            assertEq(vault.executor(), address(0), "nobody can spend while a rotation is pending");
            assertFalse(vault.isRevoked(pending));
            assertGt(vault.activationTime(), 0);
        } else {
            assertEq(vault.activationTime(), 0);
        }
        assertFalse(handler.activatedEarly());
        assertFalse(handler.pendingPaid());
    }

    /// forge-config: default.invariant.runs = 32
    /// forge-config: default.invariant.depth = 32
    function invariant_DailyOutflowWithinLimit() public view {
        assertLe(handler.maxDayOutflow(), 10e8);
    }

    /// forge-config: default.invariant.runs = 32
    /// forge-config: default.invariant.depth = 32
    function invariant_RollingOutflowWithinLimit() public view {
        assertLe(handler.maxRollingOutflow(), 10e8);
    }
}
