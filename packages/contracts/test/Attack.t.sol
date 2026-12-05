// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ContinuumVault} from "../src/ContinuumVault.sol";
import {IContinuumVault} from "../src/IContinuumVault.sol";

/// @dev Allowlisted recipient that tries to re-enter pay() from receive().
/// Records the revert data of the inner call so the test can assert *why* it failed.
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
        try vault.pay(payable(address(this)), msg.value, "reenter") {
            innerSucceeded = true;
        } catch (bytes memory err) {
            lastInnerRevert = err;
        }
    }

    /// lets the test use this contract as the executor (guardian can rotate to any address)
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

contract AttackTest is Test {
    ContinuumVault vault;

    // live Atlas parameters (tinybars): perTx 2 HBAR, daily 10 HBAR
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
    address attackerKey = makeAddr("attackerKey");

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

    function _drainDay(address who, address to) internal returns (uint256 sent) {
        uint256 room = DAILY - vault.spentToday();
        while (room > 0) {
            uint256 a = room > PER_TX ? PER_TX : room;
            _pay(who, to, a);
            sent += a;
            room -= a;
        }
    }

    // ====================================================================
    // 1. pay a stranger / removed recipient / 0 / roles
    // ====================================================================

    function test_Attack_PayStranger() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.RecipientNotAllowed.selector, stranger));
        vault.pay(payable(stranger), 1, "x");
    }

    function test_Attack_PayRemovedRecipient() public {
        _pay(executor, payee2, 1e8); // works while allowlisted
        vm.prank(recovery);
        vault.setRecipientAllowed(payee2, false);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.RecipientNotAllowed.selector, payee2));
        vault.pay(payable(payee2), 1, "x");
        // and the list view no longer contains it
        address[] memory list = vault.allowedRecipients();
        for (uint256 i = 0; i < list.length; i++) {
            assertTrue(list[i] != payee2);
        }
    }

    function test_Attack_PayZeroToStranger() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.RecipientNotAllowed.selector, stranger));
        vault.pay(payable(stranger), 0, "x");
    }

    function test_Attack_PayZeroAddress() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.RecipientNotAllowed.selector, address(0)));
        vault.pay(payable(address(0)), 1, "x");
    }

    /// @dev observation: a zero-amount pay to an allowlisted recipient succeeds and emits a
    /// Payment event with amount 0 (event noise for anything that counts Payment events).
    function test_Observation_ZeroPayToAllowlistedEmitsPayment() public {
        vm.recordLogs();
        _pay(executor, payee, 0);
        assertEq(vm.getRecordedLogs().length, 1);
        assertEq(vault.spentToday(), 0);
        assertEq(address(vault).balance, FUNDED);
    }

    function test_Attack_PaySelfGuardianRecoveryVault() public {
        address[4] memory targets = [executor, guardian, recovery, address(vault)];
        for (uint256 i = 0; i < targets.length; i++) {
            vm.prank(executor);
            vm.expectRevert(abi.encodeWithSelector(IContinuumVault.RecipientNotAllowed.selector, targets[i]));
            vault.pay(payable(targets[i]), 1, "x");
        }
        assertEq(address(vault).balance, FUNDED);
    }

    function test_Attack_StrangerAndRecoveryCannotPay() public {
        vm.prank(stranger);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
        vm.prank(recovery);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
    }

    function test_Attack_PayMoreThanBalanceRollsBackLimits() public {
        vm.prank(recovery);
        vault.sweep(payable(recovery), FUNDED - 1e8); // vault now holds 1 HBAR
        vm.prank(executor);
        vm.expectRevert(IContinuumVault.TransferFailed.selector);
        vault.pay(payable(payee), 2e8, "x");
        assertEq(vault.spentToday(), 0);
    }

    // ====================================================================
    // 2. limits
    // ====================================================================

    function test_Attack_PerTxPlusOne() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.PerTxLimitExceeded.selector, PER_TX + 1, PER_TX));
        vault.pay(payable(payee), PER_TX + 1, "x");
    }

    function test_Attack_PerTxMaxUint() public {
        vm.prank(executor);
        vm.expectRevert(
            abi.encodeWithSelector(IContinuumVault.PerTxLimitExceeded.selector, type(uint256).max, PER_TX)
        );
        vault.pay(payable(payee), type(uint256).max, "x");
    }

    function test_Attack_DailyViaManySmallPayments() public {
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

    function test_Attack_DailySpreadAcrossRecipients() public {
        _pay(executor, payee, 2e8);
        _pay(executor, payee2, 2e8);
        _pay(executor, payee, 2e8);
        _pay(executor, payee2, 2e8);
        _pay(executor, payee, 2e8);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee2), 1, "x");
    }

    function test_Attack_LimitLoweredMidDay() public {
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
        // next UTC day: the lowered limits apply cleanly
        vm.warp((block.timestamp / 1 days + 1) * 1 days);
        _pay(executor, payee, 1e8);
        assertEq(vault.spentToday(), 1e8);
    }

    function test_Attack_LimitsZeroHaltsPayments() public {
        vm.prank(recovery);
        vault.setLimits(0, 0);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.PerTxLimitExceeded.selector, 1, 0));
        vault.pay(payable(payee), 1, "x");
    }

    function test_Attack_RotationDoesNotResetDailySpend() public {
        _drainDay(executor, payee);
        vm.prank(guardian);
        vault.rotateExecutor(keyB, "fresh key, fresh budget?");
        vm.prank(keyB);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee), 1, "x");
        // revoke + rotate cycle does not reset it either
        vm.prank(guardian);
        vault.revokeExecutor("r");
        vm.prank(guardian);
        vault.rotateExecutor(keyC, "r");
        vm.prank(keyC);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee), 1, "x");
    }

    /// @notice KNOWN LIMITATION (documented in ContinuumVault.sol, FINDINGS F-003).
    /// Exactly 2 x dailyLimit = 20 HBAR (2_000_000_000 tinybars) leaves within ONE second:
    /// 10 HBAR at 23:59:59 UTC and 10 HBAR at 00:00:00 UTC. No 24h window can see more than 2x.
    function test_KnownLimitation_MidnightDoubleSpend() public {
        uint256 nextMidnight = (block.timestamp / 1 days + 1) * 1 days;
        vm.warp(nextMidnight - 1);
        uint256 a = _drainDay(executor, payee);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee), 1, "x");
        vm.warp(nextMidnight);
        uint256 b = _drainDay(executor, payee);
        assertEq(a + b, 2 * DAILY);
        assertEq(a + b, 2_000_000_000);
        assertEq(payee.balance, 2_000_000_000);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee), 1, "x");
        // not 3x: rest of the new day is blocked until the following midnight
        vm.warp(nextMidnight + 1 days - 1);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee), 1, "x");
    }

    // ====================================================================
    // 3. old keys after swaps
    // ====================================================================

    function test_Attack_OldKeyAfterRotate() public {
        vm.prank(guardian);
        vault.rotateExecutor(keyB, "r");
        vm.prank(executor);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
        assertTrue(vault.isRevoked(executor));
    }

    function test_Attack_OldKeyAfterRevoke() public {
        vm.prank(guardian);
        vault.revokeExecutor("r");
        assertEq(vault.executor(), address(0));
        vm.prank(executor);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
    }

    /// @notice BYPASS (theoretical, info): after revokeExecutor sets executor = address(0),
    /// `_requireExecutorActive` compares msg.sender == executor, so a call with msg.sender ==
    /// address(0) passes the executor check. No transaction can be signed by address(0) on
    /// Hedera/EVM, so this is unreachable in practice; an explicit `executor != address(0)` check
    /// (or NotExecutor when executor is zero) would make the revoked state fail closed by
    /// construction. Kept failing on purpose per review rules.
    /// After a revoke, executor == address(0), so only msg.sender == address(0) would pass the
    /// executor check. No transaction can be signed by address(0), so this is unreachable on chain;
    /// the test pins the current behaviour so a future change (e.g. an explicit zero check) is visible.
    function test_Observation_ZeroSenderAfterRevokeIsUnreachable() public {
        vm.prank(guardian);
        vault.revokeExecutor("r");
        assertEq(vault.executor(), address(0));
        uint256 before = payee.balance;
        vm.prank(address(0));
        vault.pay(payable(payee), 1, "x");
        assertEq(payee.balance, before + 1);
    }

    function test_Attack_DoubleRotationBothOldKeysDead() public {
        vm.prank(guardian);
        vault.rotateExecutor(keyB, "A->B");
        vm.prank(recovery);
        vault.rotateExecutor(keyC, "B->C");
        address[2] memory dead = [executor, keyB];
        for (uint256 i = 0; i < 2; i++) {
            vm.prank(dead[i]);
            vm.expectRevert(IContinuumVault.NotExecutor.selector);
            vault.pay(payable(payee), 1, "x");
            assertTrue(vault.isRevoked(dead[i]));
            // neither guardian nor recovery authority can bring them back
            vm.prank(guardian);
            vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
            vault.rotateExecutor(dead[i], "back");
            vm.prank(recovery);
            vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
            vault.rotateExecutor(dead[i], "back");
        }
        _pay(keyC, payee, 1);
        assertEq(vault.credentialVersion(), 2);
    }

    function test_Attack_RotateBackToRevokedAfterRevoke() public {
        vm.prank(guardian);
        vault.revokeExecutor("r");
        vm.prank(guardian);
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(executor, "undo");
    }

    /// @dev "pending" key: guardian installs X then immediately rotates away before X is used.
    /// X is burnt forever (cannot be reused by anyone).
    function test_Attack_StalePendingKeyCannotBeReused() public {
        vm.prank(guardian);
        vault.rotateExecutor(keyB, "pending");
        vm.prank(guardian);
        vault.rotateExecutor(keyC, "superseded");
        vm.prank(keyB);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
        vm.prank(recovery);
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(keyB, "reuse");
    }

    /// @dev Griefing (bounded, no funds): a compromised guardian can permanently blacklist any
    /// address it knows, e.g. the replacement key the owner has announced/pre-registered, by
    /// rotating to it and then away. The recovery authority must then use a different key.
    function test_Grief_GuardianBlacklistsOwnersPlannedKey() public {
        address ownersPlannedKey = makeAddr("ownersPlannedKey");
        vm.startPrank(guardian);
        vault.rotateExecutor(ownersPlannedKey, "grief");
        vault.rotateExecutor(attackerKey, "grief");
        vm.stopPrank();
        vm.prank(recovery);
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(ownersPlannedKey, "recover");
        // recovery still possible with another fresh key
        vm.prank(recovery);
        vault.rotateExecutor(makeAddr("otherFresh"), "recover");
        assertEq(address(vault).balance, FUNDED);
    }

    /// @dev observation: revokeExecutor does not bump credentialVersion; consumers that key on
    /// credentialVersion alone see no change after a revoke (executor becomes address(0)).
    function test_Observation_RevokeDoesNotBumpCredentialVersion() public {
        uint64 v = vault.credentialVersion();
        vm.prank(guardian);
        vault.revokeExecutor("r");
        assertEq(vault.credentialVersion(), v);
        assertEq(vault.executor(), address(0));
    }

    // ====================================================================
    // 4. Continuum (guardian) moving funds
    // ====================================================================

    function test_Attack_GuardianDirectCallsAllRevert() public {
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
        vault.setGuardian(attackerKey);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.setRecoveryAuthority(attackerKey);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.unfreeze();
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(guardian, "self");
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(recovery, "ra");
        vm.stopPrank();
        assertEq(address(vault).balance, FUNDED);
    }

    function test_Attack_GuardianCannotLiftRecoveryFreezeViaRevokeThenRotate() public {
        vm.prank(recovery);
        vault.freeze("owner freeze");
        vm.startPrank(guardian);
        vault.revokeExecutor("r");
        vault.rotateExecutor(attackerKey, "r");
        vault.freeze("g"); // guardian freeze must not downgrade
        vault.rotateExecutor(keyB, "r2");
        vm.stopPrank();
        assertTrue(vault.frozen());
        vm.prank(keyB);
        vm.expectRevert(IContinuumVault.VaultFrozen.selector);
        vault.pay(payable(payee), 1, "x");
    }

    /// @notice Indirect path, quantified. A compromised guardian installs its own executor key.
    /// Max loss: dailyLimit (10 HBAR) per UTC day, ONLY to allowlisted recipients; nothing reaches
    /// the attacker unless it also controls an allowlisted recipient. 2x across midnight.
    function test_BoundedLoss_GuardianInstalledExecutorPerDay() public {
        vm.prank(guardian);
        vault.rotateExecutor(attackerKey, "compromised guardian");
        vm.prank(attackerKey);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.RecipientNotAllowed.selector, attackerKey));
        vault.pay(payable(attackerKey), 1, "x");
        uint256 sent = _drainDay(attackerKey, payee);
        assertEq(sent, DAILY);
        vm.prank(attackerKey);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee), 1, "x");
        assertEq(address(vault).balance, FUNDED - DAILY);
        assertEq(attackerKey.balance, 0);
        assertEq(guardian.balance, 0);

        // owner response: freeze (guardian cannot lift), replace guardian, rotate, sweep
        vm.prank(recovery);
        vault.freeze("incident");
        vm.prank(guardian);
        vault.rotateExecutor(makeAddr("attackerKey2"), "try unfreeze");
        assertTrue(vault.frozen());
        vm.startPrank(recovery);
        vault.setGuardian(makeAddr("newGuardian"));
        vault.rotateExecutor(makeAddr("cleanKey"), "recovered");
        vault.sweep(payable(recovery), address(vault).balance);
        vm.stopPrank();
        assertEq(recovery.balance, FUNDED - DAILY);
    }

    /// @notice With the midnight boundary the guardian-installed executor moves exactly 2x daily
    /// (20 HBAR) to allowlisted recipients within one second.
    function test_BoundedLoss_GuardianInstalledExecutorAcrossMidnight() public {
        vm.prank(guardian);
        vault.rotateExecutor(attackerKey, "compromised guardian");
        uint256 nextMidnight = (block.timestamp / 1 days + 1) * 1 days;
        vm.warp(nextMidnight - 1);
        uint256 sent = _drainDay(attackerKey, payee);
        vm.warp(nextMidnight);
        sent += _drainDay(attackerKey, payee2);
        assertEq(sent, 2 * DAILY);
        assertEq(address(vault).balance, FUNDED - 2 * DAILY);
    }

    /// @dev guardian can set the executor to an allowlisted recipient's address (no check). Only
    /// matters if the guardian controls that recipient; loss stays inside the same bound.
    function test_Observation_GuardianCanInstallAllowlistedRecipientAsExecutor() public {
        vm.prank(guardian);
        vault.rotateExecutor(payee, "payee as executor");
        uint256 sent = _drainDay(payee, payee);
        assertEq(sent, DAILY);
        assertEq(payee.balance, DAILY);
    }

    // ====================================================================
    // 5. reentrancy / reverting recipients
    // ====================================================================

    function test_Attack_ReentrantRecipientIsExecutor() public {
        ReentrantRecipient r = new ReentrantRecipient(vault);
        vm.prank(recovery);
        vault.setRecipientAllowed(address(r), true);
        // worst case: guardian makes the allowlisted contract the executor too, so re-entry passes
        // the executor check if the guard were missing
        vm.prank(guardian);
        vault.rotateExecutor(address(r), "r");
        r.doPay(payable(address(r)), PER_TX);
        assertFalse(r.innerSucceeded());
        assertEq(r.lastInnerRevert(), abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector));
        assertEq(address(r).balance, PER_TX);
        assertEq(vault.spentToday(), PER_TX);
    }

    function test_Attack_ReentrantRecipientNotExecutor() public {
        ReentrantRecipient r = new ReentrantRecipient(vault);
        vm.prank(recovery);
        vault.setRecipientAllowed(address(r), true);
        _pay(executor, address(r), 1e8);
        assertFalse(r.innerSucceeded());
        assertEq(r.lastInnerRevert(), abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector));
        assertEq(address(vault).balance, FUNDED - 1e8);
    }

    function test_Attack_RevertingRecipient() public {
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
    // 7a. fuzz
    // ====================================================================

    /// forge-config: default.fuzz.runs = 256
    function testFuzz_Attack_PayOnlyAllowlistedWithinLimits(address caller, address to, uint256 amount) public {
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

    /// forge-config: default.fuzz.runs = 256
    function testFuzz_Attack_GuardianNeverMovesBalance(uint8 action, address arg, uint256 n) public {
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
// 7b. invariant with handler
// ========================================================================

contract VaultHandler is Test {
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
    bool public guardianMovedFunds;
    bool public strangerMovedFunds;

    constructor(ContinuumVault v, address g, address r, address[] memory a, address[] memory s) {
        vault = v;
        guardian = g;
        recovery = r;
        allowed = a;
        strangers = s;
        for (uint256 i = 0; i < 6; i++) {
            keyPool.push(address(uint160(0xC0FFEE00 + i)));
        }
        // a revoked address could otherwise be the payee/strangers too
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
        } catch {}
    }

    function strangerAttack(uint256 seed, uint256 amount) external {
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
        vm.prank(guardian);
        vault.revokeExecutor("h");
        _recordRevoke(prev);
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

    function recoveryUnfreeze() external {
        vm.prank(recovery);
        vault.unfreeze();
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 0, 2 days));
    }
}

contract AttackInvariantTest is Test {
    ContinuumVault vault;
    VaultHandler handler;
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
        handler = new VaultHandler(vault, guardian, recovery, allowed, strangers);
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
    function invariant_DailyOutflowBounded() public view {
        assertLe(handler.maxDayOutflow(), 10e8);
    }
}
