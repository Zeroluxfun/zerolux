// Limit orders that fill themselves: an order a customer writes once, from their own wallet, that Zero Lux fills when
// the market reaches their price, whether or not they are there.
//
// The order lives in a contract on Robinhood Chain (contracts/src/ZeroLuxOrders.sol, at env.ORDERS). The customer
// approves that contract for what the order pays and writes the order with `place`: the token, the amount each fill
// pays, and the least each fill may return. That last figure IS their price, and it is worked out here from the price
// they typed and from nothing else: never from the pool, never from what the market is doing. Their money stays in
// their wallet until a fill, and a fill sends what it buys straight back to that wallet.
//
// This Worker is the operator: once a minute it looks at every open order and fills the ones whose price has come.
// The contract treats it as untrusted. Whatever this Worker does, or whoever holds its key, a fill can never return
// less than the customer's own figure, can never pay anyone but the customer, and can never take more than the order
// says. What this Worker adds on top is care the contract cannot check: it runs the fill first and sends it only when
// it would go through, it asks for nearly all of what that run returned so nothing can be taken in between, and it
// waits when the pool's price has just moved against the customer. It also guards its own gas: it fills only orders
// the site itself would write, and only so many a day for one wallet and in all.
//
// What it is not: there are no stop orders. A stop needs a price reading the customer can rely on, and no reading
// taken from these pools is safe against someone moving the pool for a moment. So the one promise is the customer's
// own price, which needs no reading at all.
//
//   POST /api/limit-orders            {side, token, amount, price, times?, every_hours?, days?} -> a link to sign it
//   GET  /api/limit-orders?wallet=0x  -> that wallet's orders and their fills
//   POST /api/limit-orders/sync       -> take in orders written since the last look (the page calls it after signing)
import { getAddress, isAddress, parseUnits, formatUnits, encodeFunctionData, decodeFunctionResult, decodeEventLog, parseAbi } from 'viem';
import { reader, signer, operatorAddress, ordersAbi } from './chain.js';
import { KNOWN, ROUTER, ROUTER_ABI } from './tokens.js';
import { priceFromSqrt } from './stocks.js';
import { json, allow, clientKey, readJson } from './line.js';

// The fee tier of the one pool the contract uses for each stock token (fixed when the contract was made).
export const FEE = { AAPL: 3000, COIN: 500, GME: 10000, GOOGL: 500, MSFT: 3000, MSTR: 10000, NVDA: 500, PLTR: 3000, QQQ: 500, SPCX: 3000, SPY: 500, TSLA: 3000 };
export const MIN_FILL = 5_000_000n; // a fill is worth at least 5 USDG at the customer's price: each one costs the operator gas
export const MAX_TIMES = 60, DAYS_ONE = 90, DAYS_MANY = 14, DEFAULT_DAYS = 30;
const SLACK_BPS = 300n; // the contract takes a price at most this far on the wrong side of the market
const IMPACT_BPS = 100n; // an order that would move its pool more than this is refused: it would never fill near its price
const KEEP_BPS = 9950n; // a fill is sent asking for this much of what running it just returned
const MOVED_BPS = 9950n; // and not at all while the pool's price now is worse for the customer than its recent price by more than this
const PER_TICK = 5, RUNS_PER_TICK = 10, PER_OWNER_TICK = 2, MAX_DUE = 150, MAX_PARKED = 50, PER_WALLET = 20, KEEP_DAYS = 7;
const PER_OWNER_DAY = 30, PER_DAY = 2000, FREE_A_DAY = 3, HARD_DAY = 4000; // fills sent in a day, for one wallet and in all; and how many a wallet gets whatever the total, up to a ceiling nothing passes
const PARK_S = 900, MAX_BACKOFF_S = 900;
const FROM_BLOCK = 132_744_862n; // the block the orders contract was made in
const BATCH = 60_000; // bytes of calls in one bundled read
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address spender, uint256 amount) returns (bool)']);
const SLOT = parseAbi(['function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)']);
const NOTES = {
  funds: 'Waiting: the wallet does not hold what a fill pays, or the approval no longer covers it.',
  paused: 'Waiting: fills are stopped for now.',
  price: 'Waiting: the pool\'s price could not be read.',
  moving: 'Waiting: the pool\'s price has just moved against you. It fills once the price holds.',
  thin: 'Waiting: the price is there, but the pool cannot pay your price for this size right now.',
  failed: 'The last try did not go through. It is tried again.',
  small: 'Not filled: each fill is worth under 5 USDG.',
  outside: 'Not filled: it asks for more fills than Zero Lux takes on (' + MAX_TIMES + ').',
  over: 'Not filled: this wallet already had ' + PER_WALLET + ' open orders when it was written. End it and write it again once one has closed.',
  busy: 'Waiting: Zero Lux has sent as many fills as it sends in a day, for this wallet or in all. It is tried again as the day rolls on.',
};
const symOf = (address) => Object.keys(FEE).find((s) => KNOWN[s].address.toLowerCase() === String(address).toLowerCase()) || null;
const netOf = (out, fee) => (out * (1_000_000n - BigInt(fee))) / 1_000_000n;
const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');

