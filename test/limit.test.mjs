// Limit orders that fill themselves (src/limit.js) and the signing page's own check of one (sdk/tx-check.js).
// Three promises are held here: the order's figure comes from the price the customer typed and from nothing else; the
// page refuses an order that differs from its card in any field; and the operator sends a fill only when running it
// first says the customer's price is met, asking for nearly all of what that run returned.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { encodeFunctionData, encodeEventTopics, encodeAbiParameters, parseAbi, getAddress, parseUnits } from 'viem';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { minOutFor, priceOf, orderIntent, orderWords, limitTick, limitList, outAt, FEE } = await import('../src/limit.js');
const { KNOWN, intentOf, PREPARE_DEF } = await import('../src/act.js');
const { ordersAbi } = await import('../src/chain.js');
const { checkCalls, ORDERS, cancelCall, minOutFor: pageMin } = await import('../sdk/tx-check.js');

const ME = getAddress('0x1111111111111111111111111111111111111111'), THIEF = getAddress('0x9999999999999999999999999999999999999999'), ZERO = '0x' + '0'.repeat(40);
const TSLA = KNOWN.TSLA.address, USDG = KNOWN.USDG.address, E18 = 10n ** 18n;
const ERC20 = parseAbi(['function approve(address spender, uint256 amount) returns (bool)']);

