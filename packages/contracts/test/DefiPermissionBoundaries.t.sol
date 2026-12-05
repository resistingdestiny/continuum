// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ContinuumVaultDefi} from "../src/ContinuumVaultDefi.sol";
import {IContinuumVault} from "../src/IContinuumVault.sol";

/// @dev HTS precompile double that records allowances so leftover approvals are visible.
contract RecordingHTS {
    mapping(address => mapping(address => mapping(address => uint256))) public allowance; // token, owner, spender
    uint256 public maxApproveSeen;
    uint256 public approveCalls;

    function associateToken(address, address) external pure returns (int64) {
        return 22;
    }

    function approve(address token, address spender, uint256 amount) external returns (int64) {
        allowance[token][msg.sender][spender] = amount;
        if (amount > maxApproveSeen) maxApproveSeen = amount;
        approveCalls++;
        return 22;
    }

    /// @dev called by the token on transferFrom: consumes the owner's allowance to the spender
    function spend(address token, address owner, address spender, uint256 amount) external {
        require(msg.sender == token, "ONLY_TOKEN");
        uint256 a = allowance[token][owner][spender];
        require(a >= amount, "ALLOWANCE");
        allowance[token][owner][spender] = a - amount;
    }
}

/// @dev Token whose transferFrom enforces the HTS allowance and can call back into the vault.
contract CallbackToken {
    mapping(address => uint256) public balanceOf;
    address public reenterTarget;
    bytes public reenterData;
    bytes public lastReenterRevert;
    bool public reenterSucceeded;
    address constant HTS = address(0x167);

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function setReenter(address target, bytes calldata data) external {
        reenterTarget = target;
        reenterData = data;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        // contract owners (the vault) must have approved the spender through HTS
        if (from.code.length > 0) {
            (bool ok,) = HTS.call(abi.encodeWithSelector(RecordingHTS.spend.selector, address(this), from, msg.sender, amount));
            require(ok, "HTS_ALLOWANCE");
        }
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        if (reenterTarget != address(0)) {
            (bool s, bytes memory err) = reenterTarget.call(reenterData);
            reenterSucceeded = s;
            lastReenterRevert = err;
        }
        return true;
    }
}

/// @dev Constant-product (x*y=k, no fee) single-pool router for HBAR <-> token, SaucerSwap V1 shaped.
contract AmmRouter {
    CallbackToken public token;
    uint256 public reserveH;
    uint256 public reserveT;
    address public lastTo;

    constructor(CallbackToken t) {
        token = t;
    }

    function seed(uint256 t) external payable {
        reserveH += msg.value;
        reserveT += t;
        token.mint(address(this), t);
    }

    receive() external payable {}

    function swapExactETHForTokens(uint256 minOut, address[] calldata path, address to, uint256 deadline)
        external
        payable
        returns (uint256[] memory amounts)
    {
        require(deadline >= block.timestamp, "EXPIRED");
        require(path[path.length - 1] == address(token), "PATH");
        uint256 out = reserveT * msg.value / (reserveH + msg.value);
        require(out >= minOut, "MIN_OUT");
        reserveH += msg.value;
        reserveT -= out;
        token.transfer(to, out);
        lastTo = to;
        amounts = new uint256[](path.length);
        amounts[0] = msg.value;
        amounts[path.length - 1] = out;
    }

    function swapExactTokensForETH(uint256 amountIn, uint256 minOut, address[] calldata path, address to, uint256 deadline)
        external
        returns (uint256[] memory amounts)
    {
        require(deadline >= block.timestamp, "EXPIRED");
        require(path[0] == address(token), "PATH");
        uint256 out = reserveH * amountIn / (reserveT + amountIn);
        require(out >= minOut, "MIN_OUT");
        token.transferFrom(msg.sender, address(this), amountIn);
        reserveT += amountIn;
        reserveH -= out;
        lastTo = to;
        (bool ok,) = payable(to).call{value: out}("");
        require(ok, "SEND");
        amounts = new uint256[](path.length);
        amounts[0] = amountIn;
        amounts[path.length - 1] = out;
    }
}