// The least a fill may return, from the customer's price (USDG's smallest units for one whole token). Rounded up, so
// the price a fill works out to is never worse than the one written.
export function minOutFor(buy, amountRaw, priceRaw, decimals = 18) {
  const n = buy ? amountRaw * 10n ** BigInt(decimals) : amountRaw * priceRaw, d = buy ? priceRaw : 10n ** BigInt(decimals);
  return (n + d - 1n) / d;
}
// The price an order's two figures work out to, in USDG's smallest units for one whole token.
export const priceOf = (buy, amountRaw, outRaw, decimals = 18) => (outRaw > 0n && amountRaw > 0n ? (buy ? (amountRaw * 10n ** BigInt(decimals)) / outRaw : (outRaw * 10n ** BigInt(decimals)) / amountRaw) : 0n);
const dollars = (raw) => { const n = Number(formatUnits(raw, 6)); return '$' + (n >= 100 ? n.toFixed(2) : String(Number(n.toPrecision(5)))); };

// ---- writing an order ----

// The order, checked, as it is kept: {intent} or {error}. args: from_token, to_token, amount, limit_price, times, every_hours, good_for_days.
export async function orderIntent(env, args) {
  if (!env.ORDERS) return { error: 'Limit orders are not switched on here.' };
  const up = (v) => String(v ?? '').trim().toUpperCase().replace(/^\$/, ''), a = up(args.from_token), b = up(args.to_token);
  const buy = a === 'USDG' && Object.hasOwn(FEE, b), sell = b === 'USDG' && Object.hasOwn(FEE, a);
  if (!buy && !sell) return { error: 'A limit order buys a stock token with USDG (from_token "USDG") or sells one for USDG (to_token "USDG"). The stock tokens are ' + Object.keys(FEE).join(', ') + '.' };
  const sym = buy ? b : a, t = KNOWN[sym], pays = buy ? KNOWN.USDG : t;
  // A comma is taken only as a thousands separator ("1,500"); "1,5" is refused, never read as 15.
  const plain = (v) => { const x = String(v ?? '').trim().replace(/^\$/, ''); return /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(x) ? x.replace(/,/g, '') : x; };
  const amt = plain(args.amount), [, frac = ''] = amt.split('.');
  if (!/^\d{1,15}(\.\d{1,18})?$/.test(amt) || frac.length > pays.decimals) return { error: 'amount must be a plain number above zero: ' + (buy ? 'the USDG each fill pays.' : 'how many ' + sym + ' each fill sells.') };
  const raw = parseUnits(amt, pays.decimals);
  const p = plain(args.limit_price);
  if (!/^\d{1,9}(\.\d{1,6})?$/.test(p) || !(parseUnits(p, 6) > 0n)) return { error: 'limit_price must be the customer\'s price in US dollars for one ' + sym + ', such as "345" or "345.50".' };
  const priceRaw = parseUnits(p, 6), times = args.times == null ? 1 : Number(args.times);
  if (!Number.isInteger(times) || times < 1 || times > MAX_TIMES) return { error: 'times must be a whole number from 1 to ' + MAX_TIMES + '.' };
  const every = times > 1 ? Number(args.every_hours ?? 24) : 0;
  if (times > 1 && (!Number.isInteger(every) || every < 1 || every > 168)) return { error: 'every_hours must be a whole number of hours from 1 to 168.' };
  const most = times > 1 ? DAYS_MANY : DAYS_ONE, days = args.good_for_days == null ? Math.min(DEFAULT_DAYS, most) : Number(args.good_for_days);
  if (!Number.isInteger(days) || days < 1 || days > most) return { error: 'good_for_days must be a whole number from 1 to ' + most + (times > 1 ? ' for an order that fills more than once: its one price would go stale, so it is written again after that.' : '.') };
  if (times > 1 && every * (times - 1) >= days * 24) return { error: 'Filling ' + times + ' times, ' + every + ' hours apart, takes longer than the ' + days + ' days the order lasts. Use fewer fills, a shorter gap, or more days (at most ' + DAYS_MANY + ').' };
  if (raw <= 0n || raw >= 2n ** 128n) return { error: 'amount must be above zero.' };
  const min = minOutFor(buy, raw, priceRaw, t.decimals);
  if (min <= 0n || min >= 2n ** 128n) return { error: 'Those figures are too large to be an order.' };
  if ((buy ? raw : min) < MIN_FILL) return { error: 'Each fill has to be worth at least 5 USDG.' };
  // Where the market is now, to say whether the order waits or fills at once. It is never used to set the order's figure.
  let market = null, reached = null;
  try {
    const [shortOut, longOut] = await chain(env).going(t.address, buy, raw);
    const best = shortOut > longOut ? shortOut : longOut;
    if (min * 10_000n < best * (10_000n - SLACK_BPS)) return { error: 'That price is more than 3% on the wrong side of the market, which is about ' + dollars(priceOf(buy, raw, best, t.decimals)) + ' now. A limit order sets a price at the market or better (' + (buy ? 'lower for a buy' : 'higher for a sale') + '). To trade at the market now, use kind "swap".' };
    market = formatUnits(priceOf(buy, raw, best, t.decimals), 6); reached = netOf(best, FEE[sym]) >= min;
  } catch { return { error: 'The pool\'s recent price could not be read just now, so the order was not prepared. Try again in a moment.' }; }
  const show = (s) => ({ symbol: s, name: KNOWN[s].name, address: KNOWN[s].address, decimals: KNOWN[s].decimals, known: true, native: false });
  return {
    intent: { kind: 'order', side: buy ? 'buy' : 'sell', token: show(sym), from_token: show(buy ? 'USDG' : sym), to_token: show(buy ? sym : 'USDG'), amount: formatUnits(raw, pays.decimals), raw: String(raw), price: formatUnits(priceRaw, 6), min_out: formatUnits(min, buy ? t.decimals : 6), min_out_raw: String(min), fills: times, interval: every * 3600, days, orders: getAddress(env.ORDERS) },
    warnings: [], market, reached,
  };
}

