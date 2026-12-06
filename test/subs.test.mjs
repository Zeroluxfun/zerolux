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
