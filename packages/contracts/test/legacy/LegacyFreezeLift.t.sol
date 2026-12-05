// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {Test} from "forge-std/Test.sol";
import {ContinuumVaultLegacy} from "./ContinuumVaultLegacy.sol";
import {ContinuumVault} from "../../src/ContinuumVault.sol";

contract LegacyFreezeLiftTest is Test {
    address ra = address(0x317b);
    address g = address(0x17db);
    address ex = address(0xC6fc);
    address payee = address(0xa1e4);
    address rogue = address(0xBAD);
    address stranger = address(0x5555);

    function _allowed() internal view returns (address[] memory a) { a = new address[](1); a[0] = payee; }

    function test_legacy_guardianLiftsRaFreeze() public {
        ContinuumVaultLegacy v = new ContinuumVaultLegacy(ra, g, ex, 2e8, 1e9, _allowed());
        vm.deal(address(v), 40e8);
        vm.prank(ra); v.freeze("owner emergency");
        assertTrue(v.frozen());
        vm.prank(g); v.rotateExecutor(rogue, "rogue guardian");
        assertFalse(v.frozen(), "legacy: RA freeze lifted by guardian");
        vm.prank(rogue); v.pay(payable(payee), 2e8, "x");
        assertEq(payee.balance, 2e8);
        // still bounded: stranger and over-limit revert
        vm.prank(rogue); vm.expectRevert(); v.pay(payable(stranger), 1, "x");
        vm.prank(rogue); vm.expectRevert(); v.pay(payable(payee), 2e8 + 1, "x");
    }

    function test_legacy_mitigation_replaceGuardianFirst() public {
        ContinuumVaultLegacy v = new ContinuumVaultLegacy(ra, g, ex, 2e8, 1e9, _allowed());
        vm.deal(address(v), 40e8);
        vm.startPrank(ra); v.setGuardian(address(0x9999)); v.freeze("x"); vm.stopPrank();
        vm.prank(g); vm.expectRevert(); v.rotateExecutor(rogue, "x");
        assertTrue(v.frozen());
    }

    function test_legacy_setLimitsInvalid() public {
        ContinuumVaultLegacy v = new ContinuumVaultLegacy(ra, g, ex, 2e8, 1e9, _allowed());
        vm.prank(ra); v.setLimits(2, 1); // succeeds on legacy
        assertEq(v.perTxLimit(), 2);
    }

    function test_current_guardianCannotLiftRaFreeze() public {
        ContinuumVault v = new ContinuumVault(ra, g, ex, 2e8, 1e9, _allowed());
        vm.deal(address(v), 40e8);
        vm.prank(ra); v.freeze("owner emergency");
        vm.prank(g); v.rotateExecutor(rogue, "rogue");
        assertTrue(v.frozen(), "current: freeze holds");
        vm.prank(rogue); vm.expectRevert(); v.pay(payable(payee), 1, "x");
    }
}