// What an order is, in a line.
export const orderWords = (i) => (i.side === 'buy' ? 'buy ' + i.token.symbol + ' with ' + i.amount + ' USDG at $' + i.price + ' or lower' : 'sell ' + i.amount + ' ' + i.token.symbol + ' at $' + i.price + ' or higher')
  + (i.fills > 1 ? ', up to ' + i.fills + ' times, ' + i.interval / 3600 + ' hours apart' : '') + ', good for ' + i.days + ' day' + (i.days === 1 ? '' : 's');

const why = (r) => String(r?.error?.shortMessage || r?.error?.message || r?.error || 'it would fail').replace(/https?:\/\/\S+/g, '').slice(0, 160);
const wire = (c) => ({ to: c.to, data: c.data, value: '0', what: c.what });

// The calls that write the order from one wallet, run on the chain as that wallet. {ok, calls, effects, gas_eth} or {ok: false, error}.
export async function buildOrder(env, intent, from, now = Date.now()) {
  if (!env.ORDERS || getAddress(env.ORDERS) !== intent.orders) return { ok: false, error: 'This order was prepared for a contract that is no longer the one in use. Ask for a fresh one.' };
  const c = reader(env), ch = chain(env), who = getAddress(from), O = intent.orders, buy = intent.side === 'buy', t = intent.token, tin = intent.from_token, tout = intent.to_token;
  const raw = BigInt(intent.raw), min = BigInt(intent.min_out_raw), fills = BigInt(intent.fills), fee = FEE[t.symbol];
  const fmt = (n, k) => formatUnits(n, k.decimals) + ' ' + k.symbol;
  const read = await c.multicall({ allowFailure: true, contracts: [
    { address: tin.address, abi: ERC20, functionName: 'balanceOf', args: [who] }, { address: tin.address, abi: ERC20, functionName: 'allowance', args: [who, O] },
    { address: O, abi: ordersAbi, functionName: 'going', args: [t.address, buy, raw] }, { address: O, abi: ordersAbi, functionName: 'paused' },
  ] });
  if (read.some((r) => r.status !== 'success')) return { ok: false, error: read[2].status !== 'success' ? 'The pool\'s recent price cannot be read just now. Try again in a moment.' : 'The chain did not answer just now. Try again in a moment.' };
  const [have, allowed, [shortOut, longOut], paused] = read.map((r) => r.result), best = shortOut > longOut ? shortOut : longOut;
  if (paused) return { ok: false, error: 'Fills are stopped for now, so new orders are not being written. Try again later.' };
  if (have < raw) return { ok: false, error: 'This wallet holds ' + fmt(have, tin) + ', which is less than the ' + fmt(raw, tin) + ' one fill pays.' };
  if (min * 10_000n < best * (10_000n - SLACK_BPS)) return { ok: false, error: 'The market has moved: your price is now more than 3% on the wrong side of it (about ' + dollars(priceOf(buy, raw, best, t.decimals)) + '). A plain swap would do better.' };
  // This wallet's other open orders that pay with the same token: the approval has to cover them too, or writing this one would starve them.
  // (Orders written a moment ago are taken in first, so none is left out of the sum. approve replaces, it does not add.)
  let mine;
  try {
    await takeIn(env, ch, await ch.nextId(), now);
    mine = (await env.DB.prepare("SELECT amount_in, fills_left FROM limit_orders WHERE owner = ? AND state = 'open' AND buy = ? AND (buy = 1 OR symbol = ?)").bind(who.toLowerCase(), buy ? 1 : 0, t.symbol).all()).results;
  } catch { return { ok: false, error: 'Your other open orders could not be read just now, so the approval could not be worked out. Try again in a moment.' }; }
  const held = (await env.DB.prepare("SELECT COUNT(*) AS n FROM limit_orders WHERE owner = ? AND state = 'open'").bind(who.toLowerCase()).first().catch(() => null))?.n;
  if (held == null) return { ok: false, error: 'Your other open orders could not be read just now. Try again in a moment.' };
  if (held >= PER_WALLET) return { ok: false, error: 'This wallet already has ' + PER_WALLET + ' open orders, the most Zero Lux fills for one wallet. End one first.' };
  const others = mine.reduce((s, o) => s + BigInt(o.amount_in) * BigInt(o.fills_left), 0n), needed = others + raw * fills;
  const approve = allowed >= needed ? null : { to: tin.address, data: encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [O, needed] }), what: 'Let the orders contract take up to ' + fmt(needed, tin) + ' from this wallet, only to fill ' + (others > 0n ? 'this order and your other open orders' : 'this order') };
  const most = intent.fills > 1 ? DAYS_MANY : DAYS_ONE, expiry = Math.floor(now / 1000) + intent.days * 86_400 - (intent.days >= most ? 3600 : 0);
  const place = { to: O, data: encodeFunctionData({ abi: ordersAbi, functionName: 'place', args: [t.address, buy, raw, min, intent.fills, intent.interval, expiry] }), what: 'Write the order: ' + orderWords(intent) };
  const calls = [...(approve ? [approve] : []), place];
  const sim = await c.simulateCalls({ account: who, calls: calls.map((x) => ({ to: x.to, data: x.data })) });
  const bad = sim.results.find((r) => r.status !== 'success');
  if (bad) return { ok: false, error: 'The chain says this order could not be written from this wallet: ' + why(bad) };
  // How much the order itself would move its pool: the same trade, run as this wallet through the same pool.
  let out = null;
  try {
    const swap = encodeFunctionData({ abi: ROUTER_ABI, functionName: 'exactInputSingle', args: [{ tokenIn: tin.address, tokenOut: tout.address, fee, recipient: who, amountIn: raw, amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }] });
    const s = await c.simulateCalls({ account: who, calls: [{ to: tin.address, data: encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [ROUTER, raw] }) }, { to: ROUTER, data: swap }] });
    if (s.results[1]?.status === 'success') out = decodeFunctionResult({ abi: ROUTER_ABI, functionName: 'exactInputSingle', data: s.results[1].data });
  } catch {}
  if (out === null) return { ok: false, error: 'The pool could not be tried for this size just now. Try again in a moment.' };
  // Against the pool's price this moment, so a market that has just moved is not mistaken for a pool too small.
  const spot = await ch.spot(t.symbol).catch(() => null), fair = outAt({ buy, amount_in: String(raw) }, spot, fee);
  if (!(fair > 0n)) return { ok: false, error: 'The pool\'s price could not be read just now. Try again in a moment.' };
  if (out * 10_000n < fair * (10_000n - IMPACT_BPS)) return { ok: false, error: 'One fill of ' + fmt(raw, tin) + ' is more than this token\'s pool can trade near its price, so the order would sit unfilled. Make each fill smaller and let it fill more than once.' };
  const gas = sim.results.reduce((s, r) => s + r.gasUsed, 0n), gasPrice = await c.getGasPrice().catch(() => 0n);
  return {
    ok: true, calls: calls.map(wire),
    effects: {
      kind: 'order', side: intent.side, pay: { ...tin, amount: formatUnits(raw, tin.decimals), raw: String(raw) }, get: { ...tout, min: formatUnits(min, tout.decimals), min_raw: String(min) },
      price: intent.price, fills: intent.fills, interval: intent.interval, expiry, orders: O,
      approval: approve ? { raw: String(needed), amount: formatUnits(needed, tin.decimals), others: formatUnits(others, tin.decimals) } : null,
      market: formatUnits(priceOf(buy, raw, best, t.decimals), 6), reached: out >= min,
    },
    gas: String(gas), gas_eth: formatUnits(gas * gasPrice, 18),
  };
}

