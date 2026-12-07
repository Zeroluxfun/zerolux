// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {ZeroLuxOrders, ISwapRouter02Like} from "../src/ZeroLuxOrders.sol";
import {UniV3Math} from "../src/lib/UniV3Math.sol";

contract Coin {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 n) external {
        balanceOf[to] += n;
    }

    function approve(address s, uint256 n) external returns (bool) {
        allowance[msg.sender][s] = n;
        return true;
    }

    function transfer(address to, uint256 n) external returns (bool) {
        balanceOf[msg.sender] -= n;
        balanceOf[to] += n;
        return true;
    }

    function transferFrom(address from, address to, uint256 n) external returns (bool) {
        allowance[from][msg.sender] -= n;
        balanceOf[from] -= n;
        balanceOf[to] += n;
        return true;
    }
}

/// A pool whose price record is set by hand: one tick for the last five minutes, another before that, and any
/// number of single seconds at some other tick.
contract Pool {
    int24 public tick;
    int24 public oldTick;
    uint32[] spikeAgo;
    int24[] spikeTick;
    bool public broken;
    uint128 public liquidity = 1e18;
    uint16 public cardinality = 7200;

    function set(int24 t) external {
        tick = t;
        oldTick = t;
    }

    function setRecent(int24 t) external {
        tick = t;
    }

    /// One second, `ago` seconds back, spent at tick `t`.
    function spike(uint32 ago, int24 t) external {
        spikeAgo.push(ago);
        spikeTick.push(t);
    }

    function breakIt(bool b) external {
        broken = b;
    }

    function shape(uint128 liquidity_, uint16 cardinality_) external {
        (liquidity, cardinality) = (liquidity_, cardinality_);
    }

    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool) {
        return (0, tick, 0, cardinality, cardinality, 0, true);
    }

    function observe(uint32[] calldata ago) external view returns (int56[] memory cum, uint160[] memory spl) {
        require(!broken, "OLD");
        cum = new int56[](ago.length);
        spl = new uint160[](ago.length);
        for (uint256 i; i < ago.length; ++i) {
            uint32 a = ago[i];
            int256 c = int256(tick) * int256(uint256(a < 300 ? a : 300)) + int256(oldTick) * int256(uint256(a > 300 ? a - 300 : 0));
            for (uint256 k; k < spikeAgo.length; ++k) {
                if (spikeAgo[k] <= a) c += int256(spikeTick[k]) - int256(spikeAgo[k] <= 300 ? tick : oldTick);
            }
            cum[i] = int56(-c);
        }
    }
}

contract Factory {
    mapping(bytes32 => address) pools;

    function set(address a, address b, uint24 fee, address pool) external {
        pools[keccak256(abi.encode(a < b ? a : b, a < b ? b : a, fee))] = pool;
    }

    function getPool(address a, address b, uint24 fee) external view returns (address) {
        return pools[keccak256(abi.encode(a < b ? a : b, a < b ? b : a, fee))];
    }
}

/// A router that does what it is told for the next swap: how much to pay out, to whom, and how much to take.
contract Router {
    uint256 public pay; // what the next swap pays out
    address public redirect; // if set, the output goes here instead of to the recipient
    uint256 public takeBps = 10_000; // how much of amountIn it actually pulls
    bool public honest = true; // an honest router refuses to pay less than amountOutMinimum

    function next(uint256 pay_, address redirect_, uint256 takeBps_, bool honest_) external {
        (pay, redirect, takeBps, honest) = (pay_, redirect_, takeBps_, honest_);
    }

    function exactInputSingle(ISwapRouter02Like.ExactInputSingleParams calldata p) external payable returns (uint256) {
        Coin(p.tokenIn).transferFrom(msg.sender, address(this), p.amountIn * takeBps / 10_000);
        if (honest) require(pay >= p.amountOutMinimum, "Too little received");
        Coin(p.tokenOut).transfer(redirect == address(0) ? p.recipient : redirect, pay);
        return honest ? pay : type(uint256).max; // a dishonest one also lies about what it paid
    }
}

