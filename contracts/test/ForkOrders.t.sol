// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {ZeroLuxOrders, ISwapRouter02Like} from "../src/ZeroLuxOrders.sol";

interface IERC20Full {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
}

/// The orders contract against the real USDG, stock tokens and Uniswap on a fork of Robinhood Chain. Skipped
/// unless FORK_RPC_URL is set:  FORK_RPC_URL=... forge test --match-contract ForkOrdersTest
contract ForkOrdersTest is Test {
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant FACTORY = 0x1f7d7550B1b028f7571E69A784071F0205FD2EfA;
    address constant ROUTER = 0xCaf681a66D020601342297493863E78C959E5cb2;
    address constant TSLA = 0x322F0929c4625eD5bAd873c95208D54E1c003b2d;
    address constant NVDA = 0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC;

    bool live;
    ZeroLuxOrders desk;
    address admin = makeAddr("admin");
    address operator = makeAddr("operator");
    address alice = makeAddr("alice");
    address whale = makeAddr("whale");

    function setUp() public {
        string memory url = vm.envOr("FORK_RPC_URL", string(""));
        if (bytes(url).length == 0) return;
        vm.createSelectFork(url);
        vm.setEvmVersion("cancun");
        live = true;
        desk = _deploy(TSLA, 3000, NVDA, 500);
        deal(USDG, alice, 1_000e6);
        deal(USDG, whale, 2_000_000e6);
        vm.prank(alice);
        IERC20Full(USDG).approve(address(desk), type(uint256).max);
        vm.prank(whale);
        IERC20Full(USDG).approve(ROUTER, type(uint256).max);
    }

    function _deploy(address a, uint24 fa, address b, uint24 fb) internal returns (ZeroLuxOrders) {
        address[] memory tokens = new address[](2);
        (tokens[0], tokens[1]) = (a, b);
        uint24[] memory fees = new uint24[](2);
        (fees[0], fees[1]) = (fa, fb);
        return new ZeroLuxOrders(USDG, FACTORY, ROUTER, admin, operator, tokens, fees);
    }

    function _buy(address token, uint128 usd) internal returns (uint256 id) {
        (uint256 a, uint256 l,) = desk.going(token, true, usd);
        vm.prank(alice);
        id = desk.place(token, true, usd, uint128((a > l ? a : l) * 98 / 100), 1, 0, uint40(block.timestamp + 1 days));
    }

    function _push(address tokenIn, address tokenOut, uint24 fee, uint256 amount) internal returns (uint256) {
        vm.prank(whale);
        return ISwapRouter02Like(ROUTER).exactInputSingle(
            ISwapRouter02Like.ExactInputSingleParams(tokenIn, tokenOut, fee, whale, amount, 0, 0)
        );
    }

    function test_fork_a_buy_and_then_a_sale_fill_near_the_going_price() public {
        if (!live) return;
        assertEq(block.chainid, 4663);
        uint256 id = _buy(TSLA, 50e6);
        (uint8 state, uint256 avg, uint256 need) = desk.check(id);
        assertEq(state, 0);
        // Fifty dollars of a stock in the hundreds of dollars: between 0.01 and 1 token.
        assertGt(avg, 0.01e18);
        assertLt(avg, 1e18);
        vm.prank(operator);
        uint256 got = desk.fill(id, 1);
        assertGe(got, need);
        assertLe(got, avg * 101 / 100);
        assertEq(IERC20Full(TSLA).balanceOf(alice), got);
        assertEq(IERC20Full(USDG).balanceOf(alice), 950e6);
        assertEq(IERC20Full(USDG).balanceOf(address(desk)), 0);
        assertEq(IERC20Full(TSLA).balanceOf(address(desk)), 0);

        // Sell it all back: about fifty dollars, less two pool fees.
        vm.startPrank(alice);
        IERC20Full(TSLA).approve(address(desk), got);
        (uint256 sa, uint256 sl,) = desk.going(TSLA, false, uint128(got));
        uint256 sale = desk.place(TSLA, false, uint128(got), uint128((sa > sl ? sa : sl) * 98 / 100), 1, 0, uint40(block.timestamp + 1 days));
        vm.stopPrank();
        vm.prank(operator);
        uint256 back = desk.fill(sale, 1);
        assertGt(back, 49e6);
        assertLt(back, 50e6);
        assertEq(IERC20Full(TSLA).balanceOf(alice), 0);
    }

    function test_fork_the_pools_the_customer_cannot_be_sent_to() public {
        if (!live) return;
        // The fee 100 pools for these tokens exist, hold nothing, and carry a price frozen months ago.
        vm.expectRevert(bytes("empty pool"));
        _deploy(TSLA, 100, NVDA, 500);
        vm.expectRevert(bytes("empty pool"));
        _deploy(TSLA, 3000, NVDA, 100);
    }

    function test_fork_a_price_pushed_inside_the_block_is_refused() public {
        if (!live) return;
        uint256 id = _buy(TSLA, 50e6);
        // Someone with the operator's key first buys heavily in the same pool, to sell into the customer's fill.
        _push(USDG, TSLA, 3000, 60_000e6);
        vm.prank(operator);
        vm.expectRevert(bytes("Too little received"));
        desk.fill(id, 1);
        assertEq(IERC20Full(USDG).balanceOf(alice), 1_000e6);
    }

    function test_fork_a_price_held_across_a_second_and_put_back_moves_nothing() public {
        if (!live) return;
        uint256 id = _buy(TSLA, 50e6);
        (uint256 before,,) = desk.going(TSLA, true, 50e6);
        // Push the price a long way, let one second pass with it there so the pool records it, then put it back.
        uint256 bought = _push(USDG, TSLA, 3000, 120_000e6);
        vm.warp(block.timestamp + 1);
        vm.roll(block.number + 10);
        deal(TSLA, whale, bought);
        vm.prank(whale);
        IERC20Full(TSLA).approve(ROUTER, bought);
        _push(TSLA, USDG, 3000, bought);
        vm.warp(block.timestamp + 1);
        vm.roll(block.number + 10);
        // A plain five minute average would have moved by the push divided by 300. The middle of five does not.
        (uint256 avg,,) = desk.going(TSLA, true, 50e6);
        assertApproxEqRel(avg, before, 0.002e18);
        // And held there instead of put back, the fill is refused on price.
        vm.prank(operator);
        uint256 got = desk.fill(id, 1);
        assertGe(got, before * 97 / 100);
    }
}
