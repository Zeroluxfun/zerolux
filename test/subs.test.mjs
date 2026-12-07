// Standing orders (src/subs.js): setting one up from any credit, and running a check at once. The run path is not
// reached here (a check that cannot be paid for stops first), so nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { generatePrivateKey } from 'viem/accounts';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { createSub, changeSub } = await import('../src/subs.js');
const { sha } = await import('../src/credits.js');

const CODE = 'c'.repeat(64), ACCOUNT = await sha(CODE);
function setup({ credit = 1_000_000, agentStatus = 'live' } = {}) {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').replace(/--[^\n]*/g, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), first: async () => db.prepare(sql).get(...args) ?? null, all: async () => ({ results: db.prepare(sql).all(...args) }), run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; } });
  db.prepare(`INSERT INTO agents (id, wallet, owner, name, spec, spec_hash, price, status, created_at, v) VALUES (10, ?, ?, 'Address Report', ?, 'h10', 50000, ?, '2026-01-01T00:00:00Z', 2)`).run('0x' + '2'.repeat(40), '0x' + '3'.repeat(40), JSON.stringify({ name: 'Address Report', tools: ['read_chain'], model: 'fast' }), agentStatus);
  // Credit bought with USDG: no card anywhere, and the card is not switched on.
  if (credit) db.prepare("INSERT INTO credit_events (id, account, kind, amount, ref, meta, state, created_at) VALUES ('top:usdg:x', ?, 'topup', ?, '0xabc', '{\"via\":\"usdg\"}', 'closed', '2026-12-01T00:00:00Z')").run(ACCOUNT, credit);
  return { DB: { prepare: (sql) => stmt(sql), raw: db }, CARD_PAYER_KEY: generatePrivateKey(), RPC_URL: 'http://127.0.0.1:9' };
}
const req = (path, body, code = CODE) => new Request('https://zerolux.fun' + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-credits': code, 'cf-connecting-ip': '1.2.3.' + Math.floor(Math.random() * 200) }, body: JSON.stringify(body) });
const out = async (p) => { const res = await p; return { status: res.status, ...(await res.json()) }; };
const watch = (env) => out(createSub(req('/api/subs', { agent: 10, input: 'Is 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168 a contract? Give its name and symbol.', every: 'week', hour: 12, dow: 3, changes: true }), env));

test('a watch can be set up with credit bought from a wallet, with the card switched off', async () => {
  const env = setup(), r = await watch(env);
  assert.equal(r.ok, true); assert.equal(r.sub.changes, true); assert.equal(r.sub.status, 'on');
  assert.equal(env.DB.raw.prepare('SELECT only_changes FROM subs').get().only_changes, 1);
  const poor = setup({ credit: 0 }), p = await watch(poor); assert.equal(p.status, 402); assert.match(p.error, /from your wallet or by card/);
  assert.equal((await out(createSub(req('/api/subs', { agent: 10, input: 'x', every: 'week' }), { ...env, CARD_PAYER_KEY: '' }))).status, 503);
});

test('a check run now takes the run the schedule owes, so the timer does not run it again', async () => {
  const env = setup(), s = (await watch(env)).sub, before = env.DB.raw.prepare('SELECT next_at FROM subs').get().next_at;
  // The credit is spent before the check, so this one stops at payment: the run path is never reached here.
  env.DB.raw.prepare("INSERT INTO credit_events (id, account, kind, amount, state, created_at) VALUES ('spent', ?, 'spend', -1000000, 'closed', '2026-12-02T00:00:00Z')").run(ACCOUNT);
  const r = await out(changeSub(req('/api/subs/' + s.id, { action: 'now' }), env, s.id, null));
  assert.equal(r.ok, true); assert.equal(r.check.status, 'failed'); assert.match(r.check.error, /credit no longer covers a run/);
  const after = env.DB.raw.prepare('SELECT next_at, status, reason FROM subs').get();
  assert.ok(after.next_at > before); assert.equal(after.status, 'paused'); assert.equal(after.reason, 'credit'); // the order stops and says why
  assert.equal(env.DB.raw.prepare('SELECT id FROM deliveries').get().id, s.id + ':' + before.slice(0, 16)); // the slot the timer would have used
});

test('a check now is refused while one is under way, for a paused order, for a price watch, and past 24 a day', async () => {
  const env = setup(), s = (await watch(env)).sub, now = (e = env) => out(changeSub(req('/api/subs/' + s.id, { action: 'now' }), e, s.id, null));
  env.DB.raw.prepare("INSERT INTO deliveries (id, sub_id, account, agent_id, ticket, input, status, tries, sent, created_at) VALUES ('d1', ?, ?, 10, 't', 'x', 'pending', 0, 0, 'now')").run(s.id, ACCOUNT);
  let r = await now(); assert.equal(r.status, 409); assert.match(r.error, /already under way/);
  env.DB.raw.exec("DELETE FROM deliveries"); env.DB.raw.exec("UPDATE subs SET status = 'paused'");
  r = await now(); assert.equal(r.status, 409); assert.match(r.error, /Switch it on first/);
  env.DB.raw.exec("UPDATE subs SET status = 'on', every = 'watch'");
  r = await now(); assert.equal(r.status, 400); assert.match(r.error, /price watch/);
  env.DB.raw.exec("UPDATE subs SET every = 'week'");
  const day = new Date().toISOString().slice(0, 10);
  env.DB.raw.prepare("INSERT OR REPLACE INTO limits (k, day, n) VALUES (?, ?, 24)").run('subnow:' + ACCOUNT, day);
  r = await now(); assert.equal(r.status, 429);
  assert.equal((await out(changeSub(req('/api/subs/' + s.id, { action: 'now' }, 'd'.repeat(64)), env, s.id, null))).status, 404); // another credit code cannot run it
});

// ---- orders that act: watches on stock tokens, a line drawn as a move from today's price, and the link to sign ----
const { cleanWatch, signLink, pricesOf } = await import('../src/subs.js');
const { priceFromSqrt, WATCH_STOCKS } = await import('../src/stocks.js');
const { KNOWN } = await import('../src/act.js');
const { USDG } = await import('../src/chain.js');

test('a stock token is priced from its pool whichever side of the pool it sits on', () => {
  // A token worth 363.65 USDG, 18 decimals against 6: the pool keeps the square root of (second token per first), times 2^96.
  const sqrt = (ratio) => BigInt(Math.round(Math.sqrt(ratio) * 2 ** 48)) * 2n ** 48n;
  const low = '0x' + '1'.repeat(40), high = '0x' + 'f'.repeat(40); // below and above USDG's address
  assert.ok(BigInt(low) < BigInt(USDG) && BigInt(high) > BigInt(USDG));
  assert.ok(Math.abs(priceFromSqrt(sqrt(363.65e-12), low, 18) - 363.65) < 0.01); // token first: USDG units per token unit
  assert.ok(Math.abs(priceFromSqrt(sqrt(1 / 363.65e-12), high, 18) - 363.65) < 0.01); // USDG first: token units per USDG unit
  assert.equal(priceFromSqrt(0n, low, 18), null);
  assert.ok(WATCH_STOCKS.includes('tsla') && !WATCH_STOCKS.includes('usdg') && !WATCH_STOCKS.includes('weth'));
  assert.equal(WATCH_STOCKS.length, Object.keys(KNOWN).length - 2);
});

test('a watch takes a coin or a stock token, at a price or as a move from the price now', async () => {
  assert.deepEqual(cleanWatch({ coin: 'TSLA', when: 'below', price: 350 }), { coin: 'tsla', when: 'below', price: 350 });
  assert.deepEqual(cleanWatch({ coin: 'btc', when: 'above', price: 100000 }), { coin: 'btc', when: 'above', price: 100000 });
  assert.deepEqual(cleanWatch({ coin: 'nvda', when: 'below', pct: 5 }), { coin: 'nvda', when: 'below', pct: 5 });
  for (const bad of [{ coin: 'usdg', when: 'below', price: 1 }, { coin: 'tsla', when: 'sideways', price: 1 }, { coin: 'tsla', when: 'below', pct: 0.1 }, { coin: 'tsla', when: 'below', pct: 95 }, { coin: 'tsla', when: 'below' }, { coin: 'nope', when: 'below', price: 1 }]) assert.equal(cleanWatch(bad), null);
  // A move from here is turned into a price when the watch is made, from the stock token's price on the chain.
  const env = { ...setup(), STOCK_PRICES: async (want) => Object.fromEntries(want.map((s) => [s, 400])) };
  assert.deepEqual(await pricesOf(env, ['tsla']), { tsla: 400 });
  const dip = await out(createSub(req('/api/subs', { agent: 10, input: 'Buy 50 USDG of TSLA.', every: 'watch', watch: { coin: 'tsla', when: 'below', pct: 5 } }), env));
  assert.equal(dip.ok, true); assert.deepEqual(dip.sub.watch, { coin: 'tsla', when: 'below', price: 380, pct: 5, from: 400 });
  const up = await out(createSub(req('/api/subs', { agent: 10, input: 'Sell 1 TSLA for USDG.', every: 'watch', watch: { coin: 'tsla', when: 'above', pct: 10 } }), env));
  assert.equal(up.sub.watch.price, 440);
  assert.equal(env.DB.raw.prepare("SELECT armed FROM subs WHERE id = ?").get(dip.sub.id).armed, 0); // it waits to see the price on the near side of its line first
  // No price, no line: the watch is not made.
  const dark = await out(createSub(req('/api/subs', { agent: 10, input: 'Buy 50 USDG of TSLA.', every: 'watch', watch: { coin: 'tsla', when: 'below', pct: 5 } }), { ...env, STOCK_PRICES: async () => ({}) }));
  assert.equal(dark.status, 503); assert.match(dark.error, /no price for TSLA/);
  const none = await out(createSub(req('/api/subs', { agent: 10, input: 'x', every: 'watch', watch: { coin: 'doesnotexist', when: 'below', price: 5 } }), env));
  assert.equal(none.status, 400);
});

test('an answer that carries a transaction to sign is delivered with that link', () => {
  const id = 'ab12'.repeat(8);
  assert.equal(signLink('TSLA is 349.10. Your buy is ready to sign:\nhttps://zerolux.fun/t/' + id + '\nNothing moves until you sign.'), 'https://zerolux.fun/t/' + id);
  assert.equal(signLink('Nothing to sign today.'), null);
  assert.equal(signLink('https://zerolux.fun.evil.example/t/' + id), null); // only our own page
  assert.equal(signLink('https://zerolux.fun/t/' + id + 'ff'), null); // and only a whole id
});

test('a stock token watch fires once when the chain price crosses its line, and again only after it has gone back', async () => {
  const { subsTick } = await import('../src/subs.js');
  let price = 400;
  const env = { ...setup(), STOCK_PRICES: async (want) => Object.fromEntries(want.map((s) => [s, price])) };
  const s = (await out(createSub(req('/api/subs', { agent: 10, input: 'Buy 50 USDG of TSLA.', every: 'watch', watch: { coin: 'tsla', when: 'below', pct: 5 } }), env))).sub;
  // The credit is spent, so a firing stops at payment: the run path is never reached here.
  env.DB.raw.prepare("INSERT INTO credit_events (id, account, kind, amount, state, created_at) VALUES ('spent2', ?, 'spend', -1000000, 'closed', '2026-12-02T00:00:00Z')").run(ACCOUNT);
  const fired = () => env.DB.raw.prepare('SELECT note FROM deliveries WHERE sub_id = ?').all(s.id);
  await subsTick(env, null); assert.equal(fired().length, 0); // 400: above the line, and now it is armed
  assert.equal(env.DB.raw.prepare('SELECT armed FROM subs WHERE id = ?').get(s.id).armed, 1);
  price = 379; await subsTick(env, null);
  assert.equal(fired().length, 1);
  assert.match(fired()[0].note, /^Price watch: TSLA is below 380 US dollars\. It is 379 now, in its deepest Uniswap pool against USDG on Robinhood Chain\.$/);
  price = 370; await subsTick(env, null); assert.equal(fired().length, 1); // still below: it does not fire twice
});