// An order the customer writes themselves, with no agent: kept like any prepared transaction and signed at /t/<id>.
export async function limitNew(request, env) {
  if (!env.ORDERS) return json({ error: 'Limit orders are not switched on.' }, 503);
  const body = await readJson(request);
  if (!body) return json({ error: 'Send JSON: {"side": "buy"|"sell", "token", "amount", "price", "times"?, "every_hours"?, "days"?}.' }, 400);
  if (!(await allow(env, 'limitnew:' + clientKey(request), 60))) return json({ error: 'That is enough new orders from this network today.' }, 429);
  const side = String(body.side || '').toLowerCase(), token = String(body.token || '');
  if (side !== 'buy' && side !== 'sell') return json({ error: 'side is "buy" or "sell".' }, 400);
  let r;
  try { r = await orderIntent(env, { from_token: side === 'buy' ? 'USDG' : token, to_token: side === 'buy' ? token : 'USDG', amount: body.amount, limit_price: body.price, times: body.times, every_hours: body.every_hours, good_for_days: body.days }); }
  catch { return json({ error: 'The chain did not answer just now. Try again in a moment.' }, 503); }
  if (r.error) return json({ error: r.error }, 400);
  const id = hex(16), now = new Date();
  await env.DB.prepare('INSERT INTO tx_intents (id, run_id, agent_id, intent, warnings, created_at, expires_at) VALUES (?, NULL, NULL, ?, ?, ?, ?)')
    .bind(id, JSON.stringify(r.intent), '[]', now.toISOString(), new Date(now.getTime() + KEEP_DAYS * 86_400_000).toISOString()).run();
  return json({ ok: true, id, url: 'https://zerolux.fun/t/' + id, order: r.intent, market: r.market, reached: r.reached });
}

