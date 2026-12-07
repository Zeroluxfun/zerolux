// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.26;

import {UniV3Math} from "./lib/UniV3Math.sol";

interface IERC20Like {
    function balanceOf(address) external view returns (uint256);
}

interface IV3FactoryLike {
    function getPool(address, address, uint24) external view returns (address);
}

interface IV3PoolLike {
    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s);
    function liquidity() external view returns (uint128);
    function slot0()
        external
        view
        returns (uint160, int24, uint16 observationIndex, uint16 observationCardinality, uint16, uint8, bool);
}

interface IERC20Allowance {
    function allowance(address owner, address spender) external view returns (uint256);
}

interface ISwapRouter02Like {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

/// @title ZeroLuxOrders
/// @notice Limit orders for stock tokens that fill without the customer being there.
///
///         A customer writes an order from their own wallet: buy or sell one stock token against USDG, how much each
///         time, the worst price they accept, how many times and how far apart, and when it lapses. Their money
///         stays in their own wallet; they give this contract an ordinary token approval. Zero Lux's operator key
///         may then fill the order, and nothing else: a fill takes exactly the order's amount from the customer,
///         swaps it in the one Uniswap pool this contract uses for that token, and sends what comes out straight
///         back to the customer.
///
///         The promise, whoever holds the operator key: you never get a worse price than the one you wrote.
///           - a fill returns at least the order's own floor (`minOut`). The contract only accepts a floor at or
///             near the market when the order is written (no more than three percent under it), so an order cannot
///             be written that hands over the money at any price;
///           - it fills at most as often, and as many times, as the order says, and not after it lapses;
///           - it takes exactly the order's amount, and what comes out can only go to the customer.
///         On top of that, as a second check and not a promise: a fill must also return at least the pool's
///         recent price, less the pool's fee and two percent, taking whichever of two readings is better for the
///         customer (the middle of the last five one-minute averages, and the middle of the last six five-minute
///         ones). In pools of this size a recent price can be bent by someone willing to pay for it, which is why
///         the promise above does not rest on it. If the market has since moved in the customer's favour, someone
///         holding the operator key and paying to bend the pool can still fill at the customer's own price rather
///         than the better one.
///         There are no stop orders here: an order that sells because the price fell has to trust a price reading,
///         and no reading from these pools is strong enough to hang a customer's whole position on.
///         The customer ends an order with `cancel`, ends all of theirs with `cancelAll`, or takes the approval back.
///
/// @dev    This contract holds nobody's money between transactions. Within a fill the amount passes through it on
///         the way to the router, and the fill checks that it kept nothing. The owner can stop and restart fills,
///         take out tokens sent here by mistake, remove the operator at once, and name a new one, which takes effect only after a day in
///         the open (so the owner's key is, after a day anyone can see coming, the operator's). The owner cannot
///         change or cancel an order and has no path to a customer's tokens. The stock tokens, and the one pool
///         used for each, are fixed when the contract is made; a pool must have liquidity and a long enough price
///         record to be accepted. Amounts are in the tokens' units as they stand: if a stock token is ever split
///         or rebased, cancel and write orders again. Tokens that keep part of a transfer are not supported.
contract ZeroLuxOrders {
    uint16 public constant MAX_DRIFT_BPS = 200; // a fill may return this much less than the pool's recent price, after its fee
    uint16 public constant MIN_CARDINALITY = 3600; // a pool must keep at least this many price records
    uint16 public constant MAX_SLACK_BPS = 300; // an order's floor is at most this far under the recent price when written
    uint32 public constant OPERATOR_DELAY = 1 days; // a new operator waits this long in the open
    uint32 public constant OPERATOR_WINDOW = 2 days; // and must be put in place within this long after, or offered again
    uint32 public constant MIN_INTERVAL = 1 hours; // an order that fills more than once waits at least this long between fills
    uint40 public constant MAX_LIFE = 90 days;
    uint40 public constant MAX_REPEAT_LIFE = 14 days; // an order that fills more than once lapses sooner: its price goes stale
    uint16 public constant MAX_FILLS = 1000;

    address public immutable usdg;
    address public immutable factory; // Uniswap v3
    address public immutable router; // Uniswap SwapRouter02

    address public owner;
    address public pendingOwner;
    address public operator;
    address public pendingOperator;
    uint40 public operatorAt; // when the pending operator may take over
    bool public paused;

    /// The one Uniswap pool used for a stock token, and its fee tier. Fixed at construction; zero for any other token.
    mapping(address token => address) public poolOf;
    mapping(address token => uint24) public feeOf;

    struct Order {
        address owner; // the customer: pays, receives, and alone can cancel
        uint40 expiry; // no fill after this time
        uint32 interval; // seconds between fills
        uint16 fillsLeft;
        bool buy; // true: USDG in, stock token out. false: stock token in, USDG out
        address token; // the stock token
        uint40 lastFill;
        uint32 epoch; // the customer's epoch when it was written (see cancelAll)
        uint128 amountIn; // paid on each fill
        uint128 minOut; // the least each fill may return: the customer's worst price
    }

    mapping(uint256 id => Order) private _orders;
    uint256 public nextId = 1;
    /// Raised by cancelAll: every order written under an earlier epoch is dead.
    mapping(address customer => uint32) public epoch;

    uint256 private _lock = 1;

    event Placed(
        uint256 indexed id,
        address indexed customer,
        address indexed token,
        bool buy,
        uint128 amountIn,
        uint128 minOut,
        uint16 fills,
        uint32 interval,
        uint40 expiry
    );
    event Cancelled(uint256 indexed id, address indexed customer);
    event CancelledAll(address indexed customer, uint32 epoch);
    event Filled(uint256 indexed id, address indexed customer, uint256 paid, uint256 received, uint16 fillsLeft);
    event OperatorSet(address operator);
    event OperatorOffered(address operator, uint40 at);
    event Paused(bool paused);
    event OwnerOffered(address to);
    event OwnerSet(address owner);

    error NotOwner();
    error NotOperator();
    error NotYours();
    error IsPaused();
    error Reentered();
    error BadOrder();
    error NoPool();
    error NoOrder();
    error Lapsed();
    error TooSoon();
    error FloorTooLow();
    error TooLittle();
    error TransferFailed();
    error KeptSomething();

    modifier nonReentrant() {
        if (_lock != 1) revert Reentered();
        _lock = 2;
        _;
        _lock = 1;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @param tokens the stock tokens, and `fees` the fee tier of the one pool to use for each
    constructor(
        address usdg_,
        address factory_,
        address router_,
        address owner_,
        address operator_,
        address[] memory tokens,
        uint24[] memory fees
    ) {
        require(usdg_.code.length != 0 && factory_.code.length != 0 && router_.code.length != 0, "not a contract");
        require(owner_ != address(0) && operator_ != address(0), "zero address");
        require(tokens.length == fees.length, "lengths");
        usdg = usdg_;
        factory = factory_;
        router = router_;
        owner = owner_;
        operator = operator_;
        for (uint256 i; i < tokens.length; ++i) {
            address t = tokens[i];
            require(t != usdg_ && t.code.length != 0 && poolOf[t] == address(0), "bad token");
            address pool = IV3FactoryLike(factory_).getPool(usdg_, t, fees[i]);
            require(pool != address(0), "no pool");
            require(IV3PoolLike(pool).liquidity() != 0, "empty pool");
            (,,, uint16 cardinality,,,) = IV3PoolLike(pool).slot0();
            require(cardinality >= MIN_CARDINALITY, "short price record");
            poolOf[t] = pool;
            feeOf[t] = fees[i];
        }
        emit OwnerSet(owner_);
        emit OperatorSet(operator_);
    }

    // ---- the customer ----

    /// @notice Write an order. Approve this contract for the token it pays with (USDG for a buy, the stock token
    ///         for a sale), for at least `amountIn` times `fills`; the approval can be taken back at any time.
    /// @param token     the stock token
    /// @param buy       true to buy it with USDG, false to sell it for USDG
    /// @param amountIn  what each fill pays, in the paying token's smallest units
    /// @param minOut    the least each fill may return, in the received token's smallest units: your price. It may
    ///                  be better than the market (the order then waits for the market to come to it) and at most
    ///                  three percent worse.
    /// @param fills     how many times it may fill
    /// @param interval  seconds between fills; at least an hour when `fills` is more than one
    /// @param expiry    the time after which it never fills, at most 90 days away, or 14 days for an order that
    ///                  fills more than once (its one price would go stale; write it again)
    function place(address token, bool buy, uint128 amountIn, uint128 minOut, uint16 fills, uint32 interval, uint40 expiry)
        external
        returns (uint256 id)
    {
        if (poolOf[token] == address(0) || amountIn == 0 || minOut == 0) revert BadOrder();
        if (fills == 0 || fills > MAX_FILLS || (fills > 1 && interval < MIN_INTERVAL)) revert BadOrder();
        if (expiry <= block.timestamp || expiry > block.timestamp + (fills > 1 ? MAX_REPEAT_LIFE : MAX_LIFE)) revert BadOrder();
        (uint256 shortOut, uint256 longOut,) = _going(token, buy, amountIn);
        uint256 best = shortOut > longOut ? shortOut : longOut;
        if (uint256(minOut) * 10_000 < best * (10_000 - MAX_SLACK_BPS)) revert FloorTooLow();
        id = nextId++;
        _orders[id] = Order({
            owner: msg.sender,
            expiry: expiry,
            interval: interval,
            fillsLeft: fills,
            buy: buy,
            token: token,
            lastFill: 0,
            epoch: epoch[msg.sender],
            amountIn: amountIn,
            minOut: minOut
        });
        emit Placed(id, msg.sender, token, buy, amountIn, minOut, fills, interval, expiry);
    }

    /// @notice End one of your orders.
    function cancel(uint256 id) external {
        if (_orders[id].owner != msg.sender) revert NotYours();
        delete _orders[id];
        emit Cancelled(id, msg.sender);
    }

    /// @notice End every order you have written, in one call.
    function cancelAll() external {
        uint32 e = ++epoch[msg.sender];
        emit CancelledAll(msg.sender, e);
    }

    // ---- the operator ----

    /// @notice Fill an order once. Only the operator; what it may do is set by the order (see the contract's notice).
    /// @param minOut a floor of the operator's own for this fill, from the price it sees itself; it applies when it
    ///               is higher than the order's and the contract's, so it can only raise what the customer gets.
    ///               Zero is refused so that leaving it out is a mistake that shows; the contract cannot tell a
    ///               careful floor from a careless one, and promises nothing on the strength of it.
    function fill(uint256 id, uint256 minOut) external nonReentrant returns (uint256 received) {
        if (msg.sender != operator || msg.sender == address(0)) revert NotOperator();
        if (paused) revert IsPaused();
        if (minOut == 0) revert BadOrder();
        Order storage o = _orders[id];
        address customer = o.owner;
        if (customer == address(0) || o.epoch != epoch[customer] || o.fillsLeft == 0) revert NoOrder();
        if (block.timestamp > o.expiry) revert Lapsed();
        if (o.lastFill != 0 && block.timestamp < uint256(o.lastFill) + o.interval) revert TooSoon();

        uint128 amountIn = o.amountIn;
        uint24 fee = feeOf[o.token];
        (address tokenIn, address tokenOut) = o.buy ? (usdg, o.token) : (o.token, usdg);
        (,, uint256 floor) = _going(o.token, o.buy, amountIn);
        uint256 need = o.minOut;
        if (floor > need) need = floor;
        if (minOut > need) need = minOut;

        uint16 left = o.fillsLeft - 1;
        o.fillsLeft = left;
        o.lastFill = uint40(block.timestamp);

        received = _swap(customer, tokenIn, tokenOut, fee, amountIn, need);
        emit Filled(id, customer, amountIn, received, left);
    }

    /// Takes `amountIn` from the customer, swaps it in the one pool, and sends what comes out to the customer.
    function _swap(address customer, address tokenIn, address tokenOut, uint24 fee, uint128 amountIn, uint256 need)
        private
        returns (uint256 received)
    {
        uint256 hadOut = IERC20Like(tokenOut).balanceOf(customer);
        uint256 heldIn = IERC20Like(tokenIn).balanceOf(address(this));
        _call(tokenIn, abi.encodeWithSelector(0x23b872dd, customer, address(this), uint256(amountIn))); // transferFrom
        if (IERC20Like(tokenIn).balanceOf(address(this)) != heldIn + amountIn) revert TransferFailed();
        _call(tokenIn, abi.encodeWithSelector(0x095ea7b3, router, uint256(amountIn))); // approve
        ISwapRouter02Like(router).exactInputSingle(
            ISwapRouter02Like.ExactInputSingleParams({
                tokenIn: tokenIn,
                tokenOut: tokenOut,
                fee: fee,
                recipient: customer,
                amountIn: amountIn,
                amountOutMinimum: need,
                sqrtPriceLimitX96: 0
            })
        );
        _call(tokenIn, abi.encodeWithSelector(0x095ea7b3, router, uint256(0)));
        // Counted on the customer's own balance, not taken from the router's word.
        received = IERC20Like(tokenOut).balanceOf(customer) - hadOut;
        if (received < need) revert TooLittle();
        if (IERC20Like(tokenIn).balanceOf(address(this)) != heldIn) revert KeptSomething();
    }

    // ---- reading ----

    function orderOf(uint256 id) external view returns (Order memory) {
        return _orders[id];
    }

    /// @notice Whether an order could fill now, and the least a fill would have to return.
    /// @return state 0 can be tried (the pool must still pay `need`, so simulate first); 1 no such order (never
    ///               written, cancelled or used up); 2 lapsed; 3 fills are stopped; 4 too soon after its last fill;
    ///               5 the pool's price cannot be read; 7 the customer's balance or approval does not cover it
    ///               (there is no state 6)
    /// @return recentOut what `amountIn` returns at the pool's recent price, by the reading better for the customer
    /// @return need      the least a fill must return now
    function check(uint256 id) external view returns (uint8 state, uint256 recentOut, uint256 need) {
        Order storage o = _orders[id];
        address customer = o.owner;
        if (customer == address(0) || o.epoch != epoch[customer] || o.fillsLeft == 0) return (1, 0, 0);
        if (block.timestamp > o.expiry) return (2, 0, 0);
        uint256 floor;
        try this.going(o.token, o.buy, o.amountIn) returns (uint256 a, uint256 l, uint256 f) {
            (recentOut, floor) = (a > l ? a : l, f);
        } catch {
            return (5, 0, 0);
        }
        need = floor > o.minOut ? floor : o.minOut;
        if (paused) return (3, recentOut, need);
        if (o.lastFill != 0 && block.timestamp < uint256(o.lastFill) + o.interval) return (4, recentOut, need);
        address tokenIn = o.buy ? usdg : o.token;
        if (
            IERC20Like(tokenIn).balanceOf(customer) < o.amountIn
                || IERC20Allowance(tokenIn).allowance(customer, address(this)) < o.amountIn
        ) return (7, recentOut, need);
        return (0, recentOut, need);
    }

    /// @notice What `amountIn` returns in this token's pool at its recent price, by two readings (the middle of the
    ///         last five one-minute averages, and the middle of the last six five-minute averages), and the least a
    ///         fill may return: the better of the two for the customer, less the pool's fee and MAX_DRIFT_BPS.
    ///         Reverts when the pool has no record that far back.
    /// @param buy true: `amountIn` is USDG and the answer is in the stock token; false: the other way
    function going(address token, bool buy, uint128 amountIn)
        external
        view
        returns (uint256 shortOut, uint256 longOut, uint256 floor)
    {
        return _going(token, buy, amountIn);
    }

    function _going(address token, bool buy, uint128 amountIn)
        private
        view
        returns (uint256 shortOut, uint256 longOut, uint256 floor)
    {
        address pool = poolOf[token];
        if (pool == address(0)) revert NoPool();
        (int24 tick, int24 longTick) = _ticks(pool);
        (address tokenIn, address tokenOut) = buy ? (usdg, token) : (token, usdg);
        shortOut = UniV3Math.getQuoteAtTick(tick, amountIn, tokenIn, tokenOut);
        longOut = UniV3Math.getQuoteAtTick(longTick, amountIn, tokenIn, tokenOut);
        floor = (shortOut > longOut ? shortOut : longOut) * (1_000_000 - feeOf[token]) / 1_000_000
            * (10_000 - MAX_DRIFT_BPS) / 10_000;
    }

    /// The pool's recent price as two ticks: the middle of the last five one-minute averages, and the middle of
    /// the last six five-minute averages.
    function _ticks(address pool) private view returns (int24 tick, int24 longTick) {
        // Eleven readings: every five minutes back to half an hour, then every minute for the last five.
        uint32[] memory ago = new uint32[](11);
        for (uint256 i; i < 6; ++i) ago[i] = uint32(1800 - 300 * i);
        for (uint256 i = 6; i < 11; ++i) ago[i] = uint32(60 * (10 - i));
        (int56[] memory cum,) = IV3PoolLike(pool).observe(ago);
        int24[] memory long_ = new int24[](6); // six five-minute averages; the last is the five minutes just gone
        int24[] memory short_ = new int24[](5); // that last five minutes again, as five one-minute averages
        for (uint256 i; i < 5; ++i) long_[i] = _mean(cum[i + 1] - cum[i], 300);
        long_[5] = _mean(cum[10] - cum[5], 300);
        for (uint256 i; i < 5; ++i) short_[i] = _mean(cum[i + 6] - cum[i + 5], 60);
        _sort(long_);
        _sort(short_);
        tick = short_[2];
        longTick = int24((int256(long_[2]) + int256(long_[3])) / 2);
    }

    /// The average tick over `span` seconds, rounded toward negative infinity as Uniswap does.
    function _mean(int56 delta, uint32 span) private pure returns (int24 tick) {
        tick = int24(delta / int56(uint56(span)));
        if (delta < 0 && (delta % int56(uint56(span)) != 0)) tick--;
    }

    function _sort(int24[] memory a) private pure {
        for (uint256 i = 1; i < a.length; ++i) {
            int24 x = a[i];
            uint256 j = i;
            while (j > 0 && a[j - 1] > x) {
                a[j] = a[j - 1];
                --j;
            }
            a[j] = x;
        }
    }

    // ---- the owner ----

    /// @notice Name a new operator. It can take over only after OPERATOR_DELAY, so customers can see it coming, and
    ///         only within OPERATOR_WINDOW after that, so an old offer cannot be kept in a drawer.
    function offerOperator(address operator_) external onlyOwner {
        require(operator_ != address(0), "zero address");
        pendingOperator = operator_;
        operatorAt = uint40(block.timestamp + OPERATOR_DELAY);
        emit OperatorOffered(operator_, operatorAt);
    }

    /// @notice Take the operator's power away at once: nobody can fill until a new one has waited its day. For a
    ///         key that has leaked. Taking power away needs no warning.
    function revokeOperator() external onlyOwner {
        operator = address(0);
        emit OperatorSet(address(0));
    }

    /// @notice Put the operator named by offerOperator in place, once its wait is over.
    function setOperator() external onlyOwner {
        require(pendingOperator != address(0) && block.timestamp >= operatorAt, "not yet");
        require(block.timestamp <= uint256(operatorAt) + OPERATOR_WINDOW, "offer lapsed");
        operator = pendingOperator;
        pendingOperator = address(0);
        emit OperatorSet(operator);
    }

    /// @notice Stop fills, or start them again. The operator may stop them too, but not start them.
    function setPaused(bool paused_) external {
        if (msg.sender != owner && !(paused_ && msg.sender == operator)) revert NotOwner();
        paused = paused_;
        emit Paused(paused_);
    }

    function offerOwner(address to) external onlyOwner {
        pendingOwner = to;
        emit OwnerOffered(to);
    }

    function acceptOwner() external {
        if (msg.sender != pendingOwner) revert NotOwner();
        owner = msg.sender;
        pendingOwner = address(0);
        emit OwnerSet(msg.sender);
    }

    /// @notice Take out tokens that were sent here by mistake. Nothing of a customer's rests here between
    ///         transactions, and this cannot run in the middle of a fill.
    function sweep(address token, address to, uint256 amount) external onlyOwner nonReentrant {
        _call(token, abi.encodeWithSelector(0xa9059cbb, to, amount)); // transfer
    }

    /// A token call that must succeed, for tokens that return a bool and tokens that return nothing.
    function _call(address token, bytes memory data) private {
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool))) || (ret.length == 0 && token.code.length == 0)) {
            revert TransferFailed();
        }
    }
}