/// @notice Permission boundaries of ContinuumVaultDefi. Each test tries a swap, DeFi admin
/// or token recovery action the vault must refuse, or checks where swap output and
/// approvals end up.
contract DefiPermissionBoundariesTest is Test {
    address constant HTS = address(0x167);
    uint256 constant PER_TX = 2e8;
    uint256 constant DAILY = 10e8;
    uint256 constant FUNDED = 100e8;

    address recovery = makeAddr("recovery");
    address guardian = makeAddr("guardian");
    address executor = makeAddr("executor");
    address otherKey = makeAddr("otherKey");
    address payee = makeAddr("payee");
    address stranger = makeAddr("stranger");

    CallbackToken whbar;
    CallbackToken sauce;
    CallbackToken notAllowed;
    AmmRouter router;
    AmmRouter otherRouter;
    ContinuumVaultDefi vault;
    RecordingHTS hts;

    function setUp() public {
        vm.warp(1_796_400_000);
        vm.etch(HTS, address(new RecordingHTS()).code);
        hts = RecordingHTS(HTS);
        whbar = new CallbackToken();
        sauce = new CallbackToken();
        notAllowed = new CallbackToken();
        router = new AmmRouter(sauce);
        otherRouter = new AmmRouter(sauce);
        vm.deal(address(this), 2_000e8);
        router.seed{value: 500e8}(500e8);
        otherRouter.seed{value: 500e8}(500e8);

        address[] memory allowed = new address[](1);
        allowed[0] = payee;
        address[] memory routers = new address[](1);
        routers[0] = address(router);
        address[] memory tokens = new address[](2);
        tokens[0] = address(whbar);
        tokens[1] = address(sauce);
        // no per-token daily limits at deploy: selling a token stays refused until the
        // recovery authority sets a limit for it
        uint256[] memory tokenLimits = new uint256[](tokens.length);
        vault = new ContinuumVaultDefi(recovery, guardian, executor, PER_TX, DAILY, allowed, routers, tokens, tokenLimits);
        vm.deal(address(vault), FUNDED);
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

    /// @dev Guardian rotation is delayed; warp to activationTime and activate.
    function _activatePending() internal {
        vm.warp(vault.activationTime());
        vault.activatePendingExecutor();
    }

    // ====================================================================
    // callers
    // ====================================================================

    /// @dev The guardian cannot swap, associate tokens, change routers, tokens or token limits,
    /// or sweep.
    function test_RevertWhen_GuardianCallsSwapOrDefiAdmin() public {
        vm.startPrank(guardian);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, _buyPath(), _dl());
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.swapExactTokensForHbar(address(router), 1, 1, _sellPath(), _dl());
        vm.expectRevert(ContinuumVaultDefi.NotExecutorOrRecovery.selector);
        vault.associateToken(address(sauce));
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.setRouterAllowed(guardian, true);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.setTokenAllowed(address(notAllowed), true);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.setTokenLimit(address(sauce), type(uint256).max);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.sweep(payable(guardian), 1);
        vm.stopPrank();
        assertEq(address(vault).balance, FUNDED);
    }

    function test_RevertWhen_OldExecutorSwapsOrAssociates() public {
        vm.prank(guardian);
        vault.rotateExecutor(otherKey, "r");
        vm.startPrank(executor);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, _buyPath(), _dl());
        vm.expectRevert(ContinuumVaultDefi.NotExecutorOrRecovery.selector);
        vault.associateToken(address(sauce));
        vm.stopPrank();
    }

    // ====================================================================
    // routers, paths, deadline, freeze
    // ====================================================================

    function test_RevertWhen_SwapViaNonAllowlistedRouter() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.RouterNotAllowed.selector, address(otherRouter)));
        vault.swapExactHbarForTokens(address(otherRouter), 1e8, 1, _buyPath(), _dl());
    }

    function test_RevertWhen_RouterIsAccountWithoutCode() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.RouterNotAllowed.selector, stranger));
        vault.swapExactHbarForTokens(stranger, 1e8, 1, _buyPath(), _dl());
    }

    function test_RevertWhen_PathHasNonAllowlistedToken() public {
        address[] memory p = new address[](3);
        p[0] = address(whbar);
        p[1] = address(notAllowed); // middle hop
        p[2] = address(sauce);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenNotAllowed.selector, address(notAllowed)));
        vault.swapExactHbarForTokens(address(router), 1e8, 1, p, _dl());
        p[1] = address(sauce);
        p[2] = address(notAllowed); // last hop
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenNotAllowed.selector, address(notAllowed)));
        vault.swapExactHbarForTokens(address(router), 1e8, 1, p, _dl());
    }

    /// @dev Selling a token that has no daily limit set is refused (default deny), whatever
    /// the rest of the path.
    function test_RevertWhen_SellTokenWithoutDailyLimit() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenDailyLimitExceeded.selector, 1e8, 0));
        vault.swapExactTokensForHbar(address(router), 1e8, 1, _buyPath(), _dl());
    }

    function test_RevertWhen_DeadlineInPast() public {
        vm.prank(executor);
        vm.expectRevert(ContinuumVaultDefi.DeadlineExpired.selector);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, _buyPath(), block.timestamp - 1);
        vm.prank(executor);
        vm.expectRevert(ContinuumVaultDefi.DeadlineExpired.selector);
        vault.swapExactTokensForHbar(address(router), 1, 1, _sellPath(), block.timestamp - 1);
    }

    function test_RevertWhen_SwapWhileFrozen() public {
        vm.prank(guardian);
        vault.freeze("f");
        vm.startPrank(executor);
        vm.expectRevert(IContinuumVault.VaultFrozen.selector);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, _buyPath(), _dl());
        vm.expectRevert(IContinuumVault.VaultFrozen.selector);
        vault.swapExactTokensForHbar(address(router), 1, 1, _sellPath(), _dl());
        vm.stopPrank();
    }

    // ====================================================================
    // limits
    // ====================================================================

    /// @dev HBAR swaps use the same per-tx and daily limits as payments, from one shared budget.
    function test_RevertWhen_SwapsAndPaymentsExceedSharedLimits() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.PerTxLimitExceeded.selector, PER_TX + 1, PER_TX));
        vault.swapExactHbarForTokens(address(router), PER_TX + 1, 1, _buyPath(), _dl());
        // 3 pays + 2 swaps = daily; then both are refused
        vm.startPrank(executor);
        vault.pay(payable(payee), 2e8, "");
        vault.pay(payable(payee), 2e8, "");
        vault.pay(payable(payee), 2e8, "");
        vault.swapExactHbarForTokens(address(router), 2e8, 1, _buyPath(), _dl());
        vault.swapExactHbarForTokens(address(router), 2e8, 1, _buyPath(), _dl());
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.swapExactHbarForTokens(address(router), 1, 1, _buyPath(), _dl());
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.pay(payable(payee), 1, "");
        vm.stopPrank();
    }

    /// @dev HBAR that comes back from a token sale does not refund the daily budget, so
    /// HBAR -> token -> HBAR round trips cannot send out more than dailyLimit.
    function test_RevertWhen_RoundTripSwapsExceedDailyLimit() public {
        vm.prank(recovery);
        vault.setTokenLimit(address(sauce), type(uint256).max);
        vm.startPrank(executor);
        uint256 hbarOut;
        for (uint256 i = 0; i < 5; i++) {
            vault.swapExactHbarForTokens(address(router), 2e8, 1, _buyPath(), _dl());
            hbarOut += 2e8;
            vault.swapExactTokensForHbar(address(router), sauce.balanceOf(address(vault)), 1, _sellPath(), _dl());
        }
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.swapExactHbarForTokens(address(router), 1, 1, _buyPath(), _dl());
        vm.stopPrank();
        assertEq(hbarOut, DAILY);
        // round trips in a no-fee pool are near lossless; the balance stays above the cap
        assertGe(address(vault).balance, FUNDED - DAILY);
    }

    /// @dev The token daily limit counts every sale of the token that day: a second call, a
    /// longer path starting with the same token, and a call by a new executor.
    function test_RevertWhen_TokenDailyLimitExceededBySplitPathOrRotation() public {
        vm.prank(recovery);
        vault.setTokenLimit(address(sauce), 1e8);
        sauce.mint(address(vault), 10e8);
        vm.startPrank(executor);
        vault.swapExactTokensForHbar(address(router), 6e7, 1, _sellPath(), _dl());
        address[] memory p = new address[](3);
        p[0] = address(sauce);
        p[1] = address(sauce);
        p[2] = address(whbar);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenDailyLimitExceeded.selector, 6e7 + 5e7, 1e8));
        vault.swapExactTokensForHbar(address(router), 5e7, 1, p, _dl());
        vm.stopPrank();
        vm.prank(guardian);
        vault.rotateExecutor(otherKey, "r");
        _activatePending();
        vm.prank(otherKey);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenDailyLimitExceeded.selector, 6e7 + 5e7, 1e8));
        vault.swapExactTokensForHbar(address(router), 5e7, 1, _sellPath(), _dl());
    }

    // ====================================================================
    // swap output and approvals
    // ====================================================================

    /// @dev Swap output always goes to the vault, never to the executor, and the router's
    /// token approval is set to the exact amount and cleared after the sale.
    function test_SwapOutputStaysInVaultAndApprovalIsCleared() public {
        vm.prank(recovery);
        vault.setTokenLimit(address(sauce), type(uint256).max);
        vm.prank(guardian);
        vault.rotateExecutor(otherKey, "r");
        _activatePending();
        vm.startPrank(otherKey);
        vault.swapExactHbarForTokens(address(router), 2e8, 1, _buyPath(), _dl());
        assertEq(router.lastTo(), address(vault));
        uint256 got = sauce.balanceOf(address(vault));
        assertGt(got, 0);
        assertEq(sauce.balanceOf(otherKey), 0);
        uint256 approvesBefore = hts.approveCalls();
        vault.swapExactTokensForHbar(address(router), got / 2, 1, _sellPath(), _dl());
        vm.stopPrank();
        assertEq(router.lastTo(), address(vault));
        assertEq(otherKey.balance, 0);
        // exactly two approve calls: amountIn, then 0
        assertEq(hts.approveCalls(), approvesBefore + 2);
        assertEq(hts.maxApproveSeen(), got / 2);
        assertEq(hts.allowance(address(sauce), address(vault), address(router)), 0);
    }

    // ====================================================================
    // reentrancy through a token callback
    // ====================================================================

    /// @dev The token contract is also an allowlisted recipient and the executor, so the
    /// reentrancy guard is the only check that stops the calls it makes from transferFrom.
    function test_RevertWhen_TokenCallbackReentersPayOrSwap() public {
        vm.prank(recovery);
        vault.setTokenLimit(address(sauce), type(uint256).max);
        vm.prank(recovery);
        vault.setRecipientAllowed(address(sauce), true);
        vm.prank(guardian);
        vault.rotateExecutor(address(sauce), "token as executor");
        _activatePending();
        sauce.mint(address(vault), 1e8);

        sauce.setReenter(address(vault), abi.encodeCall(vault.pay, (payable(address(sauce)), 1e8, "re")));
        vm.prank(address(sauce));
        vault.swapExactTokensForHbar(address(router), 1e8, 1, _sellPath(), _dl());
        assertFalse(sauce.reenterSucceeded());
        assertEq(sauce.lastReenterRevert(), abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector));

        sauce.mint(address(vault), 1e8);
        sauce.setReenter(
            address(vault), abi.encodeCall(vault.swapExactHbarForTokens, (address(router), 1e8, 1, _buyPath(), _dl()))
        );
        vm.prank(address(sauce));
        vault.swapExactTokensForHbar(address(router), 1e8, 1, _sellPath(), _dl());
        assertFalse(sauce.reenterSucceeded());
        assertEq(sauce.lastReenterRevert(), abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector));
        assertEq(vault.spentToday(), 0);
        assertEq(address(sauce).balance, 0);
    }

    // ====================================================================
    // token recovery
    // ====================================================================

    /// @dev Only the recovery authority can move tokens out with sweepToken. The guardian, the
    /// executor, a stranger and a nominated recovery authority that has not accepted yet are
    /// refused with NotRecoveryAuthority, for an allowlisted token and for any other token,
    /// and the vault keeps its tokens.
    function test_RevertWhen_NonRecoveryCallsSweepToken() public {
        address nominee = makeAddr("nominee");
        vm.prank(recovery);
        vault.setRecoveryAuthority(nominee);
        sauce.mint(address(vault), 5e8);
        notAllowed.mint(address(vault), 5e8);

        address[4] memory callers = [guardian, executor, stranger, nominee];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
            vault.sweepToken(address(sauce), callers[i], 5e8);
            vm.prank(callers[i]);
            vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
            vault.sweepToken(address(notAllowed), callers[i], 5e8);
            assertEq(sauce.balanceOf(callers[i]), 0);
            assertEq(notAllowed.balanceOf(callers[i]), 0);
        }
        assertEq(sauce.balanceOf(address(vault)), 5e8);
        assertEq(notAllowed.balanceOf(address(vault)), 5e8);
    }

    /// @dev The same calls succeed for the recovery authority, before and during a freeze and
    /// for a token that is not allowlisted, so the refusals above come from the caller check.
    function test_RecoveryAuthoritySweepsTokens() public {
        address cold = makeAddr("cold");
        sauce.mint(address(vault), 5e8);
        notAllowed.mint(address(vault), 5e8);

        vm.expectEmit(true, true, false, true, address(vault));
        emit ContinuumVaultDefi.TokenSwept(address(sauce), cold, 5e8);
        vm.prank(recovery);
        vault.sweepToken(address(sauce), cold, 5e8);

        vm.prank(guardian);
        vault.freeze("f");
        vm.prank(recovery);
        vault.sweepToken(address(notAllowed), cold, 5e8);

        assertEq(sauce.balanceOf(cold), 5e8);
        assertEq(notAllowed.balanceOf(cold), 5e8);
        assertEq(sauce.balanceOf(address(vault)), 0);
        assertEq(notAllowed.balanceOf(address(vault)), 0);
        assertEq(address(vault).balance, FUNDED);
    }

    /// @dev Any caller other than the recovery authority is refused, whatever the recipient
    /// and amount.
    function testFuzz_SweepTokenOnlyByRecovery(address caller, address to, uint256 amount) public {
        vm.assume(caller != recovery);
        sauce.mint(address(vault), 5e8);
        vm.prank(caller);
        vm.expectRevert(IContinuumVault.NotRecoveryAuthority.selector);
        vault.sweepToken(address(sauce), to, amount);
        assertEq(sauce.balanceOf(address(vault)), 5e8);
    }
}