contract OrdersTest is Test {
    Coin usdg = new Coin();
    Coin tsla = new Coin();
    Coin other = new Coin();
    Factory factory = new Factory();
    Router router = new Router();
    Pool pool = new Pool();
    ZeroLuxOrders desk;

    address admin = makeAddr("admin");
    address operator = makeAddr("operator");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    uint24 constant FEE = 3000;
    uint128 constant IN = 50e6;
    // At tick 0 one unit buys one unit, so the average out is the amount in; the floor is that less 0.3% and 2%.
    uint128 constant LOW = 48_500_000; // the lowest floor an order for 50 may be written with at this price: 3% under
    uint256 constant FLOOR = uint256(IN) * 997_000 / 1_000_000 * 9_800 / 10_000;

    function setUp() public {
        vm.warp(1_800_000_000);
        factory.set(address(usdg), address(tsla), FEE, address(pool));
        desk = _deploy(address(tsla));
        usdg.mint(alice, 1_000e6);
        tsla.mint(alice, 1_000e6);
        usdg.mint(address(router), 1e30);
        tsla.mint(address(router), 1e30);
        vm.startPrank(alice);
        usdg.approve(address(desk), type(uint256).max);
        tsla.approve(address(desk), type(uint256).max);
        vm.stopPrank();
    }

    function _deploy(address token) internal returns (ZeroLuxOrders) {
        address[] memory tokens = new address[](1);
        tokens[0] = token;
        uint24[] memory fees = new uint24[](1);
        fees[0] = FEE;
        return new ZeroLuxOrders(address(usdg), address(factory), address(router), admin, operator, tokens, fees);
    }

    /// A tick `n` away, on the side where the stock token is worth less USDG.
    function _down(int24 n) internal view returns (int24) {
        return address(tsla) < address(usdg) ? -n : n;
    }

    function _place(bool buy, uint128 minOut, uint16 fills, uint32 interval) internal returns (uint256) {
        vm.prank(alice);
        return desk.place(address(tsla), buy, IN, minOut, fills, interval, uint40(block.timestamp + 14 days));
    }

    function _fill(uint256 id, uint256 pays) internal returns (uint256) {
        router.next(pays, address(0), 10_000, true);
        vm.prank(operator);
        return desk.fill(id, 1);
    }

    // ---- the math taken from Uniswap ----

    function test_math_matches_uniswap_constants() public pure {
        assertEq(UniV3Math.getSqrtRatioAtTick(0), 1 << 96);
        assertEq(UniV3Math.getSqrtRatioAtTick(-887272), 4295128739);
        assertEq(UniV3Math.getSqrtRatioAtTick(887272), 1461446703485210103287273052203988822378723970342);
        assertEq(UniV3Math.mulDiv(type(uint256).max, 7, 7), type(uint256).max); // the product overflows; the result does not
        assertEq(UniV3Math.mulDiv(1 << 200, 1 << 100, 1 << 150), 1 << 150);
        // One tick is one basis point of price, whichever side is asked.
        address lo = address(1);
        address hi = address(2);
        assertApproxEqRel(UniV3Math.getQuoteAtTick(100, 1e18, lo, hi), 1.010049e18, 1e13);
        assertApproxEqRel(UniV3Math.getQuoteAtTick(100, 1e18, hi, lo), 0.990050e18, 1e13);
    }

    // ---- writing an order ----

    function test_place_refuses_what_could_not_be_an_order() public {
        uint40 exp = uint40(block.timestamp + 1 days);
        vm.startPrank(alice);
        vm.expectRevert(ZeroLuxOrders.BadOrder.selector);
        desk.place(address(other), true, IN, LOW, 1, 0, exp); // a token it does not deal in
        vm.expectRevert(ZeroLuxOrders.BadOrder.selector);
        desk.place(address(usdg), true, IN, LOW, 1, 0, exp);
        vm.expectRevert(ZeroLuxOrders.BadOrder.selector);
        desk.place(address(tsla), true, 0, LOW, 1, 0, exp);
        vm.expectRevert(ZeroLuxOrders.BadOrder.selector);
        desk.place(address(tsla), true, IN, 0, 1, 0, exp); // no price
        vm.expectRevert(ZeroLuxOrders.BadOrder.selector);
        desk.place(address(tsla), true, IN, LOW, 0, 0, exp);
        vm.expectRevert(ZeroLuxOrders.BadOrder.selector);
        desk.place(address(tsla), true, IN, LOW, 1001, 1 hours, exp);
        vm.expectRevert(ZeroLuxOrders.BadOrder.selector);
        desk.place(address(tsla), true, IN, LOW, 2, 1 hours - 1, exp); // repeats faster than hourly
        vm.expectRevert(ZeroLuxOrders.BadOrder.selector);
        desk.place(address(tsla), true, IN, LOW, 1, 0, uint40(block.timestamp));
        vm.expectRevert(ZeroLuxOrders.BadOrder.selector);
        desk.place(address(tsla), true, IN, LOW, 1, 0, uint40(block.timestamp + 90 days + 1));
        vm.stopPrank();
    }

    function test_a_price_far_from_the_market_is_refused() public {
        uint40 exp = uint40(block.timestamp + 1 days);
        vm.startPrank(alice);
        // The customer's price is the promise, so "any price" is not an order: at most 3% worse than the market.
        vm.expectRevert(ZeroLuxOrders.FloorTooLow.selector);
        desk.place(address(tsla), true, IN, 1, 1, 0, exp);
        vm.expectRevert(ZeroLuxOrders.FloorTooLow.selector);
        desk.place(address(tsla), false, IN, LOW - 1, 1, 0, exp);
        desk.place(address(tsla), false, IN, LOW, 1, 0, exp);
        desk.place(address(tsla), true, IN, 80e6, 1, 0, exp); // a price far better than the market is fine: it waits
        // The rule is measured from whichever reading is better for the customer, so a pool bent downward for the
        // last few minutes does not let a looser price through.
        pool.setRecent(_down(1000));
        vm.expectRevert(ZeroLuxOrders.FloorTooLow.selector);
        desk.place(address(tsla), false, IN, LOW - 1, 1, 0, exp);
        // And an order cannot be written at all while the pool's price cannot be read.
        pool.breakIt(true);
        vm.expectRevert(bytes("OLD"));
        desk.place(address(tsla), true, IN, LOW, 1, 0, exp);
        vm.stopPrank();
    }

    function test_only_a_pool_with_liquidity_and_a_long_record_is_accepted() public {
        Coin t2 = new Coin();
        vm.expectRevert(bytes("no pool"));
        _deploy(address(t2));
        Pool p2 = new Pool();
        factory.set(address(usdg), address(t2), FEE, address(p2));
        p2.shape(0, 7200);
        vm.expectRevert(bytes("empty pool"));
        _deploy(address(t2));
        p2.shape(1e18, 3599);
        vm.expectRevert(bytes("short price record"));
        _deploy(address(t2));
        p2.shape(1e18, 3600);
        ZeroLuxOrders d = _deploy(address(t2));
        assertEq(d.poolOf(address(t2)), address(p2));
        assertEq(d.poolOf(address(tsla)), address(0));
    }

    // ---- the going price ----

    function test_one_second_at_any_price_moves_nothing() public {
        (uint256 before,, uint256 floorBefore) = desk.going(address(tsla), true, IN);
        pool.spike(30, 880_000); // a second at an absurd price, half a minute ago
        pool.spike(1000, -880_000); // and another, long ago, the other way
        (uint256 avg, uint256 long_, uint256 floor) = desk.going(address(tsla), true, IN);
        assertEq(avg, before);
        assertEq(long_, before);
        assertEq(floor, floorBefore);
    }

    function test_a_reading_bent_against_the_customer_does_not_lower_what_is_due() public {
        uint256 id = _place(false, LOW, 1, 0);
        (,, uint256 floorBefore) = desk.going(address(tsla), false, IN);
        // Three of the last five minutes each hold one second far below the price, enough to pull the middle
        // one-minute average down 3%. The half hour did not move, and the better of the two is what counts.
        pool.spike(30, _down(18_000));
        pool.spike(90, _down(18_000));
        pool.spike(150, _down(18_000));
        (uint256 short_, uint256 long_, uint256 floor) = desk.going(address(tsla), false, IN);
        assertLt(short_, long_);
        assertEq(floor, floorBefore);
        router.next(floorBefore - 1, address(0), 10_000, false);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.TooLittle.selector);
        desk.fill(id, 1);
    }

    function test_both_readings_bent_still_cannot_go_under_the_customers_price() public {
        // The whole half hour sits 20% under the market the order was written in: every reading is "bent".
        uint256 id = _place(false, LOW, 1, 0);
        pool.set(_down(2200));
        (,, uint256 floor) = desk.going(address(tsla), false, IN);
        assertLt(floor, LOW);
        router.next(LOW - 1, address(0), 10_000, false);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.TooLittle.selector);
        desk.fill(id, 1);
        assertEq(_fill(id, LOW), LOW); // the customer's own price, never less
    }

    // ---- a fill ----

    function test_a_buy_takes_the_amount_and_pays_the_customer() public {
        uint256 id = _place(true, LOW, 1, 0);
        uint256 got = _fill(id, 49.5e6);
        assertEq(got, 49.5e6);
        assertEq(usdg.balanceOf(alice), 1_000e6 - IN);
        assertEq(tsla.balanceOf(alice), 1_000e6 + 49.5e6);
        assertEq(usdg.balanceOf(address(desk)), 0);
        assertEq(tsla.balanceOf(address(desk)), 0);
        assertEq(usdg.allowance(address(desk), address(router)), 0);
        assertEq(desk.orderOf(id).fillsLeft, 0);
    }

    function test_a_sale_pays_out_usdg() public {
        uint256 id = _place(false, LOW, 1, 0);
        _fill(id, 49.5e6);
        assertEq(tsla.balanceOf(alice), 1_000e6 - IN);
        assertEq(usdg.balanceOf(alice), 1_000e6 + 49.5e6);
    }

    function test_only_the_operator_fills_and_not_the_owner_or_the_customer() public {
        uint256 id = _place(true, LOW, 1, 0);
        router.next(50e6, address(0), 10_000, true);
        for (uint256 i; i < 3; ++i) {
            vm.prank([admin, alice, bob][i]);
            vm.expectRevert(ZeroLuxOrders.NotOperator.selector);
            desk.fill(id, 1);
        }
    }

    function test_a_fill_below_the_average_is_refused_even_when_the_router_lies() public {
        uint256 id = _place(true, LOW, 1, 0);
        // An honest router refuses for us.
        router.next(FLOOR - 1, address(0), 10_000, true);
        vm.prank(operator);
        vm.expectRevert(bytes("Too little received"));
        desk.fill(id, 1);
        // A router that pays too little and says it paid plenty is caught on the customer's own balance.
        router.next(FLOOR - 1, address(0), 10_000, false);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.TooLittle.selector);
        desk.fill(id, 1);
        // Exactly the floor passes.
        assertEq(_fill(id, FLOOR), FLOOR);
    }

    function test_the_customers_own_floor_and_the_operators_can_only_raise_what_is_due() public {
        uint256 id = _place(true, uint128(FLOOR + 100), 1, 0);
        router.next(FLOOR + 99, address(0), 10_000, false);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.TooLittle.selector);
        desk.fill(id, 1);
        router.next(FLOOR + 150, address(0), 10_000, false);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.TooLittle.selector);
        desk.fill(id, FLOOR + 151); // the operator's own floor, higher still
        vm.prank(operator);
        assertEq(desk.fill(id, 5), FLOOR + 150); // a lower one changes nothing
    }

    function test_output_sent_anywhere_but_the_customer_fails() public {
        uint256 id = _place(true, LOW, 1, 0);
        router.next(50e6, bob, 10_000, false);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.TooLittle.selector);
        desk.fill(id, 1);
        assertEq(tsla.balanceOf(bob), 0);
        assertEq(usdg.balanceOf(alice), 1_000e6);
    }

    function test_a_router_that_leaves_money_behind_fails() public {
        uint256 id = _place(true, LOW, 1, 0);
        router.next(50e6, address(0), 5_000, false);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.KeptSomething.selector);
        desk.fill(id, 1);
    }

    function test_it_fills_as_often_and_as_many_times_as_the_order_says() public {
        uint256 id = _place(true, LOW, 3, 1 days);
        _fill(id, 50e6);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.TooSoon.selector);
        desk.fill(id, 1);
        (uint8 state,,) = desk.check(id);
        assertEq(state, 4);
        vm.warp(block.timestamp + 1 days - 1);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.TooSoon.selector);
        desk.fill(id, 1);
        vm.warp(block.timestamp + 1);
        _fill(id, 50e6);
        vm.warp(block.timestamp + 1 days);
        _fill(id, 50e6);
        vm.warp(block.timestamp + 1 days);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.NoOrder.selector);
        desk.fill(id, 1);
        assertEq(usdg.balanceOf(alice), 1_000e6 - 3 * uint256(IN));
    }

    function test_no_fill_after_it_lapses() public {
        uint256 id = _place(true, LOW, 1, 0);
        vm.warp(block.timestamp + 14 days + 1);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.Lapsed.selector);
        desk.fill(id, 1);
        (uint8 state,,) = desk.check(id);
        assertEq(state, 2);
    }

    // ---- the customer's ways out ----

    function test_cancel_is_the_customers_alone() public {
        uint256 id = _place(true, LOW, 1, 0);
        for (uint256 i; i < 3; ++i) {
            vm.prank([admin, operator, bob][i]);
            vm.expectRevert(ZeroLuxOrders.NotYours.selector);
            desk.cancel(id);
        }
        vm.prank(alice);
        desk.cancel(id);
        router.next(50e6, address(0), 10_000, true);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.NoOrder.selector);
        desk.fill(id, 1);
    }

    function test_cancel_all_ends_every_order_written_before_it() public {
        uint256 a = _place(true, LOW, 1, 0);
        uint256 b = _place(false, LOW, 5, 1 days);
        vm.prank(alice);
        desk.cancelAll();
        router.next(50e6, address(0), 10_000, true);
        vm.startPrank(operator);
        vm.expectRevert(ZeroLuxOrders.NoOrder.selector);
        desk.fill(a, 1);
        vm.expectRevert(ZeroLuxOrders.NoOrder.selector);
        desk.fill(b, 1);
        vm.stopPrank();
        (uint8 state,,) = desk.check(a);
        assertEq(state, 1);
        uint256 c = _place(true, LOW, 1, 0); // one written after still works
        _fill(c, 50e6);
    }

    function test_taking_the_approval_back_stops_fills_and_costs_nothing() public {
        uint256 id = _place(true, LOW, 2, 1 days);
        vm.prank(alice);
        usdg.approve(address(desk), 0);
        router.next(50e6, address(0), 10_000, true);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.TransferFailed.selector);
        desk.fill(id, 1);
        assertEq(desk.orderOf(id).fillsLeft, 2); // the failed try used nothing up
        assertEq(usdg.balanceOf(alice), 1_000e6);
        (uint8 state,,) = desk.check(id);
        assertEq(state, 7); // and the operator can see it coming
    }

    // ---- when the pool cannot give an average ----

    function test_no_average_no_fill() public {
        uint256 id = _place(true, LOW, 1, 0);
        pool.breakIt(true);
        router.next(50e6, address(0), 10_000, true);
        vm.prank(operator);
        vm.expectRevert(bytes("OLD"));
        desk.fill(id, 1);
        (uint8 state,,) = desk.check(id);
        assertEq(state, 5);
    }

    // ---- the owner ----

    function test_stopping_and_starting() public {
        uint256 id = _place(true, LOW, 1, 0);
        vm.prank(bob);
        vm.expectRevert(ZeroLuxOrders.NotOwner.selector);
        desk.setPaused(true);
        vm.prank(operator);
        desk.setPaused(true); // the operator may stop
        router.next(50e6, address(0), 10_000, true);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.IsPaused.selector);
        desk.fill(id, 1);
        (uint8 state,,) = desk.check(id);
        assertEq(state, 3);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.NotOwner.selector);
        desk.setPaused(false); // but not start
        vm.prank(alice);
        desk.cancel(id); // a customer can still leave while fills are stopped
        vm.prank(admin);
        desk.setPaused(false);
    }

    function test_a_new_operator_waits_a_day_in_the_open() public {
        uint256 id = _place(true, LOW, 1, 0);
        router.next(50e6, address(0), 10_000, true);
        vm.prank(bob);
        vm.expectRevert(ZeroLuxOrders.NotOwner.selector);
        desk.offerOperator(bob);
        vm.startPrank(admin);
        vm.expectRevert(bytes("not yet"));
        desk.setOperator(); // nothing offered
        desk.offerOperator(bob);
        vm.expectRevert(bytes("not yet"));
        desk.setOperator();
        vm.stopPrank();
        vm.prank(bob);
        vm.expectRevert(ZeroLuxOrders.NotOperator.selector);
        desk.fill(id, 1); // still the old operator's
        vm.warp(block.timestamp + 1 days - 1);
        vm.prank(admin);
        vm.expectRevert(bytes("not yet"));
        desk.setOperator();
        vm.warp(block.timestamp + 1);
        vm.prank(bob);
        vm.expectRevert(ZeroLuxOrders.NotOwner.selector);
        desk.setOperator();
        vm.prank(admin);
        desk.setOperator();
        // An offer not taken up within two days of its wait ending is dead.
        vm.startPrank(admin);
        desk.offerOperator(alice);
        vm.warp(block.timestamp + 3 days + 1);
        vm.expectRevert(bytes("offer lapsed"));
        desk.setOperator();
        vm.stopPrank();
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.NotOperator.selector);
        desk.fill(id, 1);
        vm.prank(bob);
        desk.fill(id, 1);
    }

    function test_a_leaked_operator_key_is_cut_off_at_once() public {
        uint256 id = _place(true, LOW, 1, 0);
        router.next(50e6, address(0), 10_000, true);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.NotOwner.selector);
        desk.revokeOperator();
        vm.prank(admin);
        desk.revokeOperator();
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.NotOperator.selector);
        desk.fill(id, 1);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.NotOwner.selector);
        desk.setPaused(true); // nor can the old key stop fills any more
        vm.prank(address(0));
        vm.expectRevert(ZeroLuxOrders.NotOperator.selector);
        desk.fill(id, 1);
    }

    function test_an_order_that_repeats_lapses_within_two_weeks() public {
        vm.startPrank(alice);
        vm.expectRevert(ZeroLuxOrders.BadOrder.selector);
        desk.place(address(tsla), true, IN, LOW, 2, 1 days, uint40(block.timestamp + 14 days + 1));
        desk.place(address(tsla), true, IN, LOW, 2, 1 days, uint40(block.timestamp + 14 days));
        desk.place(address(tsla), true, IN, LOW, 1, 0, uint40(block.timestamp + 90 days)); // one fill may wait longer
        vm.stopPrank();
    }

    function test_the_operator_must_bring_a_floor_of_its_own() public {
        uint256 id = _place(true, LOW, 1, 0);
        router.next(50e6, address(0), 10_000, true);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.BadOrder.selector);
        desk.fill(id, 0);
    }

    function test_owner_hands_over_in_two_steps() public {
        vm.prank(admin);
        desk.offerOwner(bob);
        assertEq(desk.owner(), admin);
        vm.prank(alice);
        vm.expectRevert(ZeroLuxOrders.NotOwner.selector);
        desk.acceptOwner();
        vm.prank(bob);
        desk.acceptOwner();
        assertEq(desk.owner(), bob);
    }

    function test_stray_tokens_can_be_taken_out_by_the_owner_only() public {
        usdg.mint(address(desk), 7e6);
        vm.prank(operator);
        vm.expectRevert(ZeroLuxOrders.NotOwner.selector);
        desk.sweep(address(usdg), operator, 7e6);
        // A fill with stray tokens resting here still neither uses nor loses them.
        uint256 id = _place(true, LOW, 1, 0);
        _fill(id, 50e6);
        assertEq(usdg.balanceOf(address(desk)), 7e6);
        vm.prank(admin);
        desk.sweep(address(usdg), admin, 7e6);
        assertEq(usdg.balanceOf(admin), 7e6);
    }

    // ---- whatever the operator and the router do ----

    /// For any price, any payout and any floors: either the fill reverts and the customer has lost nothing, or the
    /// customer paid exactly the order's amount and received at least the order's floor and the average's.
    function testFuzz_a_fill_is_all_or_nothing_and_never_below_the_floors(int24 tick, uint256 minOut, uint256 pays, uint256 opMin, bool honest, bool buy) public {
        tick = int24(bound(tick, -20_000, 20_000));
        pays = bound(pays, 0, 500e6);
        opMin = bound(opMin, 1, 500e6);
        pool.set(tick);
        (uint256 avg,, uint256 floor) = desk.going(address(tsla), buy, IN);
        minOut = bound(minOut, avg * 97 / 100 + 1, avg * 2 + 1);
        vm.prank(alice);
        uint256 id = desk.place(address(tsla), buy, IN, uint128(minOut), 1, 0, uint40(block.timestamp + 1 days));
        Coin tin = buy ? usdg : tsla;
        Coin tout = buy ? tsla : usdg;
        router.next(pays, address(0), 10_000, honest);
        vm.prank(operator);
        try desk.fill(id, opMin) returns (uint256 got) {
            assertEq(got, pays);
            assertGe(got, minOut);
            assertGe(got, floor);
            assertGe(got, opMin);
            assertEq(tin.balanceOf(alice), 1_000e6 - IN);
            assertEq(tout.balanceOf(alice), 1_000e6 + pays);
        } catch {
            assertEq(tin.balanceOf(alice), 1_000e6);
            assertEq(tout.balanceOf(alice), 1_000e6);
            assertEq(desk.orderOf(id).fillsLeft, 1);
        }
        assertEq(tin.balanceOf(address(desk)), 0);
        assertEq(tout.balanceOf(address(desk)), 0);
    }

    /// Whatever single seconds of whatever prices are written into the last half hour, two of them cannot move
    /// either reading at all.
    function testFuzz_two_bent_seconds_never_move_the_price(uint32 a, uint32 b, int24 x, int24 y) public {
        a = uint32(bound(a, 1, 1800));
        b = uint32(bound(b, 1, 1800));
        x = int24(bound(x, -880_000, 880_000));
        y = int24(bound(y, -880_000, 880_000));
        (uint256 before,,) = desk.going(address(tsla), true, IN);
        pool.spike(a, x);
        pool.spike(b, y);
        (uint256 avg, uint256 long_,) = desk.going(address(tsla), true, IN);
        assertEq(avg, before);
        assertEq(long_, before);
    }
}
