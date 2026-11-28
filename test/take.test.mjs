// The fee on the price (src/take.js): who pays it, how much, and that what the wallet contract charges for it never
// passes the share or the run's budget. The contract's own sums are repeated here as it does them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { takeOn, takeFrom, takeRateBps, takePart, takeCharged } = await import('../src/take.js');
const { budgetFor, networkCost } = await import('../src/run.js');

const env = { TAKE_FROM: '2026-12-05T00:00:00Z' }, before = { created_at: '2026-12-04T23:59:59.000Z' }, after = { created_at: '2026-12-05T00:00:00.000Z' };

test('only agents built on or after the day pay it', () => {
  assert.equal(takeOn(env, before), false); assert.equal(takeOn(env, after), true);
  assert.equal(takeOn({}, after), false); assert.equal(takeOn({ TAKE_FROM: 'soon' }, after), false); assert.equal(takeOn(env, {}), false);
  assert.equal(takeFrom(env), '2026-12-05T00:00:00.000Z'); assert.equal(takeFrom({}), null);
  assert.equal(takeRateBps(env, before, 2000), 0);
  assert.equal(takePart(1_000_000n, 0, 2000), 0n);
});

test('the share is half the wallet\'s fee rate', () => {
  assert.equal(takeRateBps(env, after, 2000), 1000);
  assert.equal(takeRateBps(env, after, 1500), 750);
  assert.equal(takeRateBps(env, after, 1000), 500);
});

test('what the wallet is charged for it is the share, never more', () => {
  for (const markup of [2000, 1500, 1000]) for (const price of [50_000, 150_000, 950_000, 1_870_000, 25_000_000, 33_333, 77_777]) {
    const rate = takeRateBps(env, after, markup), part = takePart(BigInt(price), rate, markup), charged = takeCharged(part, markup), share = Math.floor((price * rate) / 10_000);
    assert.ok(charged <= share, `${markup} ${price}: ${charged} > ${share}`);
    assert.ok(share - charged <= 2, `${markup} ${price}: short by ${share - charged}`);
  }
  assert.equal(takeCharged(takePart(1_000_000n, 1000, 2000), 2000), 99_999); // 10% of $1.00, a rounding unit short
});

test('a delivered run at any price fits the wallet contract\'s limits', () => {
  // AgentWalletV4: _open holds total = budget + budget * markup / 10_000 and needs value >= total;
  // _charge refuses cost > budget or cost + cost * markup / 10_000 > reserved.
  for (const markup of [2000n, 1500n, 1000n]) for (const price of [50_000n, 60_000n, 150_000n, 300_000n, 950_000n, 5_000_000n]) {
    const budget = budgetFor(4, price, markup), reserved = budget + (budget * markup) / 10_000n;
    const part = takePart(price, takeRateBps(env, after, Number(markup)), markup), net = BigInt(networkCost(4));
    assert.ok(budget >= net + part + 4_000n, `${markup} ${price}: no room for the model`);
    // The worst case: the model spent every unit it was allowed.
    const cost = budget; // spent + network + take, capped at budget
    assert.ok(cost + (cost * markup) / 10_000n <= reserved && reserved <= price);
    // The usual case: a cheap run. The owner keeps the price less cost, fee and share.
    const cheap = 1_329n + net + part, total = cheap + (cheap * markup) / 10_000n;
    assert.ok(total < price);
  }
});

test('an owner\'s take-home on a $1.00 run at each rate', () => {
  const kept = (markup) => { const price = 1_000_000n, m = BigInt(markup), cost = 1_329n + 25_000n + takePart(price, takeRateBps(env, after, markup), m); return Number(price - cost - (cost * m) / 10_000n); };
  assert.equal(kept(2000), 868_406); // 10% share, 20% on about 2.6 cents of cost
  assert.equal(kept(1500), 894_723);
  assert.equal(kept(1000), 921_039);
});
