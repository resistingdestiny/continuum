// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ContinuumVaultDefi} from "../src/ContinuumVaultDefi.sol";
import {IContinuumVault} from "../src/IContinuumVault.sol";

/// @dev Minimal ERC20 test double. transferFrom skips allowance checks: the vault's
/// guardrails (allowlists, limits, permissions) are what is under test, not the token.
contract MockERC20 {
    string public name = "MockToken";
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

/// @dev Uniswap-V2 shaped router double with fixed exchange rates.
contract MockRouter {
    uint256 public constant TOKENS_PER_TINYBAR = 100;
    uint256 public constant TINYBARS_PER_TOKEN = 2;

    receive() external payable {}

    function swapExactETHForTokens(uint256 minOut, address[] calldata path, address to, uint256)
        external
        payable
        returns (uint256[] memory amounts)
    {
        uint256 out = msg.value * TOKENS_PER_TINYBAR;
        require(out >= minOut, "MIN_OUT");
        MockERC20(path[path.length - 1]).mint(to, out);
        amounts = new uint256[](path.length);
        amounts[0] = msg.value;
        amounts[path.length - 1] = out;
    }

    function swapExactTokensForETH(uint256 amountIn, uint256 minOut, address[] calldata path, address to, uint256)
        external
        returns (uint256[] memory amounts)
    {
        uint256 out = amountIn * TINYBARS_PER_TOKEN;
        require(out >= minOut, "MIN_OUT");
        MockERC20(path[0]).transferFrom(msg.sender, address(this), amountIn);
        (bool ok,) = payable(to).call{value: out}("");
        require(ok, "SEND");
        amounts = new uint256[](path.length);
        amounts[0] = amountIn;
        amounts[path.length - 1] = out;
    }
}

/// @dev HTS precompile double; etched over 0x167 in setUp.
contract MockHTS {
    function associateToken(address, address) external pure returns (int64) {
        return 22;
    }

    function approve(address, address, uint256) external pure returns (int64) {
        return 22;
    }
}

contract ContinuumVaultDefiTest is Test {
    address constant HTS = address(0x167);
    uint256 constant PER_TX = 10e8; // 10 HBAR in tinybars
    uint256 constant DAILY = 25e8;

    address recovery = makeAddr("recovery");
    address guardian = makeAddr("guardian");
    address executor = makeAddr("executor");
    address replacement = makeAddr("replacement");
    address attacker = makeAddr("attacker");
    address payee = makeAddr("payee");

    MockERC20 whbar;
    MockERC20 sauce;
    MockRouter router;
    MockRouter evilRouter;
    ContinuumVaultDefi vault;

    function setUp() public {
        vm.warp(1_700_000_000);
        whbar = new MockERC20();
        sauce = new MockERC20();
        router = new MockRouter();
        evilRouter = new MockRouter();
        vm.deal(address(router), 1_000_000 ether);
        vm.deal(address(evilRouter), 1_000_000 ether);
        vm.etch(HTS, address(new MockHTS()).code);

        address[] memory allowed = new address[](1);
        allowed[0] = payee;
        address[] memory routers = new address[](1);
        routers[0] = address(router);
        address[] memory tokens = new address[](2);
        tokens[0] = address(whbar);
        tokens[1] = address(sauce);
        vault = new ContinuumVaultDefi(recovery, guardian, executor, PER_TX, DAILY, allowed, routers, tokens, new uint256[](2));
        vm.deal(address(vault), 1_000e8);
    }

    function hbarToSauce() internal view returns (address[] memory path) {
        path = new address[](2);
        path[0] = address(whbar);
        path[1] = address(sauce);
    }

    function sauceToHbar() internal view returns (address[] memory path) {
        path = new address[](2);
        path[0] = address(sauce);
        path[1] = address(whbar);
    }

    // ---------- happy paths ----------

    function testExecutorCanSwapHbarForTokens() public {
        uint256 before = address(vault).balance;
        vm.prank(executor);
        vm.expectEmit(true, true, true, true);
        emit IContinuumVault.DefiAction(executor, bytes32("SWAP_HBAR_FOR_TOKENS"), address(sauce), 1e8, 100e8);
        uint256 out = vault.swapExactHbarForTokens(address(router), 1e8, 1, hbarToSauce(), block.timestamp + 300);
        assertEq(out, 100e8);
        assertEq(sauce.balanceOf(address(vault)), 100e8);
        assertEq(address(vault).balance, before - 1e8);
        assertEq(vault.spentToday(), 1e8);
    }

    function testExecutorCanSwapTokensForHbar() public {
        vm.prank(executor);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, hbarToSauce(), block.timestamp + 300);
        vm.prank(recovery);
        vault.setTokenLimit(address(sauce), 60e8);
        uint256 before = address(vault).balance;
        vm.prank(executor);
        vm.expectEmit(true, true, true, true);
        emit IContinuumVault.DefiAction(executor, bytes32("SWAP_TOKENS_FOR_HBAR"), address(sauce), 5e8, 10e8);
        uint256 out = vault.swapExactTokensForHbar(address(router), 5e8, 1, sauceToHbar(), block.timestamp + 300);
        assertEq(out, 10e8);
        assertEq(sauce.balanceOf(address(vault)), 95e8);
        assertEq(address(vault).balance, before + 10e8);
    }

    function testMinOutRevertsPropagation() public {
        vm.prank(executor);
        vm.expectRevert("MIN_OUT");
        vault.swapExactHbarForTokens(address(router), 1e8, 200e8, hbarToSauce(), block.timestamp + 300);
    }

    function testRevertMinOutZero() public {
        vm.prank(executor);
        vm.expectRevert(ContinuumVaultDefi.MinOutRequired.selector);
        vault.swapExactHbarForTokens(address(router), 1e8, 0, hbarToSauce(), block.timestamp + 300);
        vm.prank(recovery);
        vault.setTokenLimit(address(sauce), 100e8);
        vm.prank(executor);
        vm.expectRevert(ContinuumVaultDefi.MinOutRequired.selector);
        vault.swapExactTokensForHbar(address(router), 1e8, 0, sauceToHbar(), block.timestamp + 300);
    }

    // ---------- token daily limit (token->hbar direction) ----------

    function testTokenLimitDefaultDeny() public {
        vm.prank(executor);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, hbarToSauce(), block.timestamp + 300);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenDailyLimitExceeded.selector, 5e8, 0));
        vault.swapExactTokensForHbar(address(router), 5e8, 1, sauceToHbar(), block.timestamp + 300);
    }

    function testTokenDailyLimitEnforced() public {
        vm.prank(executor);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, hbarToSauce(), block.timestamp + 300);
        vm.prank(recovery);
        vault.setTokenLimit(address(sauce), 60e8);
        vm.prank(executor);
        vault.swapExactTokensForHbar(address(router), 5e8, 1, sauceToHbar(), block.timestamp + 300);
        assertEq(vault.currentTokenSpent(address(sauce)), 5e8);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenDailyLimitExceeded.selector, 65e8, 60e8));
        vault.swapExactTokensForHbar(address(router), 60e8, 1, sauceToHbar(), block.timestamp + 300);
    }

    function testTokenLimitWindowRollover() public {
        vm.prank(executor);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, hbarToSauce(), block.timestamp + 300);
        vm.prank(recovery);
        vault.setTokenLimit(address(sauce), 60e8);
        vm.prank(executor);
        vault.swapExactTokensForHbar(address(router), 60e8, 1, sauceToHbar(), block.timestamp + 300);
        assertEq(vault.currentTokenSpent(address(sauce)), 60e8);
        vm.warp(block.timestamp + 1 days);
        assertEq(vault.currentTokenSpent(address(sauce)), 60e8);
        vm.warp(block.timestamp + 1 hours);
        assertEq(vault.currentTokenSpent(address(sauce)), 0);
        vm.prank(executor);
        vault.swapExactTokensForHbar(address(router), 35e8, 1, sauceToHbar(), block.timestamp + 300);
        assertEq(vault.currentTokenSpent(address(sauce)), 35e8);
    }

    function testOnlyRecoverySetsTokenLimit() public {
        vm.prank(attacker);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.setTokenLimit(address(sauce), 1);
        MockERC20 random = new MockERC20();
        vm.prank(recovery);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenNotAllowed.selector, address(random)));
        vault.setTokenLimit(address(random), 1);
        vm.prank(recovery);
        vm.expectEmit(true, false, false, true);
        emit ContinuumVaultDefi.TokenLimitChanged(address(sauce), 42);
        vault.setTokenLimit(address(sauce), 42);
        assertEq(vault.tokenDailyLimit(address(sauce)), 42);
    }

    function testHbarSwapUnaffectedByTokenLimit() public {
        // no token limit set: hbar->token still works (tinybar limits only)
        vm.prank(executor);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, hbarToSauce(), block.timestamp + 300);
        assertEq(sauce.balanceOf(address(vault)), 100e8);
    }

    // ---------- guardrails ----------

    function testRevertNonExecutorSwap() public {
        vm.prank(attacker);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, hbarToSauce(), block.timestamp + 300);
    }

    function testRevertRouterNotAllowlisted() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.RouterNotAllowed.selector, address(evilRouter)));
        vault.swapExactHbarForTokens(address(evilRouter), 1e8, 1, hbarToSauce(), block.timestamp + 300);
    }

    function testRevertTokenNotAllowlisted() public {
        MockERC20 random = new MockERC20();
        address[] memory path = new address[](2);
        path[0] = address(whbar);
        path[1] = address(random);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenNotAllowed.selector, address(random)));
        vault.swapExactHbarForTokens(address(router), 1e8, 1, path, block.timestamp + 300);
    }

    function testRevertPerTxLimit() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.PerTxLimitExceeded.selector, PER_TX + 1, PER_TX));
        vault.swapExactHbarForTokens(address(router), PER_TX + 1, 1, hbarToSauce(), block.timestamp + 300);
    }

    function testRevertDailyLimit() public {
        vm.startPrank(executor);
        vault.swapExactHbarForTokens(address(router), 10e8, 1, hbarToSauce(), block.timestamp + 300);
        vault.swapExactHbarForTokens(address(router), 10e8, 1, hbarToSauce(), block.timestamp + 300);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, 20e8 + 6e8, DAILY));
        vault.swapExactHbarForTokens(address(router), 6e8, 1, hbarToSauce(), block.timestamp + 300);
        vm.stopPrank();
    }

    function testGuardianFreezeHaltsSwaps() public {
        vm.prank(guardian);
        vault.freeze("incident");
        vm.prank(executor);
        vm.expectRevert(IContinuumVault.VaultFrozen.selector);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, hbarToSauce(), block.timestamp + 300);
        vm.prank(recovery);
        vault.unfreeze();
        vm.prank(executor);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, hbarToSauce(), block.timestamp + 300);
    }

    function testRotationKeepsDefiWorking() public {
        vm.prank(guardian);
        vault.rotateExecutor(replacement, "leaked key");
        vm.prank(executor);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, hbarToSauce(), block.timestamp + 300);
        // a guardian rotation waits out the activation delay before the new key can swap
        vm.prank(replacement);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, hbarToSauce(), block.timestamp + 300);
        vm.warp(vault.activationTime());
        vault.activatePendingExecutor();
        vm.prank(replacement);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, hbarToSauce(), block.timestamp + 300);
        assertEq(sauce.balanceOf(address(vault)), 100e8);
    }

    function testRevertDeadlineExpired() public {
        vm.prank(executor);
        vm.expectRevert(ContinuumVaultDefi.DeadlineExpired.selector);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, hbarToSauce(), block.timestamp - 1);
    }

    function testRevertShortPath() public {
        address[] memory path = new address[](1);
        path[0] = address(whbar);
        vm.prank(executor);
        vm.expectRevert(ContinuumVaultDefi.InvalidPath.selector);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, path, block.timestamp + 300);
    }

    // ---------- association ----------

    function testExecutorAndRecoveryCanAssociate() public {
        vm.prank(executor);
        vault.associateToken(address(sauce));
        vm.prank(recovery);
        vault.associateToken(address(sauce));
    }

    function testRevertAssociateNotAllowlisted() public {
        MockERC20 random = new MockERC20();
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenNotAllowed.selector, address(random)));
        vault.associateToken(address(random));
    }

    function testRevertAssociateByStranger() public {
        vm.prank(attacker);
        vm.expectRevert(ContinuumVaultDefi.NotExecutorOrRecovery.selector);
        vault.associateToken(address(sauce));
    }

    // ---------- allowlist administration ----------

    function testOnlyRecoveryManagesAllowlists() public {
        vm.prank(attacker);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.setRouterAllowed(address(evilRouter), true);
        vm.prank(attacker);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.setTokenAllowed(makeAddr("token"), true);

        vm.startPrank(recovery);
        vault.setRouterAllowed(address(evilRouter), true);
        assertTrue(vault.isAllowedRouter(address(evilRouter)));
        vault.setRouterAllowed(address(evilRouter), false);
        assertFalse(vault.isAllowedRouter(address(evilRouter)));
        address tok = makeAddr("token");
        vault.setTokenAllowed(tok, true);
        assertTrue(vault.isAllowedToken(tok));
        vault.setTokenAllowed(tok, false);
        assertFalse(vault.isAllowedToken(tok));
        vm.stopPrank();

        address[] memory routers = vault.allowedRouters();
        assertEq(routers.length, 1);
        assertEq(routers[0], address(router));
        address[] memory tokens = vault.allowedTokens();
        assertEq(tokens.length, 2);
    }

    function testRemovedRouterCannotBeUsed() public {
        vm.prank(recovery);
        vault.setRouterAllowed(address(router), false);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.RouterNotAllowed.selector, address(router)));
        vault.swapExactHbarForTokens(address(router), 1e8, 1, hbarToSauce(), block.timestamp + 300);
    }

    // ---------- constructor token limits ----------

    function testConstructorSetsTokenLimits() public {
        address[] memory allowed = new address[](1);
        allowed[0] = payee;
        address[] memory routers = new address[](1);
        routers[0] = address(router);
        address[] memory tokens = new address[](2);
        tokens[0] = address(whbar);
        tokens[1] = address(sauce);
        uint256[] memory limits = new uint256[](2);
        limits[1] = 60e8;
        ContinuumVaultDefi v = new ContinuumVaultDefi(recovery, guardian, executor, PER_TX, DAILY, allowed, routers, tokens, limits);
        assertEq(v.tokenDailyLimit(address(sauce)), 60e8);
        assertEq(v.tokenDailyLimit(address(whbar)), 0);
    }

    function testRevertConstructorDuplicateToken() public {
        address[] memory allowed = new address[](1);
        allowed[0] = payee;
        address[] memory routers = new address[](0);
        address[] memory tokens = new address[](2);
        tokens[0] = address(sauce);
        tokens[1] = address(sauce);
        uint256[] memory limits = new uint256[](2);
        limits[0] = 5;
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.DuplicateToken.selector, address(sauce)));
        new ContinuumVaultDefi(recovery, guardian, executor, PER_TX, DAILY, allowed, routers, tokens, limits);
    }

    function testRevertConstructorTokenLimitsLength() public {
        address[] memory allowed = new address[](1);
        allowed[0] = payee;
        address[] memory routers = new address[](0);
        address[] memory tokens = new address[](2);
        tokens[0] = address(whbar);
        tokens[1] = address(sauce);
        vm.expectRevert(ContinuumVaultDefi.TokenLimitsLength.selector);
        new ContinuumVaultDefi(recovery, guardian, executor, PER_TX, DAILY, allowed, routers, tokens, new uint256[](1));
    }

    // ---------- token recovery ----------

    function _vaultHoldsSauce() internal returns (uint256 held) {
        vm.prank(executor);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, hbarToSauce(), block.timestamp + 60);
        held = sauce.balanceOf(address(vault));
        assertGt(held, 0);
    }

    function testRecoveryCanSweepTokens() public {
        uint256 held = _vaultHoldsSauce();
        vm.expectEmit(true, true, false, true, address(vault));
        emit ContinuumVaultDefi.TokenSwept(address(sauce), recovery, held);
        vm.prank(recovery);
        vault.sweepToken(address(sauce), recovery, held);
        assertEq(sauce.balanceOf(address(vault)), 0);
        assertEq(sauce.balanceOf(recovery), held);
    }

    function testRecoveryCanSweepTokensWhileFrozen() public {
        uint256 held = _vaultHoldsSauce();
        vm.prank(guardian);
        vault.freeze("incident");
        vm.prank(recovery);
        vault.sweepToken(address(sauce), recovery, held);
        assertEq(sauce.balanceOf(recovery), held);
    }

    function testOnlyRecoveryCanSweepTokens() public {
        uint256 held = _vaultHoldsSauce();
        address[3] memory others = [guardian, executor, address(0xBAD)];
        for (uint256 i = 0; i < others.length; i++) {
            vm.prank(others[i]);
            vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
            vault.sweepToken(address(sauce), others[i], held);
        }
        assertEq(sauce.balanceOf(address(vault)), held);
    }

    function testRevertSweepTokensToZeroAddress() public {
        uint256 held = _vaultHoldsSauce();
        vm.prank(recovery);
        vm.expectRevert(IContinuumVault.TransferFailed.selector);
        vault.sweepToken(address(sauce), address(0), held);
    }

    function testRevertSweepTokensMoreThanHeld() public {
        uint256 held = _vaultHoldsSauce();
        vm.prank(recovery);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenTransferFailed.selector, address(sauce)));
        vault.sweepToken(address(sauce), recovery, held + 1);
    }

    function testRevertSweepTokenWithoutCode() public {
        address notAToken = address(0xBEEF);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenTransferFailed.selector, notAToken));
        vm.prank(recovery);
        vault.sweepToken(notAToken, recovery, 1);
    }
}
