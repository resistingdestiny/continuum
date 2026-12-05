// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ContinuumVaultDefi} from "../src/ContinuumVaultDefi.sol";
import {IContinuumVault} from "../src/IContinuumVault.sol";

/// @dev HTS precompile double that records allowances so leftover approvals are observable.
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

    /// called by the token on transferFrom: consume owner's allowance to spender
    function spend(address token, address owner, address spender, uint256 amount) external {
        require(msg.sender == token, "ONLY_TOKEN");
        uint256 a = allowance[token][owner][spender];
        require(a >= amount, "ALLOWANCE");
        allowance[token][owner][spender] = a - amount;
    }
}

/// @dev Token whose transferFrom enforces the HTS allowance and can optionally call back into the vault.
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
        // contract owners (the vault) must have approved the spender through HTS; EOA traders in
        // these tests skip approvals for brevity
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
/// Anyone can trade against it, which lets the test model a sandwich around the vault's swap.
contract AmmRouter {
    CallbackToken public token;
    address constant HTS = address(0x167);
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

contract AttackDefiTest is Test {
    address constant HTS = address(0x167);
    uint256 constant PER_TX = 2e8;
    uint256 constant DAILY = 10e8;
    uint256 constant FUNDED = 100e8;

    address recovery = makeAddr("recovery");
    address guardian = makeAddr("guardian");
    address executor = makeAddr("executor");
    address attackerKey = makeAddr("attackerKey");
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
        vault = new ContinuumVaultDefi(recovery, guardian, executor, PER_TX, DAILY, allowed, routers, tokens);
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

    // ====================================================================
    // 4. guardian calling DeFi functions directly
    // ====================================================================

    function test_Attack_GuardianDefiDirectCallsAllRevert() public {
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

    function test_Attack_OldExecutorCannotUseDefi() public {
        vm.prank(guardian);
        vault.rotateExecutor(attackerKey, "r");
        vm.startPrank(executor);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, _buyPath(), _dl());
        vm.expectRevert(ContinuumVaultDefi.NotExecutorOrRecovery.selector);
        vault.associateToken(address(sauce));
        vm.stopPrank();
    }

    // ====================================================================
    // 6. DeFi guard rails
    // ====================================================================

    function test_Attack_NonAllowlistedRouter() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.RouterNotAllowed.selector, address(otherRouter)));
        vault.swapExactHbarForTokens(address(otherRouter), 1e8, 1, _buyPath(), _dl());
    }

    function test_Attack_RouterIsStrangerEOA() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.RouterNotAllowed.selector, stranger));
        vault.swapExactHbarForTokens(stranger, 1e8, 1, _buyPath(), _dl());
    }

    function test_Attack_NonAllowlistedTokenAnyHop() public {
        address[] memory p = new address[](3);
        p[0] = address(whbar);
        p[1] = address(notAllowed);
        p[2] = address(sauce);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenNotAllowed.selector, address(notAllowed)));
        vault.swapExactHbarForTokens(address(router), 1e8, 1, p, _dl());
        p[1] = address(sauce);
        p[2] = address(notAllowed); // last hop not an allowlisted token
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenNotAllowed.selector, address(notAllowed)));
        vault.swapExactHbarForTokens(address(router), 1e8, 1, p, _dl());
    }

    /// @dev The vault does not check that path[0] is WHBAR (buy) or path[last] is WHBAR (sell);
    /// it relies on the allowlisted router to reject wrong endpoints. Wrong sell direction is
    /// stopped by the default-deny token limit on path[0].
    function test_Attack_WrongPathEndpoints() public {
        address[] memory p = new address[](2);
        p[0] = address(whbar);
        p[1] = address(whbar);
        vm.prank(executor);
        vm.expectRevert(bytes("PATH")); // router rejects, vault let it through its own checks
        vault.swapExactHbarForTokens(address(router), 1e8, 1, p, _dl());
        // sell "WHBAR" for "SAUCE": default-deny token limit on WHBAR
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenDailyLimitExceeded.selector, 1e8, 0));
        vault.swapExactTokensForHbar(address(router), 1e8, 1, _buyPath(), _dl());
    }

    function test_Attack_DeadlineInPast() public {
        vm.prank(executor);
        vm.expectRevert(ContinuumVaultDefi.DeadlineExpired.selector);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, _buyPath(), block.timestamp - 1);
        vm.prank(executor);
        vm.expectRevert(ContinuumVaultDefi.DeadlineExpired.selector);
        vault.swapExactTokensForHbar(address(router), 1, 1, _sellPath(), block.timestamp - 1);
    }

    function test_Attack_FrozenVaultBothDirections() public {
        vm.prank(guardian);
        vault.freeze("f");
        vm.startPrank(executor);
        vm.expectRevert(IContinuumVault.VaultFrozen.selector);
        vault.swapExactHbarForTokens(address(router), 1e8, 1, _buyPath(), _dl());
        vm.expectRevert(IContinuumVault.VaultFrozen.selector);
        vault.swapExactTokensForHbar(address(router), 1, 1, _sellPath(), _dl());
        vm.stopPrank();
    }

    function test_Attack_SwapPerTxAndDailyShareBudgetWithPay() public {
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.PerTxLimitExceeded.selector, PER_TX + 1, PER_TX));
        vault.swapExactHbarForTokens(address(router), PER_TX + 1, 1, _buyPath(), _dl());
        // 3 pays + 2 swaps = daily; then either path is blocked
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

    /// @dev HBAR -> token -> HBAR cycling: HBAR coming back does not refund the daily budget,
    /// so cycling cannot push more HBAR out than dailyLimit.
    function test_Attack_CyclingDoesNotExceedHbarCap() public {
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
        // the round trips are near-lossless in a no-fee pool; balance did not move past the cap
        assertGe(address(vault).balance, FUNDED - DAILY);
    }

    function test_Attack_TokenLimitBypassAttempts() public {
        vm.prank(recovery);
        vault.setTokenLimit(address(sauce), 1e8);
        sauce.mint(address(vault), 10e8);
        vm.startPrank(executor);
        vault.swapExactTokensForHbar(address(router), 6e7, 1, _sellPath(), _dl());
        // a second call in the same day, or a 3-hop path starting with the same token, both count
        address[] memory p = new address[](3);
        p[0] = address(sauce);
        p[1] = address(sauce);
        p[2] = address(whbar);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenDailyLimitExceeded.selector, 6e7 + 5e7, 1e8));
        vault.swapExactTokensForHbar(address(router), 5e7, 1, p, _dl());
        // rotation does not reset token spend either
        vm.stopPrank();
        vm.prank(guardian);
        vault.rotateExecutor(attackerKey, "r");
        vm.prank(attackerKey);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenDailyLimitExceeded.selector, 6e7 + 5e7, 1e8));
        vault.swapExactTokensForHbar(address(router), 5e7, 1, _sellPath(), _dl());
    }

    function test_Attack_OutputAlwaysToVaultAndNoLeftoverAllowance() public {
        vm.prank(recovery);
        vault.setTokenLimit(address(sauce), type(uint256).max);
        vm.prank(guardian);
        vault.rotateExecutor(attackerKey, "guardian-installed executor");
        vm.startPrank(attackerKey);
        vault.swapExactHbarForTokens(address(router), 2e8, 1, _buyPath(), _dl());
        assertEq(router.lastTo(), address(vault));
        uint256 got = sauce.balanceOf(address(vault));
        assertGt(got, 0);
        assertEq(sauce.balanceOf(attackerKey), 0);
        uint256 approvesBefore = hts.approveCalls();
        vault.swapExactTokensForHbar(address(router), got / 2, 1, _sellPath(), _dl());
        vm.stopPrank();
        assertEq(router.lastTo(), address(vault));
        assertEq(attackerKey.balance, 0);
        // exactly two approve calls: amountIn, then 0; nothing left behind
        assertEq(hts.approveCalls(), approvesBefore + 2);
        assertEq(hts.maxApproveSeen(), got / 2);
        assertEq(hts.allowance(address(sauce), address(vault), address(router)), 0);
    }

    // ====================================================================
    // 5. reentrancy via a callback token
    // ====================================================================

    function test_Attack_CallbackTokenReentersPayAndSwap() public {
        vm.prank(recovery);
        vault.setTokenLimit(address(sauce), type(uint256).max);
        vm.prank(recovery);
        vault.setRecipientAllowed(address(sauce), true); // worst case: token is also a recipient
        // worst case: the guardian made the token contract the executor
        vm.prank(guardian);
        vault.rotateExecutor(address(sauce), "token as executor");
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
    // 4b. guardian-installed executor + minOut ~ 0: value extraction via sandwich
    // ====================================================================

    /// @notice FINDING (bounded): with the DeFi extension, a guardian-installed (or stolen) executor
    /// can route value to an arbitrary third party, not only to allowlisted payees. It swaps with
    /// minOut = 1 through the allowlisted router while its accomplice sandwiches the trade. The
    /// vault keeps the HBAR cap (10 HBAR/day) but receives almost nothing for it; the accomplice,
    /// who is NOT allowlisted anywhere, nets ~all of it. This contradicts the ContinuumVault.sol @dev
    /// and threat-model claim that theft "additionally requires a colluding allowlisted payee".
    function test_BoundedLoss_GuardianSandwichExtractsDailyCapToStranger() public {
        vm.prank(guardian);
        vault.rotateExecutor(attackerKey, "compromised guardian");

        address accomplice = stranger;
        vm.deal(accomplice, 50_000e8);
        uint256 accompliceStart = accomplice.balance;

        uint256 vaultSpent;
        for (uint256 i = 0; i < 5; i++) {
            // front-run: accomplice buys most of the token side
            vm.prank(accomplice);
            router.swapExactETHForTokens{value: 10_000e8}(1, _buyPath(), accomplice, _dl());
            // victim: vault buys at the manipulated price with minOut = 1 (allowed: only 0 is rejected)
            vm.prank(attackerKey);
            vault.swapExactHbarForTokens(address(router), PER_TX, 1, _buyPath(), _dl());
            vaultSpent += PER_TX;
            // back-run: accomplice sells everything back
            uint256 bal = sauce.balanceOf(accomplice);
            vm.prank(accomplice);
            router.swapExactTokensForETH(bal, 1, _sellPath(), accomplice, _dl());
        }
        vm.prank(attackerKey);
        vm.expectRevert(abi.encodeWithSelector(IContinuumVault.DailyLimitExceeded.selector, DAILY + 1, DAILY));
        vault.swapExactHbarForTokens(address(router), 1, 1, _buyPath(), _dl());

        uint256 profit = accomplice.balance - accompliceStart;
        // fair value of what the vault got, at the restored pool price
        uint256 vaultTokens = sauce.balanceOf(address(vault));
        uint256 vaultTokenValue = vaultTokens * router.reserveH() / router.reserveT();
        emit log_named_uint("vault HBAR spent (tinybar)", vaultSpent);
        emit log_named_uint("vault token value (tinybar)", vaultTokenValue);
        emit log_named_uint("non-allowlisted accomplice profit (tinybar)", profit);

        assertEq(vaultSpent, DAILY); // bounded by the daily cap ...
        assertGt(profit, DAILY * 99 / 100); // ... but >99% of it ends up with a stranger
        assertLt(vaultTokenValue, DAILY / 100);
        assertEq(address(vault).balance, FUNDED - DAILY);
    }

    /// @notice Same on the way out: token->HBAR with minOut = 1, bounded by tokenDailyLimit.
    function test_BoundedLoss_TokenSideSandwichBoundedByTokenLimit() public {
        uint256 tokenLimit = 5e8;
        vm.prank(recovery);
        vault.setTokenLimit(address(sauce), tokenLimit);
        sauce.mint(address(vault), 100e8);
        vm.prank(guardian);
        vault.rotateExecutor(attackerKey, "compromised guardian");
        address accomplice = stranger;
        sauce.mint(accomplice, 50_000e8);
        // accomplice dumps tokens first, so HBAR side of the pool is nearly empty
        vm.prank(accomplice);
        router.swapExactTokensForETH(50_000e8, 1, _sellPath(), accomplice, _dl());
        uint256 vaultBefore = address(vault).balance;
        vm.prank(attackerKey);
        vault.swapExactTokensForHbar(address(router), tokenLimit, 1, _sellPath(), _dl());
        uint256 got = address(vault).balance - vaultBefore;
        assertLt(got, tokenLimit / 100); // fair value ~ tokenLimit tinybar at 1:1, got <1%
        vm.prank(attackerKey);
        vm.expectRevert(abi.encodeWithSelector(ContinuumVaultDefi.TokenDailyLimitExceeded.selector, tokenLimit + 1, tokenLimit));
        vault.swapExactTokensForHbar(address(router), 1, 1, _sellPath(), _dl());
        assertEq(sauce.balanceOf(address(vault)), 100e8 - tokenLimit);
    }

    // ====================================================================
    // recovery gap: tokens held by the vault
    // ====================================================================

    /// @notice FINDING (recovery gap): there is no token sweep. The recovery authority cannot take
    /// HTS tokens out directly: it is not the executor (NotExecutor), it cannot become the executor
    /// (InvalidExecutor), and swaps are capped by tokenDailyLimit and priced by the market. A
    /// compromised executor can convert up to dailyLimit HBAR per day into tokens that the owner
    /// then has to unwind slowly through the same router.
    function test_RecoveryGap_NoTokenSweep() public {
        vm.prank(executor);
        vault.swapExactHbarForTokens(address(router), 2e8, 1, _buyPath(), _dl());
        uint256 held = sauce.balanceOf(address(vault));
        assertGt(held, 0);

        vm.startPrank(recovery);
        vm.expectRevert(IContinuumVault.NotExecutor.selector);
        vault.swapExactTokensForHbar(address(router), held, 1, _sellPath(), _dl());
        vm.expectRevert(IContinuumVault.InvalidExecutor.selector);
        vault.rotateExecutor(recovery, "ra as executor");
        // no sweepToken / withdrawToken entry point exists (no fallback either)
        (bool ok,) = address(vault).call(
            abi.encodeWithSignature("sweepToken(address,address,uint256)", address(sauce), recovery, held)
        );
        assertFalse(ok);
        // sweep() only moves HBAR
        vault.sweep(payable(recovery), address(vault).balance);
        vm.stopPrank();
        assertEq(sauce.balanceOf(address(vault)), held);
        assertEq(sauce.balanceOf(recovery), 0);
    }
}
