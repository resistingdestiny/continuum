// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, stdStorage, StdStorage} from "forge-std/Test.sol";
import {ContinuumVault} from "../src/ContinuumVault.sol";
import {ContinuumVaultDefi} from "../src/ContinuumVaultDefi.sol";
import {IContinuumVault} from "../src/IContinuumVault.sol";

contract RotationGuardTest is Test {
    using stdStorage for StdStorage;

    ContinuumVault vault;

    address recovery = makeAddr("recovery");
    address guardian = makeAddr("guardian");
    address executor = makeAddr("executor");
    address replacement = makeAddr("replacement");
    address payee = makeAddr("payee");
    address rando = makeAddr("rando");

    uint256 constant PER_TX = 2 ether;
    uint256 constant DAILY = 10 ether;
    uint64 constant DEFAULT_DELAY = 10 minutes;
    uint64 constant MAX_DELAY = 1 days;

    function setUp() public {
        address[] memory allowed = new address[](1);
        allowed[0] = payee;
        vault = new ContinuumVault(recovery, guardian, executor, PER_TX, DAILY, allowed);
        vm.deal(address(vault), 100 ether);
    }

    function _activatePending() internal {
        vm.warp(vault.activationTime());
        vault.activatePendingExecutor();
    }

    function _schedule(address next, string memory reason) internal returns (uint64 at) {
        vm.prank(guardian);
        vault.rotateExecutor(next, reason);
        at = vault.activationTime();
    }

    function test_DefaultDelayIsTenMinutes() public view {
        assertEq(vault.executorActivationDelay(), 10 minutes);
        assertEq(vault.executorActivationDelay(), vault.DEFAULT_EXECUTOR_ACTIVATION_DELAY());
        assertEq(vault.DEFAULT_EXECUTOR_ACTIVATION_DELAY(), DEFAULT_DELAY);
        assertEq(vault.MAX_EXECUTOR_ACTIVATION_DELAY(), MAX_DELAY);
        assertEq(vault.pendingExecutor(), address(0));
        assertEq(vault.activationTime(), 0);
    }

    function test_ConstructorEmitsDefaultDelay() public {
        address exec2 = makeAddr("exec2");
        address[] memory allowed = new address[](0);
        vm.expectEmit(false, false, false, true);
        emit IContinuumVault.ExecutorActivationDelayChanged(0, DEFAULT_DELAY);
        vm.expectEmit(true, true, true, true);
        emit IContinuumVault.ExecutorAuthorized(exec2, 0, address(this));
        ContinuumVault created = new ContinuumVault(recovery, guardian, exec2, PER_TX, DAILY, allowed);
        assertEq(created.executorActivationDelay(), 10 minutes);
    }

    function test_GuardianRotationRevokesOldKeyAndBumpsVersionImmediately() public {
        uint64 at = uint64(block.timestamp + vault.executorActivationDelay());
        vm.expectEmit(true, true, true, true);
        emit IContinuumVault.ExecutorRotated(executor, replacement, 1, guardian, "rotate");
        vm.expectEmit(true, true, true, true);
        emit IContinuumVault.ExecutorActivationScheduled(replacement, 1, at, guardian);
        vm.prank(guardian);
        vault.rotateExecutor(replacement, "rotate");

        assertEq(vault.credentialVersion(), 1);
        assertEq(vault.executor(), address(0));
        assertEq(vault.pendingExecutor(), replacement);
        assertEq(vault.activationTime(), at);
        assertTrue(vault.isRevoked(executor));
        assertFalse(vault.isRevoked(replacement));

        IContinuumVault view_ = vault;
        assertEq(view_.pendingExecutor(), replacement);
        assertEq(view_.activationTime(), at);
        assertEq(view_.executorActivationDelay(), 10 minutes);
    }

    function test_PendingKeyCannotPayAndNobodyCanPay() public {
        uint256 bal = address(vault).balance;
        _schedule(replacement, "r");
        address[5] memory callers = [executor, replacement, guardian, recovery, rando];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(IContinuumVault.NotExecutor.selector);
            vault.pay(payable(payee), 1, "x");
        }
        vm.prank(replacement);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.sweep(payable(replacement), 1);
        assertEq(address(vault).balance, bal);
        assertEq(payee.balance, 0);
    }

    function test_ActivationAtExactTimeByStrangerSucceedsAndPayWorks() public {
        _schedule(replacement, "r");
        uint64 at = vault.activationTime();
        uint64 ver = vault.credentialVersion();

        vm.warp(at - 1);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.ExecutorNotYetActive.selector, at));
        vault.activatePendingExecutor();
        assertEq(vault.executor(), address(0));
        assertEq(vault.pendingExecutor(), replacement);

        vm.warp(at);
        vm.expectEmit(true, true, true, true);
        emit IContinuumVault.ExecutorAuthorized(replacement, ver, rando);
        vm.prank(rando);
        vault.activatePendingExecutor();
        assertEq(vault.executor(), replacement);
        assertEq(vault.pendingExecutor(), address(0));
        assertEq(vault.activationTime(), 0);
        assertEq(vault.credentialVersion(), ver);
        assertFalse(vault.isRevoked(replacement));

        vm.prank(replacement);
        vault.pay(payable(payee), 1 ether, "m");
        assertEq(payee.balance, 1 ether);

        vm.expectRevert(IContinuumVault.NoPendingExecutor.selector);
        vault.activatePendingExecutor();
    }

    function test_RecoveryCancelBurnsKeyForever() public {
        _schedule(replacement, "r");
        uint64 ver = vault.credentialVersion();
        uint64 at = vault.activationTime();
        vm.expectEmit(true, true, true, true);
        emit IContinuumVault.PendingExecutorCancelled(replacement, ver, recovery, "no");
        vm.prank(recovery);
        vault.cancelPendingExecutor("no");
        assertTrue(vault.isRevoked(replacement));
        assertEq(vault.pendingExecutor(), address(0));
        assertEq(vault.activationTime(), 0);
        assertEq(vault.executor(), address(0));
        assertEq(vault.credentialVersion(), ver);

        vm.warp(at);
        vm.expectRevert(IContinuumVault.NoPendingExecutor.selector);
        vault.activatePendingExecutor();
        vm.prank(recovery);
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(replacement, "again");
        vm.prank(guardian);
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(replacement, "again");
        vm.prank(replacement);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
    }

    function test_CancelThenReRotateGetsFullDelay() public {
        _schedule(replacement, "r");
        vm.warp(block.timestamp + 2 minutes);
        vm.prank(recovery);
        vault.cancelPendingExecutor("no");
        address next = makeAddr("next");
        uint256 t = block.timestamp;
        vm.prank(guardian);
        vault.rotateExecutor(next, "fresh");
        assertEq(vault.pendingExecutor(), next);
        assertEq(vault.activationTime(), uint64(t) + vault.executorActivationDelay());
        assertEq(vault.credentialVersion(), 2);
        assertTrue(vault.isRevoked(replacement));
        assertFalse(vault.isRevoked(next));
    }

    function test_GuardianCannotRotateWhilePending() public {
        uint64 at = _schedule(replacement, "r");
        vm.warp(block.timestamp + 3 minutes);
        address other = makeAddr("other");
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.ExecutorActivationPending.selector, replacement, at));
        vault.rotateExecutor(other, "restart");
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.ExecutorActivationPending.selector, replacement, at));
        vault.rotateExecutor(replacement, "same");
        assertEq(vault.activationTime(), at);
        assertEq(vault.pendingExecutor(), replacement);
        assertEq(vault.executor(), address(0));
    }

    function test_GuardianRevokeBurnsPendingThenFreshDelay() public {
        _schedule(replacement, "r");
        uint64 ver = vault.credentialVersion();
        vm.warp(block.timestamp + 4 minutes);
        vm.expectEmit(true, true, true, true);
        emit IContinuumVault.PendingExecutorCancelled(replacement, ver, guardian, "give up");
        vm.prank(guardian);
        vault.revokeExecutor("give up");
        assertTrue(vault.isRevoked(replacement));
        assertEq(vault.pendingExecutor(), address(0));
        assertEq(vault.credentialVersion(), ver);

        address next = makeAddr("next");
        uint256 t = block.timestamp;
        vm.prank(guardian);
        vault.rotateExecutor(next, "fresh");
        assertEq(vault.pendingExecutor(), next);
        assertEq(vault.activationTime(), uint64(t) + vault.executorActivationDelay());
        assertEq(vault.credentialVersion(), ver + 1);
        vm.prank(guardian);
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(replacement, "back");
    }

    function test_RecoveryRotateIsImmediate() public {
        vm.prank(guardian);
        vault.freeze("g");
        vm.expectEmit(true, true, true, true);
        emit IContinuumVault.ExecutorRotated(executor, replacement, 1, recovery, "now");
        vm.prank(recovery);
        vault.rotateExecutor(replacement, "now");
        assertEq(vault.executor(), replacement);
        assertEq(vault.pendingExecutor(), address(0));
        assertEq(vault.activationTime(), 0);
        assertEq(vault.credentialVersion(), 1);
        assertFalse(vault.frozen());
        assertFalse(vault.frozenByRecovery());
        assertTrue(vault.isRevoked(executor));
        vm.prank(replacement);
        vault.pay(payable(payee), 1 ether, "m");
        assertEq(payee.balance, 1 ether);
    }

    function test_RecoveryRotateToPendingKeyDoesNotBurn() public {
        vm.prank(recovery);
        vault.freeze("owner");
        _schedule(replacement, "sched");
        assertTrue(vault.frozen());
        assertEq(vault.credentialVersion(), 1);
        vm.expectEmit(true, true, true, true);
        emit IContinuumVault.ExecutorRotated(address(0), replacement, 2, recovery, "take pending");
        vm.prank(recovery);
        vault.rotateExecutor(replacement, "take pending");
        assertFalse(vault.isRevoked(replacement));
        assertEq(vault.executor(), replacement);
        assertEq(vault.pendingExecutor(), address(0));
        assertEq(vault.activationTime(), 0);
        assertFalse(vault.frozen());
        assertFalse(vault.frozenByRecovery());
        vm.prank(replacement);
        vault.pay(payable(payee), 1 ether, "m");
        assertEq(payee.balance, 1 ether);
    }

    function test_RecoveryRotateToOtherKeyBurnsAndEmits() public {
        vm.prank(recovery);
        vault.freeze("owner");
        _schedule(replacement, "sched");
        uint64 ver = vault.credentialVersion();
        address other = makeAddr("other");
        vm.expectEmit(true, true, true, true);
        emit IContinuumVault.PendingExecutorCancelled(replacement, ver, recovery, "override");
        vm.expectEmit(true, true, true, true);
        emit IContinuumVault.ExecutorRotated(address(0), other, ver + 1, recovery, "override");
        vm.prank(recovery);
        vault.rotateExecutor(other, "override");
        assertTrue(vault.isRevoked(replacement));
        assertEq(vault.executor(), other);
        assertEq(vault.pendingExecutor(), address(0));
        assertFalse(vault.frozen());
        assertFalse(vault.frozenByRecovery());
        vm.prank(other);
        vault.pay(payable(payee), 1 ether, "m");
        assertEq(payee.balance, 1 ether);
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(IContinuumVault.NoPendingExecutor.selector);
        vault.activatePendingExecutor();
    }

    function test_GuardianFreezeDuringPendingHoldsAfterActivation() public {
        _schedule(replacement, "r");
        vm.prank(guardian);
        vault.freeze("during");
        assertFalse(vault.frozenByRecovery());
        _activatePending();
        assertTrue(vault.frozen());
        assertEq(vault.executor(), replacement);
        vm.prank(replacement);
        vm.expectRevert(IContinuumVault.VaultFrozen.selector);
        vault.pay(payable(payee), 1, "x");
    }

    function test_RecoveryFreezeDuringPendingHoldsAfterActivation() public {
        _schedule(replacement, "r");
        vm.prank(recovery);
        vault.freeze("during");
        _activatePending();
        assertTrue(vault.frozen());
        assertTrue(vault.frozenByRecovery());
        vm.prank(replacement);
        vm.expectRevert(IContinuumVault.VaultFrozen.selector);
        vault.pay(payable(payee), 1, "x");
    }

    function test_GuardianRotationUnderRecoveryFreezeKeepsIt() public {
        vm.prank(recovery);
        vault.freeze("owner");
        vm.prank(guardian);
        vault.rotateExecutor(replacement, "r");
        assertTrue(vault.frozen());
        assertTrue(vault.frozenByRecovery());
        assertEq(vault.executor(), address(0));
        _activatePending();
        assertTrue(vault.frozen());
        assertTrue(vault.frozenByRecovery());
        assertEq(vault.executor(), replacement);
        vm.prank(replacement);
        vm.expectRevert(IContinuumVault.VaultFrozen.selector);
        vault.pay(payable(payee), 1, "x");
    }

    function test_SetDelayOnlyRecoveryBoundsAndZeroIsInstant() public {
        vm.prank(guardian);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.setExecutorActivationDelay(0);
        vm.prank(rando);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.setExecutorActivationDelay(1);
        assertEq(vault.executorActivationDelay(), 10 minutes);

        vm.expectEmit(false, false, false, true);
        emit IContinuumVault.ExecutorActivationDelayChanged(
            DEFAULT_DELAY, MAX_DELAY
        );
        vm.prank(recovery);
        vault.setExecutorActivationDelay(MAX_DELAY);
        assertEq(vault.executorActivationDelay(), 1 days);

        uint256 t = block.timestamp;
        vm.prank(guardian);
        vault.rotateExecutor(replacement, "max");
        assertEq(vault.activationTime(), uint64(t) + MAX_DELAY);

        uint64 tooBig = MAX_DELAY + 1;
        vm.prank(recovery);
        vm.expectRevert(
            abi.encodeWithSelector(
                IContinuumVault.InvalidActivationDelay.selector, tooBig, MAX_DELAY
            )
        );
        vault.setExecutorActivationDelay(tooBig);
        assertEq(vault.executorActivationDelay(), 1 days);

        vm.prank(guardian);
        vault.revokeExecutor("clear");
        vm.expectEmit(false, false, false, true);
        emit IContinuumVault.ExecutorActivationDelayChanged(MAX_DELAY, 0);
        vm.prank(recovery);
        vault.setExecutorActivationDelay(0);

        vm.prank(guardian);
        vault.freeze("g");
        vm.prank(recovery);
        vault.freeze("owner");
        address instant = makeAddr("instant");
        vm.prank(guardian);
        vault.rotateExecutor(instant, "now");
        assertEq(vault.executor(), instant);
        assertEq(vault.pendingExecutor(), address(0));
        assertEq(vault.activationTime(), 0);
        assertTrue(vault.frozen());
        assertTrue(vault.frozenByRecovery());
        assertTrue(vault.isRevoked(executor));
    }

    function test_ZeroDelayLiftsGuardianFreezeAndPayWorks() public {
        vm.prank(recovery);
        vault.setExecutorActivationDelay(0);
        vm.prank(guardian);
        vault.freeze("g");
        vm.prank(guardian);
        vault.rotateExecutor(replacement, "now");
        assertEq(vault.executor(), replacement);
        assertFalse(vault.frozen());
        vm.prank(replacement);
        vault.pay(payable(payee), 1 ether, "m");
        assertEq(payee.balance, 1 ether);
    }

    function test_ChangingDelayDoesNotMoveScheduledTime() public {
        _schedule(replacement, "r");
        uint64 at = vault.activationTime();
        vm.prank(recovery);
        vault.setExecutorActivationDelay(1 minutes);
        assertEq(vault.activationTime(), at);
        vm.warp(block.timestamp + 1 minutes);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.ExecutorNotYetActive.selector, at));
        vault.activatePendingExecutor();
        vm.prank(recovery);
        vault.setExecutorActivationDelay(0);
        assertEq(vault.activationTime(), at);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.ExecutorNotYetActive.selector, at));
        vault.activatePendingExecutor();
        vm.prank(recovery);
        vault.setExecutorActivationDelay(MAX_DELAY);
        assertEq(vault.activationTime(), at);
        vm.warp(at);
        vault.activatePendingExecutor();
        assertEq(vault.executor(), replacement);
    }

    function test_NominationsRefusePendingKey() public {
        _schedule(replacement, "r");
        vm.startPrank(recovery);
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.setGuardian(replacement);
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.setRecoveryAuthority(replacement);
        address nominee = makeAddr("nominee");
        vault.setGuardian(nominee);
        assertEq(vault.pendingGuardian(), nominee);
        vault.setGuardian(address(0));
        assertEq(vault.pendingGuardian(), address(0));
        assertEq(vault.pendingExecutor(), replacement);
        vm.stopPrank();
    }

    function test_AcceptsRefusePendingKey() public {
        address gNominee = makeAddr("gNominee");
        address rNominee = makeAddr("rNominee");
        vm.startPrank(recovery);
        vault.setGuardian(gNominee);
        vault.setRecoveryAuthority(rNominee);
        vm.stopPrank();
        // rotateExecutor refuses a nominee, so put each nominee in pendingExecutor directly
        // to check that the accept functions refuse a pending key on their own.
        _schedule(replacement, "r");
        _forcePending(gNominee);
        vm.prank(gNominee);
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.acceptGuardian();
        assertEq(vault.guardian(), guardian);

        _forcePending(rNominee);
        vm.prank(rNominee);
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.acceptRecoveryAuthority();
        assertEq(vault.recoveryAuthority(), recovery);
        assertEq(vault.pendingExecutor(), rNominee);
    }

    /// @dev Overwrite the address half of the slot shared by pendingExecutor and activationTime.
    function _forcePending(address key) internal {
        bytes32 slot = bytes32(stdstore.target(address(vault)).sig("pendingExecutor()").enable_packed_slots().find());
        uint256 word = uint256(vm.load(address(vault), slot));
        word = (word & ~uint256(type(uint160).max)) | uint256(uint160(key));
        vm.store(address(vault), slot, bytes32(word));
        assertEq(vault.pendingExecutor(), key);
    }

    function test_AcceptGuardianCancelsPending() public {
        address nominee = makeAddr("nominee");
        vm.prank(recovery);
        vault.setGuardian(nominee);
        _schedule(replacement, "r");
        uint64 ver = vault.credentialVersion();
        vm.expectEmit(true, true, false, true);
        emit IContinuumVault.GuardianChanged(guardian, nominee);
        vm.expectEmit(true, true, true, true);
        emit IContinuumVault.PendingExecutorCancelled(replacement, ver, nominee, "guardian changed");
        vm.prank(nominee);
        vault.acceptGuardian();
        assertEq(vault.guardian(), nominee);
        assertEq(vault.pendingGuardian(), address(0));
        assertEq(vault.pendingExecutor(), address(0));
        assertEq(vault.activationTime(), 0);
        assertTrue(vault.isRevoked(replacement));
        assertEq(vault.executor(), address(0));
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(IContinuumVault.NoPendingExecutor.selector);
        vault.activatePendingExecutor();
    }

    function test_AcceptRecoveryAuthorityDoesNotCancelPending() public {
        address nominee = makeAddr("newRecovery");
        vm.prank(recovery);
        vault.setRecoveryAuthority(nominee);
        uint64 at = _schedule(replacement, "r");
        vm.prank(nominee);
        vault.acceptRecoveryAuthority();
        assertEq(vault.recoveryAuthority(), nominee);
        assertEq(vault.pendingExecutor(), replacement);
        assertEq(vault.activationTime(), at);
        assertFalse(vault.isRevoked(replacement));
    }

    function test_CancelAndActivateRequirePendingAndCancelIsRecoveryOnly() public {
        vm.expectRevert(IContinuumVault.NoPendingExecutor.selector);
        vault.activatePendingExecutor();
        vm.prank(recovery);
        vm.expectRevert(IContinuumVault.NoPendingExecutor.selector);
        vault.cancelPendingExecutor("x");

        _schedule(replacement, "r");
        vm.prank(guardian);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.cancelPendingExecutor("no");
        vm.prank(rando);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.cancelPendingExecutor("no");
        assertEq(vault.pendingExecutor(), replacement);
    }

    function test_CompromisedGuardianKeyNeverPaysWhenOwnerCancels() public {
        address attacker = makeAddr("attacker");
        uint256 bal = address(vault).balance;
        vm.prank(guardian);
        vault.rotateExecutor(attacker, "compromised");
        vm.prank(attacker);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1 ether, "x");

        uint64 ver = vault.credentialVersion();
        vm.expectEmit(true, true, true, true);
        emit IContinuumVault.PendingExecutorCancelled(attacker, ver, recovery, "cancelled in window");
        vm.prank(recovery);
        vault.cancelPendingExecutor("cancelled in window");
        assertTrue(vault.isRevoked(attacker));

        vm.warp(block.timestamp + 10 minutes);
        vm.expectRevert(IContinuumVault.NoPendingExecutor.selector);
        vault.activatePendingExecutor();
        vm.prank(attacker);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1 ether, "x");
        vm.prank(recovery);
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(attacker, "retry");
        vm.prank(guardian);
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(attacker, "retry");
        assertEq(address(vault).balance, bal);
        assertEq(payee.balance, 0);
    }

    /// @dev The owner can still cancel after activationTime as long as nobody has activated.
    function test_CancelAfterActivationTimeBeforeActivation() public {
        uint64 at = _schedule(replacement, "r");
        vm.warp(at + 1 hours);
        vm.prank(recovery);
        vault.cancelPendingExecutor("late");
        assertTrue(vault.isRevoked(replacement));
        vm.expectRevert(IContinuumVault.NoPendingExecutor.selector);
        vault.activatePendingExecutor();
        assertEq(vault.executor(), address(0));
    }

    /// @dev Once activated, the key is an ordinary executor: cancel has nothing to act on and
    /// the owner uses revoke or rotate as before.
    function test_CancelAfterActivationRevertsAndRevokeStillWorks() public {
        _schedule(replacement, "r");
        _activatePending();
        vm.prank(recovery);
        vm.expectRevert(IContinuumVault.NoPendingExecutor.selector);
        vault.cancelPendingExecutor("too late");
        vm.prank(recovery);
        vault.revokeExecutor("owner");
        assertTrue(vault.isRevoked(replacement));
        assertEq(vault.executor(), address(0));
    }

    /// @dev A guardian rotation after a revoke (no current executor) schedules with previous = 0.
    function test_GuardianRotationFromEmptyExecutor() public {
        vm.prank(guardian);
        vault.revokeExecutor("r");
        uint64 at = uint64(block.timestamp) + DEFAULT_DELAY;
        vm.expectEmit(true, true, true, true);
        emit IContinuumVault.ExecutorRotated(address(0), replacement, 1, guardian, "fresh");
        vm.expectEmit(true, true, true, true);
        emit IContinuumVault.ExecutorActivationScheduled(replacement, 1, at, guardian);
        vm.prank(guardian);
        vault.rotateExecutor(replacement, "fresh");
        assertEq(vault.executor(), address(0));
        assertEq(vault.pendingExecutor(), replacement);
    }

    /// @dev Recovery revoke also burns a pending key, with both events.
    function test_RecoveryRevokeBurnsPending() public {
        _schedule(replacement, "r");
        vm.expectEmit(true, true, true, true);
        emit IContinuumVault.PendingExecutorCancelled(replacement, 1, recovery, "stop");
        vm.prank(recovery);
        vault.revokeExecutor("stop");
        assertTrue(vault.isRevoked(replacement));
        assertEq(vault.pendingExecutor(), address(0));
        assertEq(vault.activationTime(), 0);
    }

    /// @dev Activation clears the schedule, so a second guardian rotation is allowed again
    /// and gets its own full delay.
    function test_GuardianCanRotateAgainAfterActivation() public {
        _schedule(replacement, "r");
        _activatePending();
        address next = makeAddr("next");
        uint64 at = _schedule(next, "again");
        assertEq(at, uint64(block.timestamp) + DEFAULT_DELAY);
        assertTrue(vault.isRevoked(replacement));
        assertEq(vault.executor(), address(0));
        assertEq(vault.credentialVersion(), 2);
    }

    /// forge-config: default.fuzz.runs = 64
    function testFuzz_SetDelayBounds(uint64 delay) public {
        vm.prank(recovery);
        if (delay > MAX_DELAY) {
            vm.expectRevert(abi.encodeWithSelector(IContinuumVault.InvalidActivationDelay.selector, delay, MAX_DELAY));
            vault.setExecutorActivationDelay(delay);
            assertEq(vault.executorActivationDelay(), DEFAULT_DELAY);
            return;
        }
        vault.setExecutorActivationDelay(delay);
        vm.prank(guardian);
        vault.rotateExecutor(replacement, "fuzz");
        if (delay == 0) {
            assertEq(vault.executor(), replacement);
            assertEq(vault.pendingExecutor(), address(0));
        } else {
            assertEq(vault.executor(), address(0));
            assertEq(vault.activationTime(), uint64(block.timestamp) + delay);
            vm.warp(block.timestamp + delay - 1);
            vm.expectRevert(abi.encodeWithSelector(IContinuumVault.ExecutorNotYetActive.selector, vault.activationTime()));
            vault.activatePendingExecutor();
            vm.warp(block.timestamp + 1);
            vault.activatePendingExecutor();
            assertEq(vault.executor(), replacement);
        }
    }

    /// @dev Defence in depth: no public path revokes a key while it stays pending, so the
    /// revoked flag is written directly here to show activation re-checks it and fails closed.
    function test_ActivationRefusesRevokedPendingKey() public {
        uint64 at = _schedule(replacement, "r");
        stdstore.target(address(vault)).sig("isRevoked(address)").with_key(replacement).checked_write(true);
        assertTrue(vault.isRevoked(replacement));
        vm.warp(at);
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.activatePendingExecutor();
        assertEq(vault.executor(), address(0));
        // the owner clears it
        vm.prank(recovery);
        vault.cancelPendingExecutor("revoked");
        assertEq(vault.pendingExecutor(), address(0));
    }

    /// forge-config: default.fuzz.runs = 64
    function testFuzz_ActivationRespectsDelay(uint256 elapsed) public {
        uint64 delay = vault.executorActivationDelay();
        vm.prank(guardian);
        vault.rotateExecutor(replacement, "fuzz");
        uint64 at = vault.activationTime();
        elapsed = bound(elapsed, 0, uint256(delay) + 7 days);
        vm.warp(block.timestamp + elapsed);
        if (block.timestamp < at) {
            vm.expectRevert(abi.encodeWithSelector(IContinuumVault.ExecutorNotYetActive.selector, at));
            vault.activatePendingExecutor();
            assertEq(vault.executor(), address(0));
            assertEq(vault.pendingExecutor(), replacement);
        } else {
            vault.activatePendingExecutor();
            assertEq(vault.executor(), replacement);
            assertEq(vault.pendingExecutor(), address(0));
            vm.prank(replacement);
            vault.pay(payable(payee), 1, "f");
        }
        assertEq(vault.credentialVersion(), 1);
    }

    function test_NomineesCannotBeRotatedOntoAndHandoversComplete() public {
        address gNominee = makeAddr("gNominee");
        address rNominee = makeAddr("rNominee");
        vm.startPrank(recovery);
        vault.freeze("owner");
        vault.setGuardian(gNominee);
        vault.setRecoveryAuthority(rNominee);
        vm.stopPrank();

        address[2] memory callers = [guardian, recovery];
        for (uint256 i; i < 2; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
            vault.rotateExecutor(gNominee, "onto guardian nominee");
            vm.prank(callers[i]);
            vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
            vault.rotateExecutor(rNominee, "onto recovery nominee");
        }
        assertEq(vault.executor(), executor);
        assertEq(vault.pendingExecutor(), address(0));
        assertFalse(vault.isRevoked(gNominee));
        assertFalse(vault.isRevoked(rNominee));

        // a guardian revoke and a fresh proposal elsewhere do not stop the handovers
        vm.startPrank(guardian);
        vault.revokeExecutor("r");
        vault.rotateExecutor(replacement, "elsewhere");
        vm.stopPrank();
        vm.prank(gNominee);
        vault.acceptGuardian();
        assertEq(vault.guardian(), gNominee);
        assertTrue(vault.isRevoked(replacement));
        vm.prank(rNominee);
        vault.acceptRecoveryAuthority();
        assertEq(vault.recoveryAuthority(), rNominee);
        assertTrue(vault.frozenByRecovery());

        // once a nomination is withdrawn the address is an ordinary key again
        address other = makeAddr("other");
        vm.prank(rNominee);
        vault.setGuardian(other);
        vm.prank(rNominee);
        vault.setGuardian(address(0));
        vm.prank(gNominee);
        vault.rotateExecutor(other, "after withdrawal");
        assertEq(vault.pendingExecutor(), other);
    }

    // ---- rolling 24 hour window together with a delayed rotation ----

    /// @dev 23:59:00 UTC on a day in Dec 2026.
    uint256 constant LATE_EVENING = 1_796_428_740;

    function _payAs(address who, uint256 total) internal {
        for (uint256 sent = 0; sent < total; sent += PER_TX) {
            vm.prank(who);
            vault.pay(payable(payee), PER_TX, "m");
        }
    }

    /// @dev The window belongs to the vault: a pending key spends nothing, activation after
    /// midnight neither spends nor resets the window, and the activated key gets room back only
    /// when the old key's spend leaves the window (hour h + 25).
    function test_DelayedRotationAcrossMidnightKeepsRollingWindow() public {
        vm.warp(LATE_EVENING);
        _payAs(executor, DAILY);
        assertEq(vault.spentToday(), DAILY);

        uint64 at = _schedule(replacement, "rotate at 23:59");
        assertGt(at / 1 days, LATE_EVENING / 1 days, "activation falls on the next UTC day");
        vm.prank(replacement);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
        assertEq(vault.spentToday(), DAILY, "a pending key spends nothing");

        _activatePending();
        assertEq(vault.executor(), replacement);
        assertEq(vault.spentToday(), DAILY, "activation does not reset the window");
        vm.prank(replacement);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee), 1, "x");

        uint256 release = (LATE_EVENING / 1 hours + 25) * 1 hours;
        vm.warp(release - 1);
        vm.prank(replacement);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee), 1, "x");

        vm.warp(release);
        assertEq(vault.spentToday(), 0);
        _payAs(replacement, DAILY);
        assertEq(payee.balance, 2 * DAILY);
    }

    /// @dev A cancelled pending key and a recovery rotation leave the window untouched: the
    /// owner's new key gets only what is left of the limit, and the sum of payments within any
    /// 24 hours stays at most the limit.
    function test_CancelledRotationThenRecoveryRotationShareRollingWindow() public {
        address attacker = makeAddr("attacker");
        address fresh = makeAddr("fresh");
        vm.warp(LATE_EVENING);
        _payAs(executor, 6 ether);

        _schedule(attacker, "compromised guardian");
        vm.warp(block.timestamp + DEFAULT_DELAY - 1);
        vm.prank(recovery);
        vault.cancelPendingExecutor("not mine");
        assertEq(vault.spentToday(), 6 ether);

        vm.prank(recovery);
        vault.rotateExecutor(fresh, "owner rotation");
        assertEq(vault.executor(), fresh);
        assertEq(vault.spentToday(), 6 ether, "rotations neither spend nor reset");

        _payAs(fresh, DAILY - 6 ether);
        vm.prank(fresh);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee), 1, "x");
        assertEq(payee.balance, DAILY, "at most the limit within 24 hours across three keys");
        assertEq(attacker.balance, 0);
    }
}