// A pool where one TSLA is `usd` dollars: what `raw` returns there, before the pool's fee.
const quote = (usd) => (token, buy, raw) => { const p = parseUnits(String(usd), 6), out = buy ? (raw * E18) / p : (raw * p) / E18; return [out, out, 0n]; };
function setup({ usd = 360 } = {}) {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').replace(/--[^\n]*/g, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), first: async () => db.prepare(sql).get(...args) ?? null, all: async () => ({ results: db.prepare(sql).all(...args) }), run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; } });
  // The chain, as the operator sees it: orders by number, a price, and what was sent.
  const world = { usd, recent: null, paused: false, orders: new Map(), state: new Map(), sims: 0, sent: [], fail: false, noSim: false, logs: [], lag: new Set() };
  const order = (id) => world.orders.get(id) || { owner: ZERO, expiry: 0, interval: 0, fillsLeft: 0, buy: false, token: ZERO, lastFill: 0, epoch: 0, amountIn: 0n, minOut: 0n };
  const out = (o, p) => quote(p)(o.token, o.buy, o.amountIn)[0];
  const net = (x, sym) => (x * (1_000_000n - BigInt(FEE[sym]))) / 1_000_000n;
  const chain = {
    going: async (token, buy, raw) => quote(world.recent ?? world.usd)(token, buy, raw),
    spot: async () => world.usd,
    filled: async (id) => world.logs.filter((l) => l.id === id),
    nextId: async () => world.orders.size + 1,
    orders: async (ids) => ids.map((id) => (world.lag.has(id) ? null : order(id))),
    look: async (ids, syms) => ({ nextId: world.orders.size + 1, paused: world.paused, spot: Object.fromEntries(syms.map((s) => [s, world.usd])),
      orders: new Map(ids.map((id) => { const o = order(id); return [id, { order: o, state: world.state.get(id) ?? (o.owner === ZERO || !o.fillsLeft ? 1 : 0), recentOut: o.owner === ZERO ? 0n : out(o, world.recent ?? world.usd), need: o.minOut }]; })) }),
    simulate: async (id) => { world.sims++; const o = order(id), got = net(out(o, world.usd), 'TSLA'); return world.noSim || got < o.minOut ? null : got; },
    fill: async (id, min) => {
      world.sent.push({ id, min });
      if (world.fail) return { ok: false, stage: 'revert' };
      const o = order(id), got = net(out(o, world.usd), 'TSLA'); o.fillsLeft--; o.lastFill = 1;
      const topics = encodeEventTopics({ abi: ordersAbi, eventName: 'Filled', args: { id: BigInt(id), customer: o.owner } });
      return { ok: true, hash: '0x' + world.sent.length.toString(16).padStart(64, 'a'), logs: [{ address: ORDERS, topics, data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint16' }], [o.amountIn, got, o.fillsLeft]) }] };
    },
  };
  const place = ({ buy = true, amount = 50_000_000n, price = '345', fills = 1, interval = 0, owner = ME } = {}) => {
    const id = world.orders.size + 1;
    world.orders.set(id, { owner, expiry: 4_000_000_000, interval, fillsLeft: fills, buy, token: TSLA, lastFill: 0, epoch: 0, amountIn: amount, minOut: minOutFor(buy, amount, parseUnits(price, 6)) });
    return id;
  };
  return { env: { DB: { prepare: (sql) => stmt(sql), raw: db }, ORDERS, ORDERS_CHAIN: chain }, world, place, row: (id) => db.prepare('SELECT * FROM limit_orders WHERE id = ?').get(id) };
}

test('the order\'s figure is worked out from the customer\'s price, rounded so a fill is never worse than it', () => {
  const min = minOutFor(true, 50_000_000n, 345_000_000n); // $50 of TSLA at $345
  assert.equal(min, (50_000_000n * E18 + 344_999_999n) / 345_000_000n);
  assert.ok(priceOf(true, 50_000_000n, min) <= 345_000_000n); // what a fill at the least works out to: $345 or lower
  assert.equal(minOutFor(false, 2n * E18, 350_000_000n), 700_000_000n); // selling 2 at $350: at least 700 USDG
  assert.ok(priceOf(false, 3n, minOutFor(false, 3n, 350_000_001n)) >= 0n);
  for (const [amt, p] of [[1_000_001n, 333_333_333n], [7_777_777n, 1_234_567n], [123_456_789_012n, 999_999_999n]]) {
    assert.ok(priceOf(true, amt, minOutFor(true, amt, p)) <= p, 'a buy never pays more than its price');
    const sold = (amt * E18) / 1_000_000n; assert.ok(minOutFor(false, sold, p) * E18 >= sold * p, 'a sale never returns less than its price');
  }
  assert.equal(pageMin(true, 50_000_000n, 345_000_000n), min); // the page works out the same figure by itself
});

test('an order is checked before it is kept, and says where the market is', async () => {
  const { env } = setup({ usd: 360 });
  const ok = await orderIntent(env, { from_token: 'USDG', to_token: 'tsla', amount: '50', limit_price: '345' });
  assert.equal(ok.intent.side, 'buy'); assert.equal(ok.intent.raw, '50000000'); assert.equal(ok.intent.min_out_raw, String(minOutFor(true, 50_000_000n, 345_000_000n)));
  assert.equal(ok.intent.fills, 1); assert.equal(ok.intent.days, 30); assert.equal(ok.intent.orders, ORDERS); assert.equal(ok.reached, false); assert.equal(Number(ok.market), 360);
  assert.match(orderWords(ok.intent), /^buy TSLA with 50 USDG at \$345 or lower, good for 30 days$/);
  const sell = await orderIntent(env, { from_token: 'TSLA', to_token: 'USDG', amount: '2', limit_price: '$375.50', times: 3, every_hours: 24 });
  assert.equal(sell.intent.side, 'sell'); assert.equal(sell.intent.min_out_raw, '751000000'); assert.equal(sell.intent.interval, 86400); assert.equal(sell.intent.days, 14);
  // At the market or better only: a buy priced far above the market is a swap, not an order (the contract would refuse it too).
  assert.match((await orderIntent(env, { from_token: 'USDG', to_token: 'TSLA', amount: '50', limit_price: '400' })).error, /wrong side of the market/);
  assert.equal((await orderIntent(env, { from_token: 'USDG', to_token: 'TSLA', amount: '50', limit_price: '362' })).reached, true); // would fill at once, pool fee and all
  const bad = async (a) => (await orderIntent(env, { from_token: 'USDG', to_token: 'TSLA', amount: '50', limit_price: '345', ...a })).error;
  assert.match(await bad({ to_token: 'DOGE' }), /stock tokens are/); assert.match(await bad({ amount: '4.99' }), /at least 5 USDG/); assert.match(await bad({ amount: '1,5' }), /amount/); assert.match(await bad({ limit_price: '3,45' }), /limit_price/);
  assert.equal((await orderIntent(env, { from_token: 'USDG', to_token: 'TSLA', amount: '1,500', limit_price: '345' })).intent.raw, '1500000000'); // a comma only as thousands
  assert.match(await bad({ amount: '999999999999999', limit_price: '0.000001' }), /too large/); assert.match(await bad({ amount: '-5' }), /amount/);
  assert.match(await bad({ limit_price: 'cheap' }), /limit_price/); assert.match(await bad({ times: 2, good_for_days: 30 }), /1 to 14/); assert.match(await bad({ times: 20, every_hours: 24 }), /takes longer/);
  assert.match(await bad({ good_for_days: 91 }), /1 to 90/); assert.match(await bad({ times: 61 }), /times/);
  assert.match((await orderIntent({ ...env, ORDERS: '' }, { from_token: 'USDG', to_token: 'TSLA', amount: '50', limit_price: '345' })).error, /not switched on/);
  // The agent's tool reaches it by kind, and is told about it.
  assert.equal((await intentOf(env, { kind: 'order', from_token: 'USDG', to_token: 'TSLA', amount: '50', limit_price: '345' })).intent.kind, 'order');
  assert.ok(PREPARE_DEF.function.parameters.properties.kind.enum.includes('order')); assert.match(PREPARE_DEF.function.description, /limit order/);
});

// The card and the calls for "buy $50 of TSLA at $345 or lower", built the way the server builds them.
async function written(over = {}) {
  const { env } = setup(), { intent: card } = await orderIntent(env, { from_token: 'USDG', to_token: 'TSLA', amount: '50', limit_price: '345', ...(over.args || {}) });
  const now = Date.now(), a = { token: TSLA, buy: true, amountIn: 50_000_000n, minOut: BigInt(card.min_out_raw), fills: card.fills, interval: card.interval, expiry: Math.floor(now / 1000) + card.days * 86400, spender: ORDERS, approve: 50_000_000n * BigInt(card.fills), to: ORDERS, ...over };
  const calls = [{ to: USDG, data: encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [a.spender, a.approve] }), value: '0' },
    { to: a.to, data: encodeFunctionData({ abi: ordersAbi, functionName: 'place', args: [a.token, a.buy, a.amountIn, a.minOut, a.fills, a.interval, a.expiry] }), value: a.value || '0' }];
  return { card, built: { ok: true, calls, effects: { kind: 'order', approval: { raw: String(over.shown ?? a.approve) } } }, now };
}
const verdict = async (over) => { const { card, built, now } = await written(over); return checkCalls(card, built, ME, now); };

test('the page accepts the order the server builds, and refuses one that differs from its card in any field', async () => {
  const v = await verdict();
  assert.deepEqual(v.problems, []); assert.equal(v.shows.pay, '50 USDG'); assert.match(v.shows.min, /^0\.1449\d* TSLA$/); assert.equal(v.shows.approve, '50 USDG');
  assert.equal((await verdict({ args: { times: 3, every_hours: 24 } })).ok, true); // three fills: the approval covers all three
  const no = async (over, re) => { const r = await verdict(over); assert.equal(r.ok, false, Object.keys(over).join()); assert.match(r.problems.join(' '), re); };
  // The one that matters most: a card that shows $345 over an order written at a worse price.
  await no({ minOut: minOutFor(true, 50_000_000n, 400_000_000n) }, /price is not the price the card shows/);
  await no({ minOut: 1n }, /price is not the price/);
  await no({ spender: THIEF }, /someone other than the orders contract/);
  await no({ to: THIEF }, /does not go to the orders contract/);
  await no({ amountIn: 500_000_000n }, /pays a different amount/);
  await no({ buy: false }, /sells, and the card says it buys/);
  await no({ token: KNOWN.NVDA.address }, /different token/);
  await no({ fills: 9 }, /different number of times/);
  await no({ interval: 3600 }, /different time between fills/);
  await no({ expiry: Math.floor(Date.now() / 1000) + 89 * 86400 }, /lasts a different time/);
  await no({ approve: 49_000_000n }, /does not cover the order/);
  await no({ approve: 900_000_000n, shown: 50_000_000n }, /different amount than the page shows/);
  await no({ value: '1' }, /also send ETH/);
  // A card whose own figures disagree, or that names another contract, is refused whatever the calls say.
  const { card, built, now } = await written();
  assert.equal(checkCalls({ ...card, min_out_raw: '1' }, built, ME, now).ok, false);
  assert.equal(checkCalls({ ...card, orders: THIEF }, built, ME, now).ok, false);
  assert.equal(checkCalls({ ...card, price: '500' }, built, ME, now).ok, false);
  assert.equal(checkCalls(card, { ...built, calls: [built.calls[1]] }, ME, now).ok, true); // already approved: the order alone
  assert.equal(cancelCall(7).to, ORDERS);
});

test('an order waits for its price, then fills once, asking for nearly all of what running it returned', async () => {
  const { env, world, place, row } = setup({ usd: 360 }), id = place();
  assert.equal((await limitTick(env)).taken, 1); assert.equal(row(id).state, 'open'); assert.equal(row(id).owner, ME.toLowerCase());
  await limitTick(env); await limitTick(env);
  assert.equal(world.sims, 0); assert.equal(world.sent.length, 0); // the market is at $360: nothing is run, nothing is sent
  world.usd = 330;
  const r = await limitTick(env);
  assert.equal(r.filled, 1); assert.equal(world.sent.length, 1);
  const would = (((50_000_000n * E18) / 330_000_000n) * (1_000_000n - 3000n)) / 1_000_000n;
  assert.equal(world.sent[0].min, (would * 9950n) / 10_000n); assert.ok(world.sent[0].min > BigInt(row(id).min_out)); // its own floor, above the customer's
  assert.equal(row(id).state, 'filled'); assert.equal(row(id).fills_left, 0);
  const f = env.DB.raw.prepare('SELECT * FROM limit_fills').get(); assert.equal(f.order_id, id); assert.equal(f.paid, '50000000'); assert.equal(f.received, String(would));
  await limitTick(env); assert.equal(world.sent.length, 1); // and never again
  const list = await (await limitList(new Request('https://zerolux.fun/api/limit-orders?wallet=' + ME), env, new URL('https://zerolux.fun/api/limit-orders?wallet=' + ME))).json();
  assert.equal(list.orders[0].state, 'filled'); assert.equal(list.orders[0].filled.length, 1); assert.ok(Number(list.orders[0].filled[0].price) <= 345); assert.ok(Number(list.orders[0].price) <= 345);
});

test('the operator holds back when the price has only just moved, when the run fails, and after a failed send', async () => {
  // A sale at $350 with the pool at $356 now but $366 a moment ago: the price is there, but it has just dropped. Wait.
  const a = setup({ usd: 356 }), sale = a.place({ buy: false, amount: 2n * E18, price: '350' });
  a.world.recent = 366; await limitTick(a.env); await limitTick(a.env);
  assert.equal(a.world.sent.length, 0); assert.equal(a.row(sale).note, 'moving');
  a.world.recent = 356.5; await limitTick(a.env); // it held: now it fills
  assert.equal(a.world.sent.length, 1); assert.equal(a.row(sale).state, 'filled');
  // The price is there by the pool's figure, but running the fill says it would not go through: nothing is sent.
  const b = setup({ usd: 343 }), id = b.place(); b.world.noSim = true;
  await limitTick(b.env); await limitTick(b.env);
  assert.equal(b.world.sent.length, 0); assert.equal(b.row(id).note, 'thin'); assert.equal(b.row(id).state, 'open');
  // A send that fails is not tried again straight away, and never with a lower floor.
  assert.equal(b.world.sims, 1); // and the run itself is not repeated every minute
  b.world.noSim = false; b.world.fail = true;
  const t0 = Date.now() + 3_600_000; await limitTick(b.env, t0);
  assert.equal(b.world.sent.length, 1); assert.equal(b.row(id).tries, 2); assert.equal(b.row(id).note, 'failed');
  await limitTick(b.env, t0 + 60_000); assert.equal(b.world.sent.length, 1); // a minute on: still waiting
  b.world.fail = false; await limitTick(b.env, t0 + 250_000);
  assert.equal(b.world.sent.length, 2); assert.equal(b.world.sent[1].min, b.world.sent[0].min); assert.equal(b.world.sent[0].min, BigInt(b.row(id).min_out)); assert.equal(b.row(id).state, 'filled'); // never under the customer's figure
  // Fills stopped by the owner: nothing is sent.
  const c = setup({ usd: 343 }), p = c.place(); c.world.paused = true; await limitTick(c.env); await limitTick(c.env);
  assert.equal(c.world.sent.length, 0); assert.equal(c.row(p).note, 'paused');
});

test('the chain is the record: ended, lapsed and unfunded orders are seen, small ones are never filled, repeats wait their turn', async () => {
  const { env, world, place, row } = setup({ usd: 343 });
  const gone = place(), lapsed = place(), poor = place(), small = place({ amount: 500_000n }), many = place({ fills: 3, interval: 3600 });
  world.usd = 360; await limitTick(env); // taken in while the market is above every price
  assert.equal(row(small).state, 'small'); assert.equal(row(many).fills, 3);
  world.orders.delete(gone); world.orders.set(gone, { owner: ZERO, fillsLeft: 0, amountIn: 0n, minOut: 0n, buy: false, token: ZERO, expiry: 0, interval: 0, lastFill: 0, epoch: 0 }); // cancelled by its owner
  world.state.set(lapsed, 2); world.state.set(poor, 7);
  world.usd = 343; const t0 = Date.now(); await limitTick(env, t0);
  assert.equal(row(gone).state, 'cancelled'); assert.equal(row(lapsed).state, 'lapsed'); assert.equal(row(poor).note, 'funds'); assert.equal(row(poor).state, 'open');
  assert.equal(row(poor).not_before, Math.floor(t0 / 1000) + 900); // looked at again in a quarter of an hour, not every minute
  assert.deepEqual(world.sent.map((s) => s.id), [many]); // only the one that can fill; the small one is never sent
  assert.equal(row(many).state, 'open'); assert.equal(row(many).fills_left, 2);
  assert.ok(row(many).not_before >= Math.floor(t0 / 1000) + 3600 + 30); // its next fill is after the gap, and not on the dot
  await limitTick(env, t0 + 3_000_000); assert.equal(world.sent.length, 1); // 50 minutes on: not yet
  await limitTick(env, t0 + 4_300_000); assert.equal(world.sent.length, 2); assert.equal(row(many).fills_left, 1);
  // A fill this Worker sent but never saw confirmed: the chain's count is taken as the truth.
  world.orders.get(many).fillsLeft = 0; world.logs.push({ id: many, tx: '0x' + 'cd'.repeat(32), paid: 50_000_000n, received: 145n * 10n ** 15n });
  await limitTick(env, t0 + 9_000_000);
  assert.equal(row(many).state, 'filled'); assert.equal(row(many).fills_left, 0);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM limit_fills WHERE order_id = ?').get(many).n, 3); // and its record is read back from the chain
  assert.equal(outAt({ buy: 1, amount_in: '50000000' }, 0, 3000), 0n);
  // A parked order ended on the chain is seen to be ended at the next look, not when its turn would have come.
  const again = place({ fills: 3, interval: 86400 }); world.usd = 343; let u = t0 + 10_000_000; await limitTick(env, u); await limitTick(env, (u += 60_000));
  assert.equal(row(again).fills_left, 2); assert.ok(row(again).not_before > u / 1000 + 80_000);
  world.orders.set(again, { owner: ZERO, fillsLeft: 0, amountIn: 0n, minOut: 0n, buy: false, token: ZERO, expiry: 0, interval: 0, lastFill: 0, epoch: 0 });
  await limitTick(env, (u += 60_000)); assert.equal(row(again).state, 'cancelled');
});

test('the operator cannot be starved or run up by orders written straight to the contract', async () => {
  // 230 unfunded orders written before a real one: the real one is still looked at and filled.
  const { env, world, place, row } = setup({ usd: 360 });
  for (let i = 0; i < 230; i++) { const id = place({ owner: getAddress('0x' + (i + 1000).toString(16).padStart(40, '0')) }); world.state.set(id, 7); }
  const real = place();
  let t = Date.now(); for (let i = 0; i < 6; i++) await limitTick(env, (t += 60_000)); // 50 are taken in at a time
  assert.equal(row(real).state, 'open');
  world.usd = 343; await limitTick(env, (t += 60_000)); await limitTick(env, (t += 60_000));
  assert.equal(row(real).state, 'filled'); assert.equal(world.sent.length, 1);
  // An order outside what the site writes is listed, says why, and is never sent: 1000 fills, or a wallet's 21st open order.
  const b = setup({ usd: 343 }), huge = b.place({ fills: 1000, interval: 3600 });
  for (let i = 0; i < 21; i++) b.place({ owner: THIEF, price: '300' });
  await limitTick(b.env); await limitTick(b.env);
  assert.equal(b.row(huge).state, 'outside'); assert.equal(b.world.sent.length, 0);
  assert.equal(b.env.DB.raw.prepare("SELECT COUNT(*) AS n FROM limit_orders WHERE state = 'over'").get().n, 1);
  // Many orders whose price is there but whose run fails: at most ten runs a look, and none again the next minute.
  const c = setup({ usd: 343 }); for (let i = 0; i < 40; i++) c.place({ owner: getAddress('0x' + (i + 5000).toString(16).padStart(40, '0')) });
  c.world.noSim = true; let u = Date.now(); await limitTick(c.env, u); await limitTick(c.env, (u += 60_000));
  assert.equal(c.world.sims, 10); await limitTick(c.env, (u += 60_000)); assert.equal(c.world.sims, 20);
  // One wallet gets at most two fills a look, however many of its orders are due.
  const d = setup({ usd: 343 }); for (let i = 0; i < 6; i++) d.place();
  let w = Date.now(); await limitTick(d.env, w); await limitTick(d.env, (w += 60_000));
  assert.equal(d.world.sent.length, 2);
});

test('an order just written is never skipped because one node was a block behind', async () => {
  const { env, world, place, row } = setup({ usd: 360 }), id = place();
  world.lag.add(id); // the count says it exists; the node asked for it has not seen it yet
  const t = Date.now(); await limitTick(env, t); assert.equal(row(id), undefined);
  world.lag.delete(id); await limitTick(env, t + 60_000);
  assert.equal(row(id).state, 'open');
  // Orders written and ended at once do not hold up the ones behind them: they are passed over in the same look.
  for (let i = 0; i < 10; i++) world.orders.set(world.orders.size + 1, { owner: ZERO, fillsLeft: 0, amountIn: 0n, minOut: 0n, buy: false, token: ZERO, expiry: 0, interval: 0, lastFill: 0, epoch: 0 });
  const next = place(); await limitTick(env, t + 120_000);
  assert.equal(row(next).state, 'open');
});

test('the page keeps its own list of tokens and binds every figure it prints', async () => {
  const { card, built, now } = await written();
  const bad = (c, re) => { const v = checkCalls(c, built, ME, now); assert.equal(v.ok, false); assert.match(v.problems.join(' '), re); };
  // A card that says TSLA over NVDA's address (with calls for NVDA), or the right address under another name.
  bad({ ...card, token: { ...card.token, address: KNOWN.NVDA.address }, to_token: { ...card.to_token, address: KNOWN.NVDA.address } }, /does not know, or names it wrongly/);
  bad({ ...card, token: { ...card.token, symbol: 'NVDA' } }, /names it wrongly/);
  bad({ ...card, token: { ...card.token, decimals: 24 }, to_token: { ...card.to_token, decimals: 24 } }, /names it wrongly/); // decimals that would shrink every figure shown
  bad({ ...card, from_token: { ...card.from_token, symbol: 'USDC' } }, /names it wrongly/);
  bad({ ...card, amount: '5' }, /amount the card shows/); bad({ ...card, min_out: '14' }, /least the card shows/);
  for (const fills of ['1', '0x1', true, [1], 1.5]) bad({ ...card, fills }, /do not make an order/);
});