// ---- the operator: one look a minute ----

const pools = new Map(); // symbol -> its pool, read from the contract once
function onChain(env) {
  const c = reader(env), O = env.ORDERS, call = (functionName, args = []) => ({ address: O, abi: ordersAbi, functionName, args });
  return {
    // Everything one look needs, in one bundled read: where the count of orders stands, whether fills are stopped, each
    // open order as the chain has it and whether it could fill, and each traded token's price in its pool now.
    async look(ids, syms) {
      const need = syms.filter((s) => !pools.has(s));
      if (need.length) (await c.multicall({ allowFailure: true, batchSize: BATCH, contracts: need.map((s) => call('poolOf', [KNOWN[s].address])) })).forEach((r, i) => { if (r.status === 'success' && !/^0x0{40}$/i.test(r.result)) pools.set(need[i], r.result); });
      const priced = syms.filter((s) => pools.has(s));
      const r = await c.multicall({ allowFailure: true, batchSize: BATCH, contracts: [call('nextId'), call('paused'), ...ids.flatMap((id) => [call('orderOf', [BigInt(id)]), call('check', [BigInt(id)])]), ...priced.map((s) => ({ address: pools.get(s), abi: SLOT, functionName: 'slot0' }))] });
      if (r[0].status !== 'success' || r[1].status !== 'success') return null;
      const orders = new Map(), spot = {};
      ids.forEach((id, i) => { const o = r[2 + 2 * i], k = r[3 + 2 * i]; if (o.status === 'success' && k.status === 'success') orders.set(Number(id), { order: o.result, state: Number(k.result[0]), recentOut: k.result[1], need: k.result[2] }); });
      priced.forEach((s, i) => { const q = r[2 + 2 * ids.length + i]; const p = q.status === 'success' ? priceFromSqrt(q.result[0], KNOWN[s].address, KNOWN[s].decimals) : null; if (p) spot[s] = p; });
      return { nextId: Number(r[0].result), paused: r[1].result, orders, spot };
    },
    async nextId() { return Number(await c.readContract(call('nextId'))); },
    going(token, buy, raw) { return c.readContract(call('going', [token, buy, raw])); },
    // One token's price in its pool this moment, in US dollars.
    async spot(sym) {
      if (!pools.has(sym)) { const p = await c.readContract(call('poolOf', [KNOWN[sym].address])); if (!/^0x0{40}$/i.test(p)) pools.set(sym, p); }
      const q = await c.readContract({ address: pools.get(sym), abi: SLOT, functionName: 'slot0' });
      return priceFromSqrt(q[0], KNOWN[sym].address, KNOWN[sym].decimals);
    },
    // The fills the chain has on record for one order: for a fill that was sent and never seen to land.
    async filled(id, ageSecs) {
      // From a little before the order was written: this chain makes about ten blocks a second.
      const tip = await c.getBlockNumber(), back = BigInt(Math.ceil((Number(ageSecs) || 0) * 12) + 20_000), from = tip > FROM_BLOCK + back ? tip - back : FROM_BLOCK;
      const find = (fromBlock) => c.getContractEvents({ address: O, abi: ordersAbi, eventName: 'Filled', args: { id: BigInt(id) }, fromBlock, toBlock: 'latest' });
      let logs = await find(from);
      if (!logs.length && from > FROM_BLOCK) logs = await find(FROM_BLOCK); // the guess at where to start was too late
      return logs.map((l) => ({ tx: l.transactionHash, paid: l.args.paid, received: l.args.received }));
    },
    // Orders by number, with the count of orders read in the same call: a number the answering node has not yet counted
    // comes back null (not answered), never blank, so an order just written cannot be mistaken for one already ended.
    async orders(ids) {
      const r = await c.multicall({ allowFailure: true, batchSize: BATCH, contracts: [call('nextId'), ...ids.map((id) => call('orderOf', [BigInt(id)]))] });
      const counted = r[0].status === 'success' ? Number(r[0].result) : 0;
      return ids.map((id, i) => (id < counted && r[i + 1].status === 'success' ? r[i + 1].result : null));
    },
    // The fill, run and not sent, as the operator: what it would return to the customer, or null when it would not go through.
    // (undefined when the node, not the contract, failed: that is no verdict on the order.)
    async simulate(id) {
      try { return (await c.simulateContract({ account: operatorAddress(env), ...call('fill', [BigInt(id), 1n]) })).result; }
      catch (e) { return e?.walk?.((x) => x?.name === 'ContractFunctionRevertedError' || x?.name === 'ExecutionRevertedError') ? null : undefined; }
    },
    fill(id, min) { return signer(env).send({ to: O, abi: 'orders', functionName: 'fill', args: [BigInt(id), min] }); },
  };
}
const chain = (env) => env.ORDERS_CHAIN || onChain(env); // (tests bring their own)

