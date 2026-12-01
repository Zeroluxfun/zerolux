// Follow-ups (src/follow.js): who may follow a run up, what the agent is shown, and what the reply and the run path do
// with it. The database holds the real schema; nothing touches a network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { followToken, threadFor, followOf, compose, FOLLOW_MS } = await import('../src/follow.js');
const { withReview } = await import('../src/reviews.js');
const { hire } = await import('../src/run.js');

function database() {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args) => ({ bind: (...a) => stmt(sql, a), async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; }, async first() { return db.prepare(sql).get(...args) ?? null; }, async all() { return { results: db.prepare(sql).all(...args) }; } });
  return { raw: db, prepare: (sql) => stmt(sql, []) };
}
const KEY = '0x' + '5'.repeat(64), OWNER = '0x' + 'a'.repeat(40), BUYER = '0x' + 'b'.repeat(40);
const id = (c) => '0x' + c.repeat(64);
const ago = (ms) => new Date(Date.now() - ms).toISOString();
function world() {
  const env = { DB: database(), OPERATOR_KEY: KEY };
  const agent = (n) => env.DB.raw.prepare("INSERT INTO agents (id, name, spec, spec_hash, owner, wallet, price, status, created_at) VALUES (?, ?, '{}', ?, ?, ?, 50000, 'live', ?)").run(n, 'Agent ' + n, 'h' + n, OWNER, '0x' + String(n).repeat(40).slice(0, 40), ago(9e8));
  const run = (rid, o = {}) => { const r = { agent_id: 7, payer: BUYER, status: 'billed', asked: 'Audit this vault.', output: 'Two findings: one high, one low.', follows: null, parent: null, finished_at: ago(60_000), ...o };
    env.DB.raw.prepare("INSERT INTO runs (id, agent_id, payer, nonce, paid, budget, valid_before, from_block, status, bucket, created_at, asked, output, follows, parent, finished_at) VALUES (?, ?, ?, ?, 50000, 30000, 0, 0, ?, 'spend:new', ?, ?, ?, ?, ?, ?)").run(rid, r.agent_id, r.payer, rid, r.status, ago(120_000), r.asked, r.output, r.follows, r.parent, r.finished_at); };
  agent(7); agent(8);
  return { env, run };
}
const A7 = { id: 7 };

test('the follow-up code belongs to one run, and only its holder gets the conversation', async () => {
  const { env, run } = world(); run(id('1'));
  const token = await followToken(env, id('1'));
  assert.match(token, /^[0-9a-f]{40}$/); assert.notEqual(token, await followToken(env, id('2')));
  const t = await threadFor(env, A7, id('1'), token);
  assert.equal(t.follows, id('1')); assert.match(t.before, /The customer asked:\nAudit this vault\.\n\nYou answered:\nTwo findings: one high, one low\.\n\nThe customer's new request:\n$/);
  assert.equal((await threadFor(env, A7, id('1').toUpperCase().replace('0X', '0x'), token)).follows, id('1')); // the id in any case
  for (const [after, code, why] of [[id('1'), 'f'.repeat(40), /Only whoever received/], [id('1'), 'short', /needs "after"/], ['nonsense', token, /needs "after"/], [id('9'), await followToken(env, id('9')), /no run with that id/]]) assert.match((await threadFor(env, A7, after, code)).error, why);
  assert.match((await threadFor(env, { id: 8 }, id('1'), token)).error, /another agent/);
});

test('only a delivered answer that is still kept can be followed up', async () => {
  const { env, run } = world();
  run(id('1'), { status: 'failed', output: null }); run(id('2'), { output: null, asked: null, finished_at: ago(FOLLOW_MS + 60_000) }); run(id('3'), { parent: id('1') }); run(id('4'), { asked: null }); run(id('5'), { finished_at: ago(FOLLOW_MS + 60_000) }); // a day old, not yet cleared
  for (const c of ['1', '2', '4', '5']) assert.match((await threadFor(env, A7, id(c), await followToken(env, id(c)))).error, /no longer kept/);
  assert.match((await threadFor(env, A7, id('3'), await followToken(env, id('3')))).error, /no run with that id/); // one agent's hire of another is not a customer's run
  for (const c of ['1', '2', '3', '4']) assert.equal(await followOf(env, await env.DB.prepare('SELECT * FROM runs WHERE id = ?').bind(id(c)).first()), null);
});

test('the agent is shown the last two exchanges, oldest first, each cut to a length', async () => {
  const { env, run } = world();
  run(id('1'), { asked: 'First question', output: 'First answer' }); run(id('2'), { asked: 'Second question', output: 'Second answer', follows: id('1') }); run(id('3'), { asked: 'Third question', output: 'x'.repeat(9000), follows: id('2') });
  const t = await threadFor(env, A7, id('3'), await followToken(env, id('3')));
  assert.ok(!t.before.includes('First question')); assert.ok(t.before.indexOf('Second question') < t.before.indexOf('Third question'));
  assert.ok(t.before.includes('x'.repeat(5000) + ' [the rest is cut]')); assert.ok(!t.before.includes('x'.repeat(5001)));
  assert.ok(t.before.length < 12_000);
  assert.equal(compose([{ asked: 'a', output: 'b' }]).split('The customer asked:').length, 2);
  // A file named in the earlier request is not carried into the new one.
  const mark = '[attached file zl:' + 'a'.repeat(32) + ']';
  assert.ok(!compose([{ asked: 'Read this.\n' + mark, output: 'Done. ' + mark }]).includes('attached file'));
});

test('the reply to a delivered run carries the code, for a day', async () => {
  const { env, run } = world(); run(id('1'));
  const reply = (rid) => new Response(JSON.stringify({ output: 'Two findings.', run: rid }), { status: 200, headers: { 'content-type': 'application/json' } });
  const d = await (await withReview(env, reply(id('1')))).json();
  assert.equal(d.follow.token, await followToken(env, id('1'))); assert.ok(Date.parse(d.follow.until) > Date.now() + FOLLOW_MS - 120_000); assert.ok(d.review.token); // the review code is still there
  run(id('2'), { asked: null }); assert.equal((await (await withReview(env, reply(id('2')))).json()).follow, undefined); // a run from before requests were kept
  assert.equal((await withReview(env, new Response('{"error":"x"}', { status: 409 }))).status, 409);
});

test('a follow-up that cannot be one is refused before any payment, and says nothing was charged', async () => {
  const { env, run } = world(); run(id('1'));
  const agent = { id: 7, spec: '{}', wallet: '0x' + '7'.repeat(40), v: 4, status: 'live', price: 50000 };
  const ask = (body) => hire(new Request('https://zerolux.fun/a/7/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), env, {}, agent);
  for (const body of [{ input: 'Shorter please', after: id('1'), follow: 'f'.repeat(40) }, { input: 'Shorter please', after: id('1') }, { input: 'Shorter please', follow: await followToken(env, id('1')) }]) {
    const res = await ask(body); assert.equal(res.status, 400); assert.match((await res.json()).error, /Nothing was charged\.$/);
  }
});