contract RgToken {
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract RgRouter {
    uint256 public constant TOKENS_PER_TINYBAR = 100;

    receive() external payable {}

    function swapExactETHForTokens(uint256 minOut, address[] calldata path, address to, uint256)
        external
        payable
        returns (uint256[] memory amounts)
    {
        uint256 out = msg.value * TOKENS_PER_TINYBAR;
        require(out >= minOut, "MIN_OUT");
        RgToken(path[path.length - 1]).mint(to, out);
        amounts = new uint256[](path.length);
        amounts[0] = msg.value;
        amounts[path.length - 1] = out;
    }

    function swapExactTokensForETH(uint256 amountIn, uint256 minOut, address[] calldata path, address to, uint256)
        external
        returns (uint256[] memory amounts)
    {
        uint256 out = amountIn * 2;
        require(out >= minOut, "MIN_OUT");
        RgToken(path[0]).transferFrom(msg.sender, address(this), amountIn);
        (bool ok,) = payable(to).call{value: out}("");
        require(ok, "SEND");
        amounts = new uint256[](path.length);
        amounts[0] = amountIn;
        amounts[path.length - 1] = out;
    }
}

contract RgHts {
    function associateToken(address, address) external pure returns (int64) {
        return 22;
    }

    function approve(address, address, uint256) external pure returns (int64) {
        return 22;
    }
}

contract DefiRotationGuardTest is Test {
    address constant HTS = address(0x167);
    uint256 constant PER_TX = 2 ether;
    uint256 constant DAILY = 10 ether;

    address recovery = makeAddr("d-recovery");
    address guardian = makeAddr("d-guardian");
    address executor = makeAddr("d-executor");
    address replacement = makeAddr("d-replacement");
    address payee = makeAddr("d-payee");
    address rando = makeAddr("d-rando");

    RgToken whbar;
    RgToken sauce;
    RgRouter router;
    ContinuumVaultDefi vault;

    function setUp() public {
        vm.etch(HTS, address(new RgHts()).code);
        whbar = new RgToken();
        sauce = new RgToken();
        router = new RgRouter();
        vm.deal(address(router), 1000 ether);

        address[] memory allowed = new address[](1);
        allowed[0] = payee;
        address[] memory routers = new address[](1);
        routers[0] = address(router);
        address[] memory tokens = new address[](2);
        tokens[0] = address(whbar);
        tokens[1] = address(sauce);
        vault = new ContinuumVaultDefi(
            recovery, guardian, executor, PER_TX, DAILY, allowed, routers, tokens, new uint256[](2)
        );
        vm.deal(address(vault), 100 ether);
    }

    function _buyPath() internal view returns (address[] memory p) {
        p = new address[](2);
        p[0] = address(whbar);
        p[1] = address(sauce);
    }

    function _sellPath() internal view returns (address[] memory p) {
        p = new address[](2);
        p[0] = address(sauce);
        p[1] = address(whbar);
    }

    function _dl() internal view returns (uint256) {
        return block.timestamp + 300;
    }

    function _activatePending() internal {
        vm.warp(vault.activationTime());
        vault.activatePendingExecutor();
    }

    function test_PendingKeyCannotSwapOrAssociateAndNobodyCanPay() public {
        assertEq(vault.executorActivationDelay(), 10 minutes);
        vm.prank(guardian);
        vault.rotateExecutor(replacement, "r");
        assertEq(vault.executor(), address(0));

        address[5] memory callers = [replacement, executor, rando, guardian, recovery];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(IContinuumVault.NotExecutor.selector);
            vault.swapExactHbarForTokens(address(router), 1 ether, 1, _buyPath(), _dl());
            vm.prank(callers[i]);
            vm.expectRevert(IContinuumVault.NotExecutor.selector);
            vault.swapExactTokensForHbar(address(router), 1, 1, _sellPath(), _dl());
            vm.prank(callers[i]);
            vm.expectRevert(IContinuumVault.NotExecutor.selector);
            vault.pay(payable(payee), 1, "x");
        }

        vm.prank(replacement);
        vm.expectRevert(ContinuumVaultDefi.NotExecutorOrRecovery.selector);
        vault.associateToken(address(sauce));
        vm.prank(executor);
        vm.expectRevert(ContinuumVaultDefi.NotExecutorOrRecovery.selector);
        vault.associateToken(address(sauce));
        vm.prank(rando);
        vm.expectRevert(ContinuumVaultDefi.NotExecutorOrRecovery.selector);
        vault.associateToken(address(sauce));

        vm.prank(recovery);
        vault.associateToken(address(sauce));
    }

    function test_ActivationThenSwapAndPayWork() public {
        vm.prank(recovery);
        vault.setTokenLimit(address(sauce), type(uint256).max);
        sauce.mint(address(vault), 10 ether);
        vm.prank(guardian);
        vault.rotateExecutor(replacement, "r");
        _activatePending();
        assertEq(vault.executor(), replacement);

        vm.prank(replacement);
        vault.associateToken(address(sauce));
        vm.prank(replacement);
        uint256 out = vault.swapExactHbarForTokens(address(router), 1 ether, 1, _buyPath(), _dl());
        assertEq(out, 100 ether);
        assertEq(sauce.balanceOf(address(vault)), 110 ether);
        vm.prank(replacement);
        vault.swapExactTokensForHbar(address(router), 1 ether, 1, _sellPath(), _dl());
        vm.prank(replacement);
        vault.pay(payable(payee), 1 ether, "m");
        assertEq(payee.balance, 1 ether);
    }

    /// @dev Token and HBAR windows carry over a delayed rotation that activates after midnight.
    function test_TokenAndHbarWindowsCarryOverDelayedRotation() public {
        vm.warp(1_796_428_740); // 23:59:00 UTC
        vm.prank(recovery);
        vault.setTokenLimit(address(sauce), 5 ether);
        vm.prank(recovery);
        vault.associateToken(address(sauce));
        sauce.mint(address(vault), 20 ether);

        vm.prank(executor);
        vault.swapExactTokensForHbar(address(router), 5 ether, 1, _sellPath(), _dl());
        vm.prank(executor);
        vault.swapExactHbarForTokens(address(router), PER_TX, 1, _buyPath(), _dl());
        assertEq(vault.currentTokenSpent(address(sauce)), 5 ether);
        assertEq(vault.spentToday(), PER_TX);

        vm.prank(guardian);
        vault.rotateExecutor(replacement, "r");
        _activatePending();
        assertEq(vault.executor(), replacement);
        assertEq(vault.currentTokenSpent(address(sauce)), 5 ether);
        assertEq(vault.spentToday(), PER_TX);

        vm.prank(replacement);
        vm.expectRevert(
            abi.encodeWithSelector(ContinuumVaultDefi.TokenDailyLimitExceeded.selector, 5 ether + 1, 5 ether)
        );
        vault.swapExactTokensForHbar(address(router), 1, 1, _sellPath(), _dl());
        for (uint256 i = 0; i < 4; i++) {
            vm.prank(replacement);
            vault.pay(payable(payee), PER_TX, "m");
        }
        vm.prank(replacement);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee), 1, "x");

        vm.warp((uint256(1_796_428_740) / 1 hours + 25) * 1 hours);
        assertEq(vault.currentTokenSpent(address(sauce)), 0);
        vm.prank(replacement);
        vault.swapExactTokensForHbar(address(router), 5 ether, 1, _sellPath(), _dl());
    }

    function test_CompromisedGuardianKeyNeverSwapsWhenOwnerCancels() public {
        address attacker = makeAddr("d-attacker");
        vm.prank(guardian);
        vault.rotateExecutor(attacker, "compromised");
        vm.prank(attacker);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.swapExactHbarForTokens(address(router), 1 ether, 1, _buyPath(), _dl());
        vm.prank(attacker);
        vm.expectRevert(ContinuumVaultDefi.NotExecutorOrRecovery.selector);
        vault.associateToken(address(sauce));

        vm.prank(recovery);
        vault.cancelPendingExecutor("cancelled in window");
        assertTrue(vault.isRevoked(attacker));
        vm.warp(block.timestamp + 10 minutes);
        vm.prank(attacker);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.swapExactHbarForTokens(address(router), 1 ether, 1, _buyPath(), _dl());
        vm.prank(attacker);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
        assertEq(sauce.balanceOf(attacker), 0);
    }

    function test_FreezeDuringPendingHoldsForSwap() public {
        vm.prank(guardian);
        vault.rotateExecutor(replacement, "r");
        vm.prank(recovery);
        vault.freeze("during");
        _activatePending();
        assertTrue(vault.frozen());
        vm.prank(replacement);
        vm.expectRevert(IContinuumVault.VaultFrozen.selector);
        vault.swapExactHbarForTokens(address(router), 1 ether, 1, _buyPath(), _dl());
        vm.prank(replacement);
        vm.expectRevert(IContinuumVault.VaultFrozen.selector);
        vault.pay(payable(payee), 1, "x");
    }
}
