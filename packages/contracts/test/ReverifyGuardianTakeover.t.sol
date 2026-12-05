// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import "forge-std/Test.sol";
import {ContinuumVault} from "../src/ContinuumVault.sol";
import {IContinuumVault} from "../src/IContinuumVault.sol";
contract ReverifyGuardianTakeover is Test {
    address ra = address(0xA11); address guardian = address(0x6A); address exec = address(0xE1);
    address business = 0x4795CDD6c3933Ad406fb246700f0563d865F46a3; address payee = address(0xBEEF);
    ContinuumVault v;
    function setUp() public {
        vm.warp(1796470000); // ~live time
        address[] memory a = new address[](1); a[0] = payee;
        v = new ContinuumVault(ra, guardian, exec, 2e8, 1e9, a);
        vm.deal(address(v), 6040000000);
        vm.prank(exec); v.pay(payable(payee), 2e8, ""); // mimic live spent 9.6e8 roughly
        vm.prank(exec); v.pay(payable(payee), 2e8, "");
        vm.prank(exec); v.pay(payable(payee), 2e8, "");
        vm.prank(exec); v.pay(payable(payee), 2e8, "");
        vm.prank(exec); v.pay(payable(payee), 16e7, "");
    }
    function test_guardianInstallsBusinessKey_boundedDrain() public {
        vm.prank(guardian); v.rotateExecutor(business, "takeover");
        vm.prank(exec); vm.expectRevert(IContinuumVault.NotExecutor.selector); v.pay(payable(payee), 1, "");
        vm.prank(business); vm.expectRevert(abi.encodeWithSelector(IContinuumVault.RecipientNotAllowed.selector, business)); v.pay(payable(business), 1, "");
        uint256 before = payee.balance;
        vm.prank(business); v.pay(payable(payee), 4e7, ""); // rest of today
        vm.prank(business); vm.expectRevert(); v.pay(payable(payee), 1, "");
        vm.warp((block.timestamp / 1 days + 1) * 1 days); // midnight
        for (uint i; i < 5; i++) { vm.prank(business); v.pay(payable(payee), 2e8, ""); }
        vm.prank(business); vm.expectRevert(); v.pay(payable(payee), 1, "");
        assertEq(payee.balance - before, 104e7);
        // guardian cannot sweep / change limits / allowlist
        vm.startPrank(guardian);
        vm.expectRevert(); v.sweep(payable(guardian), 1);
        vm.expectRevert(); v.setLimits(1e10, 1e10);
        vm.expectRevert(); v.setRecipientAllowed(guardian, true);
        vm.stopPrank();
        // RA reacts
        vm.prank(ra); v.freeze("ra"); vm.prank(guardian); v.rotateExecutor(address(0x777), "x"); assertTrue(v.frozen()); vm.warp(block.timestamp + 1 days); vm.prank(address(0x777)); vm.expectRevert(IContinuumVault.VaultFrozen.selector); v.pay(payable(payee), 1, "");
    }
}
