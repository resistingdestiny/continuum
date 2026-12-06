// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ContinuumVault} from "../src/ContinuumVault.sol";
import {ContinuumVaultDefi} from "../src/ContinuumVaultDefi.sol";
import {IContinuumVault} from "../src/IContinuumVault.sol";
import {MockERC20, MockRouter, MockHTS} from "./ContinuumVaultDefi.t.sol";

/// @notice The HBAR dailyLimit holds over any rolling 24 hour interval, at hour granularity:
/// spend made during clock hour h is released at the first second of hour h + 25.
contract RollingWindowTest is Test {
    ContinuumVault vault;

    uint256 constant PER_TX = 2e8;
    uint256 constant DAILY = 10e8;
    uint256 constant FUNDED = 10_000e8;
    // 2026-12-07 00:00:00 UTC, a midnight and an hour boundary
    uint256 constant MIDNIGHT = 1_796_601_600;

    address recovery = makeAddr("recovery");
    address guardian = makeAddr("guardian");
    address executor = makeAddr("executor");
    address payee = makeAddr("payee");

    function setUp() public {
        vm.warp(MIDNIGHT - 12 hours);
        address[] memory allowed = new address[](1);
        allowed[0] = payee;
        vault = new ContinuumVault(recovery, guardian, executor, PER_TX, DAILY, allowed);
        vm.deal(address(vault), FUNDED);
    }

    function _pay(uint256 amount) internal {
        vm.prank(executor);
        vault.pay(payable(payee), amount, "m");
    }

    function _expectDailyRevert(uint256 amount, uint256 wouldSpend) internal {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, wouldSpend, DAILY));
        vault.pay(payable(payee), amount, "m");
    }

    function _fill() internal {
        for (uint256 i = 0; i < DAILY / PER_TX; i++) _pay(PER_TX);
    }

    function _hourStart(uint256 t) internal pure returns (uint256) {
        return (t / 1 hours) * 1 hours;
    }

    // ---------- the old midnight double spend ----------

    function test_RevertWhen_FullLimitAgainJustAfterMidnight() public {
        vm.warp(MIDNIGHT - 60); // 23:59
        _fill();
        assertEq(vault.spentToday(), DAILY);
        vm.warp(MIDNIGHT + 60); // 00:01
        assertEq(vault.spentToday(), DAILY);
        _expectDailyRevert(1, DAILY + 1);
        assertEq(payee.balance, DAILY);
    }

    function test_RevertWhen_FullLimitAgainOneSecondEachSideOfMidnight() public {
        vm.warp(MIDNIGHT - 1); // 23:59:59
        _fill();
        vm.warp(MIDNIGHT + 1); // 00:00:01
        _expectDailyRevert(PER_TX, DAILY + PER_TX);
        // and it stays blocked for the rest of the next UTC day until the window passes
        vm.warp(MIDNIGHT + 23 hours);
        _expectDailyRevert(1, DAILY + 1);
    }

    // ---------- release time: hour of the spend + 25 hours ----------

    function test_SpendReleasedAtStartOfHourPlus25() public {
        uint256 t = MIDNIGHT + 5 hours + 1234;
        vm.warp(t);
        _fill();
        uint256 release = _hourStart(t) + 25 hours;
        vm.warp(release - 1);
        assertEq(vault.spentToday(), DAILY);
        _expectDailyRevert(1, DAILY + 1);
        vm.warp(release);
        assertEq(vault.spentToday(), 0);
        _fill();
        assertEq(vault.spentToday(), DAILY);
    }

    /// @dev Spend in the last second of an hour is counted for 24 hours plus 1 second.
    function test_LastSecondOfHourCountedFor24HoursPlusOneSecond() public {
        uint256 t = MIDNIGHT + 3 hours - 1;
        vm.warp(t);
        _fill();
        vm.warp(t + 24 hours);
        _expectDailyRevert(1, DAILY + 1);
        vm.warp(t + 24 hours + 1);
        assertEq(vault.spentToday(), 0);
        _pay(PER_TX);
    }

    /// @dev Spend in the first second of an hour is counted for exactly 25 hours.
    function test_FirstSecondOfHourCountedFor25Hours() public {
        uint256 t = MIDNIGHT + 3 hours;
        vm.warp(t);
        _fill();
        vm.warp(t + 25 hours - 1);
        _expectDailyRevert(1, DAILY + 1);
        vm.warp(t + 25 hours);
        assertEq(vault.spentToday(), 0);
        _pay(PER_TX);
    }

    /// @dev Exactly 24 hours after a full spend the window is still full, whatever the second.
    function testFuzz_FullSpendStillCountedAfter24Hours(uint256 offset) public {
        uint256 t = MIDNIGHT + bound(offset, 0, 30 days);
        vm.warp(t);
        _fill();
        vm.warp(t + 24 hours);
        _expectDailyRevert(1, DAILY + 1);
        vm.warp(t + 25 hours);
        assertEq(vault.spentToday(), 0);
    }

    // ---------- sliding ----------

    function test_SmallPaymentsSlideHourByHour() public {
        uint256 h0 = MIDNIGHT + 1 hours;
        // 1 HBAR at the start of each of 10 hours fills the window
        for (uint256 i = 0; i < 10; i++) {
            vm.warp(h0 + i * 1 hours);
            _pay(1e8);
        }
        assertEq(vault.spentToday(), DAILY);
        vm.warp(h0 + 24 hours + 59 minutes);
        _expectDailyRevert(1, DAILY + 1);
        // each hour from h0 + 25h one more HBAR is released, no more
        for (uint256 i = 0; i < 10; i++) {
            vm.warp(h0 + (25 + i) * 1 hours);
            assertEq(vault.spentToday(), DAILY - 1e8);
            _pay(1e8);
            _expectDailyRevert(1, DAILY + 1);
        }
    }

    function test_SpentTodayCountsOnlyTheLast25ClockHours() public {
        uint256 h0 = MIDNIGHT;
        vm.warp(h0 + 10 minutes);
        _pay(1e8);
        vm.warp(h0 + 12 hours + 10 minutes);
        _pay(2e8);
        vm.warp(h0 + 24 hours + 59 minutes);
        assertEq(vault.spentToday(), 3e8);
        vm.warp(h0 + 25 hours);
        assertEq(vault.spentToday(), 2e8);
        vm.warp(h0 + 37 hours - 1);
        assertEq(vault.spentToday(), 2e8);
        vm.warp(h0 + 37 hours);
        assertEq(vault.spentToday(), 0);
    }

    // ---------- recovery authority powers ----------

    function test_RevertWhen_LimitLoweredBelowWindowSpend() public {
        vm.warp(MIDNIGHT + 30 minutes);
        _pay(2e8);
        _pay(2e8);
        _pay(2e8); // 6 HBAR in the window
        vm.prank(recovery);
        vault.setLimits(1e8, 5e8);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, 6e8 + 1, 5e8));
        vault.pay(payable(payee), 1, "m");
        // the next UTC day does not help any more
        vm.warp(MIDNIGHT + 24 hours + 59 minutes);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, 6e8 + 1, 5e8));
        vault.pay(payable(payee), 1, "m");
        vm.warp(MIDNIGHT + 25 hours);
        _pay(1e8);
        assertEq(vault.spentToday(), 1e8);
    }

    function test_RecoveryRaisesLimitTakesEffectAtOnce() public {
        _fill();
        vm.prank(recovery);
        vault.setLimits(PER_TX, DAILY + PER_TX);
        _pay(PER_TX);
        assertEq(vault.spentToday(), DAILY + PER_TX);
    }

    function test_SweepAndFreezeIgnoreTheWindow() public {
        _fill();
        vm.prank(guardian);
        vault.freeze("x");
        vm.prank(recovery);
        vault.sweep(payable(recovery), FUNDED - DAILY);
        assertEq(address(vault).balance, 0);
        assertEq(vault.spentToday(), DAILY);
    }

    /// @dev A rotation does not reset the window: it belongs to the vault, not the key.
    function test_RevertWhen_RotatedExecutorInheritsWindow() public {
        _fill();
        address next = makeAddr("next");
        uint256 rotatedAt = block.timestamp;
        vm.prank(guardian);
        vault.rotateExecutor(next, "r");
        vm.warp(vault.activationTime());
        vault.activatePendingExecutor();
        assertEq(vault.executor(), next);
        vm.warp(rotatedAt + 23 hours);
        vm.prank(next);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee), 1, "m");
    }

    // ---------- gas ----------

    /// @dev Most bucket reads: one payment in each of the last 24 hours, then the clock moves 24
    /// hours so every bucket is read once. Also long idle gaps. Gas stays bounded. Each
    /// measured call reads its buckets cold (checked: a view of the same buckets earlier in
    /// the test does not make the next payment cheaper).
    function test_PayGasBounded() public {
        vm.prank(recovery);
        vault.setLimits(PER_TX, 1_000e8);
        uint256 t = MIDNIGHT + 1 hours;
        for (uint256 i = 0; i < 25; i++) {
            vm.warp(t + i * 1 hours);
            _pay(1);
        }
        uint256 maxGas;
        uint256 minGas = type(uint256).max;
        uint256[5] memory gaps = [uint256(24 hours), 1 hours, 25 hours, 365 days, 0];
        for (uint256 r = 0; r < 3; r++) {
            for (uint256 i = 0; i < gaps.length; i++) {
                // refill every bucket before each measured gap
                for (uint256 j = 0; j < 25; j++) {
                    vm.warp(block.timestamp + 1 hours);
                    _pay(1);
                }
                vm.warp(block.timestamp + gaps[i]);
                vm.prank(executor);
                uint256 g = gasleft();
                vault.pay(payable(payee), 1, "m");
                g -= gasleft();
                if (r == 2) emit log_named_uint(string.concat("pay gas after gap ", vm.toString(gaps[i])), g);
                if (g > maxGas) maxGas = g;
                if (g < minGas) minGas = g;
            }
        }
        emit log_named_uint("max pay gas", maxGas);
        // 24 bucket reads cost at most about 70k gas over a same-hour payment (fresh slot case below)
        assertLt(maxGas - minGas, 70_000);
        assertLt(maxGas, 140_000);
    }

    /// @dev Highest case: the payment writes a bucket slot that was never used before (a fresh
    /// storage slot) while the 23 other buckets of the window still hold spend that expires on
    /// the way, so it pays for 24 bucket reads and a zero to non-zero write.
    function test_PayGasBoundedFreshSlot() public {
        uint256 h0 = MIDNIGHT;
        for (uint256 i = 0; i <= 22; i++) {
            vm.warp(h0 + i * 1 hours);
            _pay(1);
        }
        // skip hour h0 + 23, so its slot stays unused
        vm.warp(h0 + 24 hours);
        _pay(1);
        // 24 hours later: 23 buckets expire, and the slot of this hour is the unused one
        vm.warp(h0 + 48 hours);
        vm.prank(executor);
        uint256 g = gasleft();
        vault.pay(payable(payee), 1, "m");
        g -= gasleft();
        emit log_named_uint("pay gas, fresh slot after a 24 hour gap", g);
        assertEq(vault.spentToday(), 2);
        assertLt(g, 160_000);
    }

    // ---------- fuzz: every 24 hour interval, against a reference model ----------

    uint256[] internal _times;
    uint256[] internal _amounts;

    /// @dev Random payments at random times. Checks (1) every accepted payment matches a
    /// simple reference model (sum of accepted spend whose clock hour is within the last 25
    /// clock hours), so the window is never more generous nor stricter than documented,
    /// and (2) the spend inside ANY 24 hour interval is <= dailyLimit.
    function testFuzz_AnyTwentyFourHoursWithinLimit(uint256 seed) public {
        uint256 t = block.timestamp;
        for (uint256 i = 0; i < 60; i++) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            // gaps mostly short, sometimes around a bucket edge, sometimes long
            uint256 mode = r % 4;
            uint256 gap = mode == 0
                ? r % 120
                : mode == 1 ? (r >> 8) % 3 hours : mode == 2 ? 1 hours - ((r >> 8) % 3) : (r >> 8) % 30 hours;
            t += gap;
            vm.warp(t);
            uint256 amount = (r >> 64) % (PER_TX + 1);
            uint256 model = _modelSpent(t);
            assertEq(vault.spentToday(), model, "view matches model");
            vm.prank(executor);
            try vault.pay(payable(payee), amount, "f") {
                assertLe(model + amount, DAILY, "accepted beyond limit");
                _times.push(t);
                _amounts.push(amount);
            } catch (bytes memory err) {
                assertEq(
                    keccak256(err),
                    keccak256(
                        abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, model + amount, DAILY)
                    ),
                    "refused for another reason"
                );
                assertGt(model + amount, DAILY, "refused within limit");
            }
        }
        // any 24 hour interval: it suffices to check intervals starting at each payment
        for (uint256 i = 0; i < _times.length; i++) {
            uint256 sum;
            for (uint256 j = i; j < _times.length && _times[j] <= _times[i] + 24 hours; j++) {
                sum += _amounts[j];
            }
            assertLe(sum, DAILY, "24h interval over limit");
        }
    }

    function _modelSpent(uint256 t) internal view returns (uint256 sum) {
        uint256 h = t / 1 hours;
        for (uint256 i = 0; i < _times.length; i++) {
            if (_times[i] / 1 hours + 24 >= h) sum += _amounts[i];
        }
    }
}

