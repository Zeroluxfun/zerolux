// Keeping stolen cards out (src/credits.js): the daily limits on card credit and the rule that card credit cannot
// pay a newly built agent. Stand-ins only: no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { generatePrivateKey } from 'viem/accounts';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { cardGuard, tooNewForCard, youngAgentRoom, CARD_DAY_ACCOUNT, CARD_DAY_ALL, NEW_AGENT_DAYS, YOUNG_AGENT_DAYS, YOUNG_AGENT_DAY } = await import('../src/credits.js');

function database() {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args) => ({ bind: (...a) => stmt(sql, a), async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; }, async first() { return db.prepare(sql).get(...args) ?? null; }, async all() { return { results: db.prepare(sql).all(...args) }; } });
  return { raw: db, prepare: (sql) => stmt(sql, []) };
}
const env = () => ({ DB: database(), STRIPE_KEY: 'sk_test_x', CARD_PAYER_KEY: generatePrivateKey(), RPC_URL: 'http://127.0.0.1:9/rpc' });
const A = 'a'.repeat(64), B = 'b'.repeat(64);
let n = 0;
const bought = (e, account, usd, o = {}) => e.DB.raw.prepare("INSERT INTO credit_events (id, account, kind, amount, created_at) VALUES (?, ?, 'topup', ?, ?)").run((o.tempo ? 'top:tempo:0x' : 'top:cs_live_') + (++n), account, usd * 1_000_000, o.at || new Date().toISOString());
const days = (d) => new Date(Date.now() - d * 86_400_000).toISOString();

test('the limits are the published ones', () => { assert.equal(CARD_DAY_ACCOUNT, 25_000_000); assert.equal(CARD_DAY_ALL, 50_000_000); assert.equal(NEW_AGENT_DAYS, 3); assert.equal(YOUNG_AGENT_DAYS, 30); assert.equal(YOUNG_AGENT_DAY, 10_000_000); });

test('an account buys at most $25 of card credit in a day', async () => {
  const e = env();
  assert.equal(await cardGuard(e, A, 10_000_000), null); bought(e, A, 10);
  assert.equal(await cardGuard(e, A, 10_000_000), null); bought(e, A, 10);
  const no = await cardGuard(e, A, 10_000_000);
  assert.equal(no.status, 429); assert.match((await no.json()).error, /\$25\.00 of credit by card in a day/);
  assert.equal(await cardGuard(e, A, 5_000_000), null); // $5 more still fits
  assert.equal(await cardGuard(e, B, 25_000_000), null); // another account has its own allowance
});

test('yesterday\'s purchases and Tempo purchases do not count against it', async () => {
  const e = env();
  bought(e, A, 25, { at: days(1.2) }); bought(e, A, 25, { tempo: true });
  assert.equal(await cardGuard(e, A, 25_000_000), null);
});

test('checkouts opened and never paid cannot be stacked up', async () => {
  const e = env();
  assert.equal(await cardGuard(e, A, 25_000_000), null);
  assert.equal(await cardGuard(e, A, 25_000_000), null); // one abandoned checkout does not lock the buyer out
  assert.equal((await cardGuard(e, A, 25_000_000)).status, 429); // but a third open one is refused
});

test('all accounts together stop at the day\'s limit', async () => {
  const e = env();
  for (let i = 0; i < 2; i++) bought(e, String(i).repeat(64), 25);
  const no = await cardGuard(e, A, 5_000_000);
  assert.equal(no.status, 503); assert.match((await no.json()).error, /paused for today/);
});

test('card credit cannot pay an agent built in the last three days', async () => {
  const e = env(); bought(e, A, 10);
  assert.equal(await tooNewForCard(e, A, { id: 41, created_at: days(0.01) }), true);
  assert.equal(await tooNewForCard(e, A, { id: 41, created_at: days(2.9) }), true);
  assert.equal(await tooNewForCard(e, A, { id: 12, created_at: days(3.1) }), false);
  assert.equal(await tooNewForCard(e, A, { id: 12 }), true); // an agent with no build date is treated as new
});

test('an account that never bought by card is not held to that rule', async () => {
  const e = env(); bought(e, B, 10, { tempo: true });
  assert.equal(await tooNewForCard(e, B, { id: 41, created_at: days(0.01) }), false);
  bought(e, B, 5); // once it has bought by card, all of its credit is
  assert.equal(await tooNewForCard(e, B, { id: 41, created_at: days(0.01) }), true);
});

test('a young agent takes at most $10 a day from card accounts, however many accounts pay it', async () => {
  const e = env(), young = { id: 41, created_at: days(5) };
  bought(e, A, 25); bought(e, B, 25);
  for (const who of [A, B, A, B, A]) assert.equal(await youngAgentRoom(e, who, young, 2_000_000), true); // $10 in all
  assert.equal(await youngAgentRoom(e, A, young, 2_000_000), false);
  assert.equal(await youngAgentRoom(e, B, young, 50_000), false); // a second account does not get round it
  assert.equal(await youngAgentRoom(e, A, { id: 42, created_at: days(5) }, 2_000_000), true); // another agent has its own room
});

test('an agent past 30 days, or an account that never bought by card, is not limited', async () => {
  const e = env(), C = 'c'.repeat(64);
  bought(e, A, 25); bought(e, C, 25, { tempo: true });
  for (let i = 0; i < 8; i++) assert.equal(await youngAgentRoom(e, A, { id: 7, created_at: days(31) }, 2_000_000), true);
  for (let i = 0; i < 8; i++) assert.equal(await youngAgentRoom(e, C, { id: 41, created_at: days(5) }, 2_000_000), true);
});
