// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// PoC for review findings F-003 and F-013 (review workstream, docs/review/FINDINGS.md).
// Demonstrates against the real ContinuumVault from ws/contracts:
//  1. F-003: the fixed UTC-day window (block.timestamp / 1 days) lets the executor move
//     2x dailyLimit within seconds across the midnight boundary.
//  2. F-013: the spentToday() view returns the PREVIOUS day's spend after midnight until
//     the first pay() of the new day, so off-chain consumers (readVaultState, posture
//     checks) read a stale value.
//
// Run from a checkout of ws/contracts:
//   cp docs/review/poc/DailyWindowBoundary.t.sol packages/contracts/test/
//   cd packages/contracts && forge test --match-contract DailyWindowBoundaryPoc -vv

import {Test} from "forge-std/Test.sol";
import {ContinuumVault} from "../src/ContinuumVault.sol";

contract DailyWindowBoundaryPoc is Test {
    ContinuumVault vault;
    address recovery = makeAddr("recovery");
    address guardian = makeAddr("guardian");
    address executor = makeAddr("executor");
    address payee = makeAddr("payee");

    uint256 constant LIMIT = 10 ether; // perTx == daily for the PoC (RA can always setLimits)

    function setUp() public {
        address[] memory allowed = new address[](1);
        allowed[0] = payee;
        vault = new ContinuumVault(recovery, guardian, executor, LIMIT, LIMIT, allowed);
        vm.deal(address(vault), 100 ether);
    }

    function test_MidnightDoubleSpend() public {
        // Jump to the last second of the current UTC day.
        uint256 lastSecondOfDay = ((block.timestamp / 1 days) + 1) * 1 days - 1;
        vm.warp(lastSecondOfDay);

        vm.prank(executor);
        vault.pay(payable(payee), LIMIT, "end of day"); // spends the full daily limit
        assertEq(vault.spentToday(), LIMIT);

        // Two seconds later it is the next UTC day: the window resets instantly.
        vm.warp(lastSecondOfDay + 2);

        // F-013: before any pay in the new day, the view still reports yesterday's spend.
        assertEq(vault.spentToday(), LIMIT, "spentToday is stale across the day boundary");

        vm.prank(executor);
        vault.pay(payable(payee), LIMIT, "start of next day"); // a second full daily limit

        // 2x the daily limit left the vault within 3 seconds.
        assertEq(payee.balance, 2 * LIMIT);
    }
}