/// @notice Rolling window for HBAR->token swaps (shared HBAR window) and per-token limits.
contract RollingWindowDefiTest is Test {
    address constant HTS = address(0x167);
    uint256 constant PER_TX = 10e8;
    uint256 constant DAILY = 25e8;
    uint256 constant TOKEN_DAILY = 60e8;
    uint256 constant MIDNIGHT = 1_796_601_600;

    address recovery = makeAddr("recovery");
    address guardian = makeAddr("guardian");
    address executor = makeAddr("executor");
    address payee = makeAddr("payee");

    MockERC20 whbar;
    MockERC20 sauce;
    MockRouter router;
    ContinuumVaultDefi vault;

    function setUp() public {
        vm.warp(MIDNIGHT - 12 hours);
        whbar = new MockERC20();
        sauce = new MockERC20();
        router = new MockRouter();
        vm.deal(address(router), 1_000_000 ether);
        vm.etch(HTS, address(new MockHTS()).code);
        address[] memory allowed = new address[](1);
        allowed[0] = payee;
        address[] memory routers = new address[](1);
        routers[0] = address(router);
        address[] memory tokens = new address[](2);
        tokens[0] = address(whbar);
        tokens[1] = address(sauce);
        uint256[] memory limits = new uint256[](2);
        limits[1] = TOKEN_DAILY;
        vault = new ContinuumVaultDefi(recovery, guardian, executor, PER_TX, DAILY, allowed, routers, tokens, limits);
        vm.deal(address(vault), 1_000e8);
        // enough that no sale in the fuzz test fails for lack of balance
        sauce.mint(address(vault), 10_000e8);
    }

    function _toSauce() internal view returns (address[] memory path) {
        path = new address[](2);
        path[0] = address(whbar);
        path[1] = address(sauce);
    }

    function _toHbar() internal view returns (address[] memory path) {
        path = new address[](2);
        path[0] = address(sauce);
        path[1] = address(whbar);
    }

    function _sell(uint256 amount) internal {
        vm.prank(executor);
        vault.swapExactTokensForHbar(address(router), amount, 1, _toHbar(), block.timestamp + 300);
    }

    function test_RevertWhen_TokenLimitAgainJustAfterMidnight() public {
        vm.warp(MIDNIGHT - 1);
        _sell(TOKEN_DAILY);
        vm.warp(MIDNIGHT + 1);
        assertEq(vault.currentTokenSpent(address(sauce)), TOKEN_DAILY);
        vm.prank(executor);
        vm.expectRevert(
            abi.encodeWithSelector(ContinuumVaultDefi.TokenDailyLimitExceeded.selector, TOKEN_DAILY + 1, TOKEN_DAILY)
        );
        vault.swapExactTokensForHbar(address(router), 1, 1, _toHbar(), block.timestamp + 300);
    }

    function test_TokenSpendReleasedAtStartOfHourPlus25() public {
        uint256 t = MIDNIGHT + 7 hours + 59 minutes;
        vm.warp(t);
        _sell(TOKEN_DAILY);
        uint256 release = (t / 1 hours + 25) * 1 hours;
        vm.warp(release - 1);
        assertEq(vault.currentTokenSpent(address(sauce)), TOKEN_DAILY);
        vm.prank(executor);
        vm.expectRevert(
            abi.encodeWithSelector(ContinuumVaultDefi.TokenDailyLimitExceeded.selector, TOKEN_DAILY + 1, TOKEN_DAILY)
        );
        vault.swapExactTokensForHbar(address(router), 1, 1, _toHbar(), block.timestamp + 300);
        vm.warp(release);
        assertEq(vault.currentTokenSpent(address(sauce)), 0);
        _sell(TOKEN_DAILY);
    }

    function test_TokenWindowsAreSeparatePerToken() public {
        _sell(TOKEN_DAILY);
        assertEq(vault.currentTokenSpent(address(whbar)), 0);
        assertEq(vault.spentToday(), 0);
    }

    function test_RevertWhen_HbarSwapsAndPaymentsShareRollingWindow() public {
        vm.warp(MIDNIGHT - 1);
        vm.startPrank(executor);
        vault.swapExactHbarForTokens(address(router), PER_TX, 1, _toSauce(), block.timestamp + 300);
        vault.swapExactHbarForTokens(address(router), PER_TX, 1, _toSauce(), block.timestamp + 300);
        vault.pay(payable(payee), 5e8, "m");
        vm.warp(MIDNIGHT + 1);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.swapExactHbarForTokens(address(router), 1, 1, _toSauce(), block.timestamp + 300);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee), 1, "m");
        vm.stopPrank();
    }

    function test_RevertWhen_TokenLimitLoweredBelowWindowSpend() public {
        _sell(40e8);
        vm.prank(recovery);
        vault.setTokenLimit(address(sauce), 30e8);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenDailyLimitExceeded.selector, 40e8 + 1, 30e8));
        vault.swapExactTokensForHbar(address(router), 1, 1, _toHbar(), block.timestamp + 300);
    }

    /// @dev Removing a token from the allowlist and adding it back does not reset its window.
    function test_RevertWhen_TokenReallowedWithinWindow() public {
        _sell(TOKEN_DAILY);
        vm.startPrank(recovery);
        vault.setTokenAllowed(address(sauce), false);
        vault.setTokenAllowed(address(sauce), true);
        vm.stopPrank();
        assertEq(vault.currentTokenSpent(address(sauce)), TOKEN_DAILY);
        vm.prank(executor);
        vm.expectRevert(
            abi.encodeWithSelector(ContinuumVaultDefi.TokenDailyLimitExceeded.selector, TOKEN_DAILY + 1, TOKEN_DAILY)
        );
        vault.swapExactTokensForHbar(address(router), 1, 1, _toHbar(), block.timestamp + 300);
    }

    function test_SweepTokenIgnoresTheWindow() public {
        _sell(TOKEN_DAILY);
        uint256 rest = sauce.balanceOf(address(vault));
        vm.prank(recovery);
        vault.sweepToken(address(sauce), recovery, rest);
        assertEq(sauce.balanceOf(recovery), rest);
        assertEq(vault.currentTokenSpent(address(sauce)), TOKEN_DAILY);
    }

    function testFuzz_TokenWindowMatchesModel(uint256 seed) public {
        uint256 t = block.timestamp;
        uint256[] memory times = new uint256[](40);
        uint256[] memory amounts = new uint256[](40);
        uint256 n;
        for (uint256 i = 0; i < 40; i++) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            t += (r % 4 == 0) ? (r >> 8) % 30 hours : (r >> 8) % 3 hours;
            vm.warp(t);
            uint256 amount = (r >> 64) % (30e8 + 1);
            uint256 model;
            for (uint256 j = 0; j < n; j++) {
                if (times[j] / 1 hours + 24 >= t / 1 hours) model += amounts[j];
            }
            assertEq(vault.currentTokenSpent(address(sauce)), model);
            vm.prank(executor);
            try vault.swapExactTokensForHbar(address(router), amount, 1, _toHbar(), t + 300) {
                assertLe(model + amount, TOKEN_DAILY);
                times[n] = t;
                amounts[n] = amount;
                n++;
            } catch (bytes memory err) {
                assertEq(
                    keccak256(err),
                    keccak256(
                        abi.encodeWithSelector(
                            ContinuumVaultDefi.TokenDailyLimitExceeded.selector, model + amount, TOKEN_DAILY
                        )
                    ),
                    "refused for another reason"
                );
                assertGt(model + amount, TOKEN_DAILY);
            }
        }
        for (uint256 i = 0; i < n; i++) {
            uint256 sum;
            for (uint256 j = i; j < n && times[j] <= times[i] + 24 hours; j++) sum += amounts[j];
            assertLe(sum, TOKEN_DAILY);
        }
    }
}