// Orders written since the last look, taken into the record. The chain numbers them in order, so none can be missed.
// An order the site itself would not write (too many fills, too small, a wallet with too many open) is kept on the
// list so its owner can see why, and is never filled: the operator's gas is not there to be spent by whoever asks.
async function takeIn(env, ch, nextId, now = Date.now()) {
  const from = Number((await env.DB.prepare("SELECT v FROM settings WHERE k = 'limit:next'").first())?.v || 1);
  if (!(nextId > from)) return 0;
  const ids = []; for (let i = from; i < nextId && ids.length < 50; i++) ids.push(i);
  const got = await ch.orders(ids), t = new Date(now).toISOString();
  let upTo = from, n = 0;
  for (const [i, o] of got.entries()) {
    if (!o) break; // the chain did not answer for this one: it is read again next time
    // (The chain answers for an order only when the same read counts it as written, so a blank one here was written
    // and ended before it was seen: it is passed over. One the answering node has not caught up on comes back null, above.)
    upTo = ids[i] + 1;
    if (/^0x0{40}$/i.test(o.owner)) continue;
    const sym = symOf(o.token);
    if (!sym || !o.fillsLeft) continue;
    const owner = o.owner.toLowerCase(), held = (await env.DB.prepare("SELECT COUNT(*) AS n FROM limit_orders WHERE owner = ? AND state = 'open'").bind(owner).first()).n;
    const state = (o.buy ? o.amountIn : o.minOut) < MIN_FILL ? 'small' : o.fillsLeft > MAX_TIMES ? 'outside' : held >= PER_WALLET ? 'over' : 'open';
    await env.DB.prepare('INSERT OR IGNORE INTO limit_orders (id, owner, symbol, buy, amount_in, min_out, fills, fills_left, every_s, expiry, state, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(ids[i], owner, sym, o.buy ? 1 : 0, String(o.amountIn), String(o.minOut), o.fillsLeft, o.fillsLeft, o.interval, o.expiry, state, state === 'open' ? null : state, t, t).run();
    n++;
  }
  if (upTo > from) await env.DB.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES ('limit:next', ?)").bind(String(upTo)).run();
  return n;
}

// What a fill of this order would return at a price, before the order moves the pool: for telling whether its price has come.
export function outAt(o, usd, fee) {
  if (!(usd > 0)) return 0n;
  const amt = Number(o.amount_in), x = o.buy ? (amt / 1e6 / usd) * 1e18 : (amt / 1e18) * usd * 1e6;
  return Number.isFinite(x) ? netOf(BigInt(Math.floor(x)), fee) : 0n;
}

export async function limitTick(env, now = Date.now()) {
  if (!env.ORDERS) return { off: true };
  const db = env.DB, ch = chain(env), secs = Math.floor(now / 1000), t = new Date(now).toISOString();
  // The orders to look at. First the ones that are due (open, not parked): when there are more than one look can
  // take, each look starts where the last stopped. Then a turning slice of the parked ones, only to see whether they
  // were ended on the chain. So orders that cannot fill (a wallet with no money) never crowd out the ones that can,
  // and within a look the first order tried is picked afresh each time.
  const slice = async (where, key, max, ...args) => {
    const after = Number((await db.prepare('SELECT v FROM settings WHERE k = ?').bind(key).first())?.v || 0);
    let rows = (await db.prepare("SELECT * FROM limit_orders WHERE state = 'open' AND " + where + ' AND id > ? ORDER BY id LIMIT ?').bind(...args, after, max).all()).results;
    if (rows.length < max && after > 0) rows = rows.concat((await db.prepare("SELECT * FROM limit_orders WHERE state = 'open' AND " + where + ' AND id <= ? ORDER BY id LIMIT ?').bind(...args, after, max - rows.length).all()).results);
    const mark = rows.length >= max ? String(rows[rows.length - 1].id) : '0';
    if (mark !== String(after)) await db.prepare('INSERT OR REPLACE INTO settings (k, v) VALUES (?, ?)').bind(key, mark).run();
    return rows;
  };
  let open = await slice('(not_before IS NULL OR not_before <= ?)', 'limit:at', MAX_DUE, secs);
  if (open.length > 1) { const k = Math.floor(Math.random() * open.length); open = open.slice(k).concat(open.slice(0, k)); }
  open = open.concat(await slice('not_before > ?', 'limit:parked', MAX_PARKED, secs));
  const kept = new Map((await db.prepare("SELECT f.order_id AS id, COUNT(*) AS n FROM limit_fills f JOIN limit_orders o ON o.id = f.order_id WHERE o.state = 'open' GROUP BY f.order_id").all()).results.map((r) => [r.id, r.n]));
  const seen = await ch.look(open.map((o) => o.id), [...new Set(open.map((o) => o.symbol))]);
  if (!seen) return { ok: false };
  const taken = await takeIn(env, ch, seen.nextId, now);
  // What has been sent in the last day, in all and for each wallet: the operator's gas has a daily limit.
  const day = (await db.prepare('SELECT o.owner AS owner, COUNT(*) AS n FROM limit_fills f JOIN limit_orders o ON o.id = f.order_id WHERE f.at > ? GROUP BY o.owner').bind(new Date(now - 86_400_000).toISOString()).all()).results;
  const perDay = new Map(day.map((r) => [r.owner, r.n])), perTick = new Map();
  let spent = day.reduce((x, r) => x + r.n, 0);
  const set = (id, fields) => { const k = Object.keys(fields); return db.prepare('UPDATE limit_orders SET ' + k.map((x) => x + ' = ?').join(', ') + ', updated_at = ? WHERE id = ?').bind(...k.map((x) => fields[x]), t, id).run(); };
  let sent = 0, runs = 0, filled = 0;
  for (const o of open) {
    const s = seen.orders.get(o.id);
    if (!s) continue;
    const left = Number(s.order.fillsLeft), gone = /^0x0{40}$/i.test(s.order.owner);
    // The chain is the record. A fill this Worker sent but never saw confirmed shows up here as a lower count.
    const sync = !gone && left < o.fills_left ? { fills_left: left, last_fill: Number(s.order.lastFill) } : {};
    // A fill that was never written down is read back from the chain: when the order closes, and otherwise every quarter of an hour until it is found.
    if (!gone && (kept.get(o.id) || 0) < o.fills - left && (s.state === 1 || sync.fills_left != null || Math.floor(secs / 60) % 15 === o.id % 15)) {
      const logs = await ch.filled(o.id, secs - Math.floor(Date.parse(o.created_at) / 1000)).catch(() => []);
      for (const f of logs) await db.prepare('INSERT OR IGNORE INTO limit_fills (order_id, tx, paid, received, at) VALUES (?, ?, ?, ?, ?)').bind(o.id, f.tx, String(f.paid), String(f.received), t).run();
    }
    if (s.state === 1) { await set(o.id, { ...sync, state: !gone && left === 0 ? 'filled' : 'cancelled', note: null }); continue; }
    if (s.state === 2) { await set(o.id, { ...sync, state: 'lapsed', note: null }); continue; }
    const wait = (note, more = {}) => (note !== o.note || sync.fills_left != null || Object.keys(more).length ? set(o.id, { ...sync, note, ...more }) : null);
    if (o.not_before && secs < o.not_before) { if (sync.fills_left != null) await set(o.id, sync); continue; } // parked: only seen to still exist
    // A wallet that does not cover its order is tried again in a quarter of an hour, not every minute.
    if (s.state === 7) { await wait('funds', { not_before: secs + PARK_S }); continue; }
    if (s.state === 3 || seen.paused) { await wait('paused'); continue; }
    if (s.state === 5) { await wait('price'); continue; }
    if (s.state !== 0) { await wait(null); continue; } // between two fills of an order that repeats
    const fee = FEE[o.symbol], min = BigInt(o.min_out), recent = netOf(s.recentOut, fee), nowOut = outAt(o, seen.spot[o.symbol], fee);
    // Has its price come? By the pool's price now or its recent price, with a hair of room; the run below is what decides.
    if ((nowOut > recent ? nowOut : recent) * 1000n < min * 997n) { await wait(null, o.tries ? { tries: 0 } : {}); continue; }
    if (!(nowOut > 0n)) { await wait('price'); continue; }
    // The pool's price now is worse for the customer than its recent price: it has just moved, or been moved. Wait for it to hold.
    if (nowOut * 10_000n < recent * MOVED_BPS) { await wait('moving'); continue; }
    if (o.tries && o.last_try && secs < o.last_try + Math.min(60 * 2 ** o.tries, MAX_BACKOFF_S)) continue;
    // (A wallet's first few fills of the day are sent even when the day's total is used up, so no one can use it up for everyone.)
    const mine = perDay.get(o.owner) || 0;
    if (mine >= PER_OWNER_DAY || spent >= HARD_DAY || (spent >= PER_DAY && mine >= FREE_A_DAY)) { await wait('busy'); continue; }
    if (sent >= PER_TICK || runs >= RUNS_PER_TICK || (perTick.get(o.owner) || 0) >= PER_OWNER_TICK) continue;
    runs++;
    const would = await ch.simulate(o.id);
    // The price is there by the pool's figure, but running the fill says it would not pay the customer's figure for
    // this size. It is run again later, not every minute.
    if (would === undefined) continue; // the node did not answer: no verdict, and no mark against the order
    if (would === null || would < min) { await wait(nowOut >= min ? 'thin' : null, { tries: o.tries + 1, last_try: secs }); continue; }
    sent++; spent++; perTick.set(o.owner, (perTick.get(o.owner) || 0) + 1); perDay.set(o.owner, (perDay.get(o.owner) || 0) + 1);
    // Its own floor for this fill: nearly all of what the run returned, and never under the customer's figure.
    const ask = (would * KEEP_BPS) / 10_000n;
    const r = await ch.fill(o.id, ask > min ? ask : min);
    // Only the contract refusing it counts as a failed try. A fault of our own (the node, the gas) is simply tried again.
    if (!r?.ok) { await set(o.id, r?.stage === 'revert' ? { tries: o.tries + 1, last_try: secs, note: 'failed' } : { last_try: secs, note: 'failed' }); continue; }
    let ev = null;
    for (const l of r.logs || []) { if (String(l.address).toLowerCase() !== String(env.ORDERS).toLowerCase()) continue; try { const d = decodeEventLog({ abi: ordersAbi, topics: l.topics, data: l.data }); if (d.eventName === 'Filled') ev = d.args; } catch {} }
    const remain = ev ? Number(ev.fillsLeft) : Math.max(0, o.fills_left - 1);
    await db.prepare('INSERT OR IGNORE INTO limit_fills (order_id, tx, paid, received, at) VALUES (?, ?, ?, ?, ?)').bind(o.id, r.hash, String(ev?.paid ?? o.amount_in), String(ev?.received ?? would), t).run();
    // An order that repeats is next tried a few minutes after it may fill, never on the dot, so its timing cannot be waited for.
    await set(o.id, { fills_left: remain, last_fill: secs, state: remain === 0 ? 'filled' : 'open', note: null, tries: 0, last_try: secs, not_before: remain === 0 ? null : secs + o.every_s + 30 + Math.floor(Math.random() * 600) });
    filled++;
  }
  return { ok: true, open: open.length, taken, runs, sent, filled };
}

// ---- reading ----

const view = (o, fills) => {
  const buy = !!o.buy, t = KNOWN[o.symbol], amt = BigInt(o.amount_in), min = BigInt(o.min_out);
  return {
    id: o.id, owner: getAddress(o.owner), side: buy ? 'buy' : 'sell', symbol: o.symbol, name: t.name, token: t.address,
    pays: { symbol: buy ? 'USDG' : o.symbol, amount: formatUnits(amt, buy ? 6 : t.decimals) }, gets: { symbol: buy ? o.symbol : 'USDG', at_least: formatUnits(min, buy ? t.decimals : 6) },
    price: formatUnits(priceOf(buy, amt, min, t.decimals), 6), fills: o.fills, fills_left: o.fills_left, every_hours: o.every_s / 3600, expires_at: new Date(o.expiry * 1000).toISOString(),
    state: o.state, note: o.note ? NOTES[o.note] || null : null, created_at: o.created_at,
    filled: fills.filter((f) => f.order_id === o.id).map((f) => ({ tx: f.tx, paid: formatUnits(BigInt(f.paid), buy ? 6 : t.decimals), received: formatUnits(BigInt(f.received), buy ? t.decimals : 6), price: formatUnits(priceOf(buy, BigInt(f.paid), BigInt(f.received), t.decimals), 6), at: f.at })),
  };
};

export async function limitList(request, env, url) {
  if (!env.ORDERS) return json({ error: 'Limit orders are not switched on.' }, 503);
  const w = String(url.searchParams.get('wallet') || '');
  if (!isAddress(w, { strict: false })) return json({ error: 'Give ?wallet= the address whose orders you want.' }, 400);
  if (!(await allow(env, 'limitlist:' + clientKey(request), 3000))) return json({ error: 'Too many requests.' }, 429);
  const rows = (await env.DB.prepare('SELECT * FROM limit_orders WHERE owner = ? ORDER BY id DESC LIMIT 60').bind(w.toLowerCase()).all()).results;
  const fills = rows.length ? (await env.DB.prepare('SELECT f.* FROM limit_fills f JOIN limit_orders o ON o.id = f.order_id WHERE o.owner = ? ORDER BY f.id DESC LIMIT 300').bind(w.toLowerCase()).all()).results : [];
  return json({ contract: getAddress(env.ORDERS), chain_id: 4663, orders: rows.map((o) => view(o, fills)) });
}

// The page calls this once the wallet has written an order, so it is on the list at once and not a minute later.
export async function limitSync(request, env) {
  if (!env.ORDERS) return json({ error: 'Limit orders are not switched on.' }, 503);
  if (!(await allow(env, 'limitsync:' + clientKey(request), 300))) return json({ error: 'Too many requests.' }, 429);
  // (Once every few seconds is enough, whoever asks.)
  const last = Number((await env.DB.prepare("SELECT v FROM settings WHERE k = 'limit:synced'").first())?.v || 0);
  if (Date.now() - last < 4000) return json({ ok: true, taken: 0 });
  await env.DB.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES ('limit:synced', ?)").bind(String(Date.now())).run();
  try { const ch = chain(env); return json({ ok: true, taken: await takeIn(env, ch, await ch.nextId()) }); }
  catch { return json({ error: 'The chain did not answer just now.' }, 503); }
}
