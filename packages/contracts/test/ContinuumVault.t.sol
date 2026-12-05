// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ContinuumVault} from "../src/ContinuumVault.sol";
import {IContinuumVault} from "../src/IContinuumVault.sol";

contract ContinuumVaultTest is Test {
    ContinuumVault vault;

    address recovery = makeAddr("recovery");
    address guardian = makeAddr("guardian");
    address executor = makeAddr("executor");
    address replacement = makeAddr("replacement");
    address payee = makeAddr("payee");
    address rando = makeAddr("rando");

    uint256 constant PER_TX = 2 ether; // "ether" here stands in for tinybar-denominated units
    uint256 constant DAILY = 10 ether;

    event Payment(address indexed executor, address indexed recipient, uint256 amount, string memo);
    event ExecutorRotated(
        address indexed previous, address indexed replacement, uint64 credentialVersion, address indexed by, string reason
    );
    event ExecutorRevoked(address indexed executor, uint64 indexed credentialVersion, address indexed by, string reason);
    event Frozen(address indexed by, string reason);
    event Deposit(address indexed from, uint256 amount);
    event Swept(address indexed to, uint256 amount);

    function setUp() public {
        address[] memory allowed = new address[](1);
        allowed[0] = payee;
        vault = new ContinuumVault(recovery, guardian, executor, PER_TX, DAILY, allowed);
        vm.deal(address(vault), 100 ether);
    }

    function _payAs(address who, address to, uint256 amount) internal {
        vm.prank(who);
        vault.pay(payable(to), amount, "memo");
    }

    /// @dev Guardian rotation is delayed; warp to activationTime and activate.
    function _activatePending() internal {
        vm.warp(vault.activationTime());
        vault.activatePendingExecutor();
    }

    // ---------- permitted paths ----------

    function test_PermittedPayWorks() public {
        vm.expectEmit(true, true, false, true);
        emit Payment(executor, payee, 1 ether, "memo");
        _payAs(executor, payee, 1 ether);
        assertEq(payee.balance, 1 ether);
        assertEq(vault.spentToday(), 1 ether);
    }

    function test_ReceiveEmitsDeposit() public {
        vm.expectEmit(true, false, false, true);
        emit Deposit(rando, 5 ether);
        vm.deal(rando, 5 ether);
        vm.prank(rando);
        (bool ok,) = address(vault).call{value: 5 ether}("");
        assertTrue(ok);
    }

    function test_RecoverySweep() public {
        vm.expectEmit(true, false, false, true);
        emit Swept(recovery, 3 ether);
        vm.prank(recovery);
        vault.sweep(payable(recovery), 3 ether);
    }

    // ---------- executor pay rejects ----------

    function test_RevertWhen_PayToNonAllowlisted() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.RecipientNotAllowed.selector, rando));
        vault.pay(payable(rando), 1 ether, "x");
    }

    function test_RevertWhen_PayOverPerTx() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.PerTxLimitExceeded.selector, PER_TX + 1, PER_TX));
        vault.pay(payable(payee), PER_TX + 1, "x");
    }

    function test_RevertWhen_PayOverDailyExactly() public {
        for (uint256 i = 0; i < 5; i++) _payAs(executor, payee, PER_TX);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee), 1, "x");
    }

    function test_RevertWhen_PayWhileFrozen() public {
        vm.prank(guardian);
        vault.freeze("incident");
        vm.prank(executor);
        vm.expectRevert(IContinuumVault.VaultFrozen.selector);
        vault.pay(payable(payee), 1, "x");
    }

    function test_RevertWhen_PayByNonExecutor() public {
        vm.prank(rando);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
        vm.prank(recovery);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
        vm.prank(guardian);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
    }

    // ---------- guardian restrictions ----------

    function test_GuardianCannotAdminister() public {
        vm.startPrank(guardian);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.sweep(payable(guardian), 1);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.setLimits(1, 1);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.setRecipientAllowed(rando, true);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.setGuardian(rando);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.setRecoveryAuthority(rando);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.unfreeze();
        vm.stopPrank();
    }

    function test_GuardianCanFreeze() public {
        vm.expectEmit(true, false, false, true);
        emit Frozen(guardian, "suspicious");
        vm.prank(guardian);
        vault.freeze("suspicious");
        assertTrue(vault.frozen());
    }

    // ---------- revoke / rotate ----------

    function test_RevokedExecutorCannotPay() public {
        vm.expectEmit(true, true, true, false);
        emit ExecutorRevoked(executor, 0, guardian, "leak");
        vm.prank(guardian);
        vault.revokeExecutor("leak");
        assertEq(vault.executor(), address(0));
        assertTrue(vault.isRevoked(executor));
        vm.prank(executor);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");
    }

    function test_RotateExecutor() public {
        vm.prank(guardian);
        vault.freeze("incident");
        vm.expectEmit(true, true, false, true);
        emit ExecutorRotated(executor, replacement, 1, guardian, "rotate");
        vm.prank(guardian);
        vault.rotateExecutor(replacement, "rotate");
        assertEq(vault.credentialVersion(), 1);
        assertFalse(vault.frozen(), "rotation unfreezes");
        assertTrue(vault.isRevoked(executor));

        // old key cannot pay
        vm.prank(executor);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.pay(payable(payee), 1, "x");

        _activatePending();
        assertEq(vault.executor(), replacement);

        // replacement can pay
        _payAs(replacement, payee, 1 ether);
        assertEq(payee.balance, 1 ether);
    }

    function test_RevertWhen_RotateToInvalid() public {
        vm.startPrank(guardian);
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(address(0), "x");
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(executor, "x"); // current
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(guardian, "x");
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(recovery, "x");
        vm.stopPrank();

        // previously revoked cannot come back
        vm.prank(guardian);
        vault.rotateExecutor(replacement, "first");
        vm.prank(guardian);
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(executor, "revoked key cannot return");
    }

    function test_RotateByNonGuardianReverts() public {
        vm.prank(rando);
        vm.expectRevert(IContinuumVault.NotGuardianOrRecovery.selector);
        vault.rotateExecutor(replacement, "x");
        vm.prank(executor);
        vm.expectRevert(IContinuumVault.NotGuardianOrRecovery.selector);
        vault.rotateExecutor(replacement, "x");
    }

    function test_RecoveryAuthorityCanRotate() public {
        vm.prank(recovery);
        vault.rotateExecutor(replacement, "owner rotate");
        assertEq(vault.executor(), replacement);
    }

    function test_RecoveryAuthorityUnfreezes() public {
        vm.prank(guardian);
        vault.freeze("x");
        vm.prank(recovery);
        vault.unfreeze();
        assertFalse(vault.frozen());
    }

    // ---------- recovery authority admin ----------

    function test_RevertWhen_ConstructorPerTxAboveDaily() public {
        address[] memory allowed = new address[](1);
        allowed[0] = payee;
        vm.expectRevert(IContinuumVault.InvalidLimits.selector);
        new ContinuumVault(recovery, guardian, executor, 11 ether, 10 ether, allowed);
    }

    function test_RevertWhen_SetLimitsPerTxAboveDaily() public {
        vm.prank(recovery);
        vm.expectRevert(IContinuumVault.InvalidLimits.selector);
        vault.setLimits(DAILY + 1, DAILY);
        // unchanged
        assertEq(vault.perTxLimit(), PER_TX);
        assertEq(vault.dailyLimit(), DAILY);
    }

    function test_SetGuardianIsTwoStep() public {
        address nominee = makeAddr("newGuardian");
        vm.prank(recovery);
        vault.setGuardian(nominee);
        // nomination does not hand over the role
        assertEq(vault.guardian(), guardian);
        assertEq(vault.pendingGuardian(), nominee);

        // a stranger, the current guardian, and the recovery authority cannot accept
        vm.prank(rando);
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.acceptGuardian();
        vm.prank(guardian);
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.acceptGuardian();
        vm.prank(recovery);
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.acceptGuardian();
        assertEq(vault.guardian(), guardian);

        vm.prank(nominee);
        vault.acceptGuardian();
        assertEq(vault.guardian(), nominee);
        assertEq(vault.pendingGuardian(), address(0));

        // the new guardian can freeze; the previous one cannot
        vm.prank(nominee);
        vault.freeze("new guardian");
        assertTrue(vault.frozen());
        vm.prank(guardian);
        vm.expectRevert(IContinuumVault.NotGuardianOrRecovery.selector);
        vault.freeze("old guardian");
    }

    function test_SetRecoveryAuthorityIsTwoStep() public {
        address nominee = makeAddr("newRecovery");
        vm.prank(recovery);
        vault.setRecoveryAuthority(nominee);
        assertEq(vault.recoveryAuthority(), recovery);
        assertEq(vault.pendingRecoveryAuthority(), nominee);

        vm.prank(rando);
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.acceptRecoveryAuthority();
        // still the old authority until accept
        vm.prank(recovery);
        vault.unfreeze();

        vm.prank(nominee);
        vault.acceptRecoveryAuthority();
        assertEq(vault.recoveryAuthority(), nominee);
        assertEq(vault.pendingRecoveryAuthority(), address(0));

        // only the new authority can sweep
        vm.prank(recovery);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.sweep(payable(recovery), 1 ether);
        vm.prank(nominee);
        vault.sweep(payable(nominee), 1 ether);
        assertEq(nominee.balance, 1 ether);
    }

    function test_RevertWhen_NominateZeroOrCollidingRole() public {
        vm.startPrank(recovery);
        // zero cancels rather than nominating an un-acceptable address
        vault.setGuardian(rando);
        assertEq(vault.pendingGuardian(), rando);
        vault.setGuardian(address(0));
        assertEq(vault.pendingGuardian(), address(0));
        vault.setRecoveryAuthority(address(0));
        assertEq(vault.pendingRecoveryAuthority(), address(0));

        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.setGuardian(executor);
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.setGuardian(recovery);
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.setGuardian(guardian);
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.setRecoveryAuthority(executor);
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.setRecoveryAuthority(guardian);
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.setRecoveryAuthority(recovery);
        vm.stopPrank();

        // nobody can accept when nothing is pending, including address(0)
        vm.prank(address(0));
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.acceptGuardian();
        vm.prank(address(0));
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.acceptRecoveryAuthority();
        assertEq(vault.guardian(), guardian);
        assertEq(vault.recoveryAuthority(), recovery);
    }

    function test_RevertWhen_RotatingOntoANominee() public {
        address nominee = makeAddr("nominee");
        vm.prank(recovery);
        vault.setGuardian(nominee);
        vm.prank(guardian);
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(nominee, "rotated onto the nominee");
        assertEq(vault.executor(), executor);
        assertEq(vault.pendingExecutor(), address(0));
        vm.prank(nominee);
        vault.acceptGuardian();
        assertEq(vault.guardian(), nominee);
    }

    function test_RevertWhen_RetiredExecutorAcceptsRole() public {
        vm.prank(guardian);
        vault.rotateExecutor(replacement, "rotate");
        // executor is now revoked; nominate it as guardian and try to accept
        vm.prank(recovery);
        vault.setGuardian(executor);
        vm.prank(executor);
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.acceptGuardian();
    }

    function test_NewRecoveryAuthorityDropsOldGuardianNomination() public {
        address newRecovery = makeAddr("newRecovery");
        address nominee = makeAddr("nominee");
        vm.startPrank(recovery);
        vault.setGuardian(nominee);
        vault.setRecoveryAuthority(newRecovery);
        vm.stopPrank();
        vm.prank(newRecovery);
        vault.acceptRecoveryAuthority();
        assertEq(vault.pendingGuardian(), address(0));
        vm.prank(nominee);
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.acceptGuardian();
        assertEq(vault.guardian(), guardian);
    }

    function test_RenominationReplacesPendingRole() public {
        address first = makeAddr("firstNominee");
        address second = makeAddr("secondNominee");
        vm.startPrank(recovery);
        vault.setGuardian(first);
        vault.setGuardian(second);
        vault.setRecoveryAuthority(first);
        vault.setRecoveryAuthority(second);
        vm.stopPrank();
        assertEq(vault.pendingGuardian(), second);
        assertEq(vault.pendingRecoveryAuthority(), second);

        vm.prank(first);
        vm.expectRevert(IContinuumVault.InvalidRole.selector);
        vault.acceptGuardian();
        vm.prank(second);
        vault.acceptGuardian();
        assertEq(vault.guardian(), second);
    }

    function test_RecoverySetsLimitsAndAllowlist() public {
        vm.prank(recovery);
        vault.setLimits(3 ether, 30 ether);
        assertEq(vault.perTxLimit(), 3 ether);
        vm.prank(recovery);
        vault.setRecipientAllowed(rando, true);
        assertTrue(vault.isAllowedRecipient(rando));
        address[] memory list = vault.allowedRecipients();
        assertEq(list.length, 2);
        vm.prank(recovery);
        vault.setRecipientAllowed(rando, false);
        assertFalse(vault.isAllowedRecipient(rando));
        assertEq(vault.allowedRecipients().length, 1);
    }

    function test_RevertWhen_SweepByNonRecovery() public {
        vm.prank(executor);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.sweep(payable(executor), 1 ether);
    }

    // ---------- daily window ----------

    function test_DailyWindowReleasesAfter25Hours() public {
        for (uint256 i = 0; i < 5; i++) _payAs(executor, payee, PER_TX);
        assertEq(vault.spentToday(), DAILY);
        // rolling window: spend is released at the start of the 25th clock hour after it
        vm.warp(block.timestamp + 25 hours);
        _payAs(executor, payee, PER_TX);
        assertEq(vault.spentToday(), PER_TX);
    }

    function test_SpentTodayViewIsWindowAware() public {
        _payAs(executor, payee, PER_TX);
        assertEq(vault.spentToday(), PER_TX);
        // a day later the spend still counts (rolling 24 hours, not the UTC day)
        vm.warp(block.timestamp + 1 days);
        assertEq(vault.spentToday(), PER_TX);
        // the window passes with no further writes: the view must report 0, not stale spend
        vm.warp(block.timestamp + 1 hours);
        assertEq(vault.spentToday(), 0);
    }

    // ---------- freeze attribution ----------

    function test_GuardianRotateCannotLiftRecoveryFreeze() public {
        vm.prank(recovery);
        vault.freeze("owner incident");
        assertTrue(vault.frozenByRecovery());

        vm.prank(guardian);
        vault.rotateExecutor(replacement, "rotate during recovery freeze");
        assertTrue(vault.frozen(), "guardian rotation must not lift a recovery freeze");
        assertTrue(vault.frozenByRecovery());
        _activatePending();
        assertEq(vault.executor(), replacement, "rotation itself still happens");
        assertTrue(vault.frozen(), "activation must not lift a recovery freeze");

        // replacement cannot pay while still frozen
        vm.prank(replacement);
        vm.expectRevert(IContinuumVault.VaultFrozen.selector);
        vault.pay(payable(payee), 1, "x");
    }

    function test_GuardianFreezeDoesNotDowngradeRecoveryFreeze() public {
        vm.prank(recovery);
        vault.freeze("owner incident");
        vm.prank(guardian);
        vault.freeze("guardian adds freeze");
        assertTrue(vault.frozenByRecovery(), "guardian freeze must not clear recovery attribution");
    }

    function test_GuardianRotateLiftsGuardianFreeze() public {
        vm.prank(guardian);
        vault.freeze("guardian incident");
        assertFalse(vault.frozenByRecovery());
        vm.prank(guardian);
        vault.rotateExecutor(replacement, "rotate");
        assertFalse(vault.frozen());
        assertFalse(vault.frozenByRecovery());
    }

    function test_RecoveryRotateLiftsRecoveryFreeze() public {
        vm.prank(recovery);
        vault.freeze("owner incident");
        vm.prank(recovery);
        vault.rotateExecutor(replacement, "owner rotate");
        assertFalse(vault.frozen());
        assertFalse(vault.frozenByRecovery());
    }

    function test_RecoveryUnfreezeClearsAttribution() public {
        vm.prank(recovery);
        vault.freeze("owner incident");
        assertTrue(vault.frozenByRecovery());
        vm.prank(recovery);
        vault.unfreeze();
        assertFalse(vault.frozen());
        assertFalse(vault.frozenByRecovery());
    }

    // ---------- fuzz ----------

    function testFuzz_LimitEnforcement(uint256 amount, uint256 perTx, uint256 daily) public {
        perTx = bound(perTx, 1, 100 ether);
        daily = bound(daily, perTx, 100 ether); // constructor requires perTx <= daily
        amount = bound(amount, 0, 200 ether);

        address[] memory allowed = new address[](1);
        allowed[0] = payee;
        ContinuumVault v = new ContinuumVault(recovery, guardian, executor, perTx, daily, allowed);
        vm.deal(address(v), 1_000 ether);

        bool shouldPass = amount <= perTx && amount <= daily;
        vm.prank(executor);
        if (shouldPass) {
            v.pay(payable(payee), amount, "f");
        } else if (amount > perTx) {
            vm.expectRevert(abi.encodeWithSelector(IContinuumVault.PerTxLimitExceeded.selector, amount, perTx));
            v.pay(payable(payee), amount, "f");
        } else {
            vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, amount, daily));
            v.pay(payable(payee), amount, "f");
        }
    }
}
