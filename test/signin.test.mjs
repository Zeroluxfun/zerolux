// Signing in with a wallet (src/signin.js), and moving a browser's credit to the wallet. Nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { signin, moveCredit, walletCode } = await import('../src/signin.js');
const { sha } = await import('../src/credits.js');

function env(over = {}) {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').replace(/--[^\n]*/g, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), first: async () => db.prepare(sql).get(...args) ?? null, all: async () => ({ results: db.prepare(sql).all(...args) }), run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; } });
  const batch = async (list) => { db.exec('BEGIN'); try { const out = []; for (const s of list) out.push(await s.run()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  return { DB: { prepare: (sql) => stmt(sql), batch, raw: db }, WALLET_CREDIT_SECRET: 'x'.repeat(48), RPC_URL: 'http://127.0.0.1:9', ...over };
}
const post = async (fn, e, body, headers = {}) => { const r = await fn(new Request('https://zerolux.fun/api/credits/x', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '9.9.9.' + Math.floor(Math.random() * 200), ...headers }, body: JSON.stringify(body) }), e); return { status: r.status, ...(await r.json()) }; };
const signIn = async (e, who) => { const p = await post(signin, e, { prepare: true, address: who.address }); return post(signin, e, { address: who.address, time: p.time, signature: await who.signMessage({ message: p.message }) }); };

test('a wallet gets its own code, the same at every sign-in, and nobody else gets it', async () => {
  const e = env(), me = privateKeyToAccount(generatePrivateKey()), other = privateKeyToAccount(generatePrivateKey());
  const p = await post(signin, e, { prepare: true, address: me.address });
  assert.match(p.message, /^Zero Lux \(zerolux\.fun\): sign in to your credit\nWallet: 0x[0-9a-fA-F]{40}\nTime: .*\nSigning this costs nothing and moves no money\.$/);
  const one = await signIn(e, me), two = await signIn(e, me);
  assert.equal(one.ok, true); assert.match(one.code, /^[0-9a-f]{64}$/); assert.equal(one.code, two.code); assert.equal(one.account, await sha(one.code));
  assert.notEqual((await signIn(e, other)).code, one.code);
  assert.notEqual(await walletCode({ WALLET_CREDIT_SECRET: 'y'.repeat(48) }, me.address), one.code); // the secret is what makes it
});

test('a signature works once, only from its wallet, and only while it is fresh', async () => {
  const e = env(), me = privateKeyToAccount(generatePrivateKey()), thief = privateKeyToAccount(generatePrivateKey());
  const p = await post(signin, e, { prepare: true, address: me.address }), signature = await me.signMessage({ message: p.message });
  assert.equal((await post(signin, e, { address: me.address, time: p.time, signature })).ok, true);
  assert.equal((await post(signin, e, { address: me.address, time: p.time, signature })).status, 409);
  const q = await post(signin, e, { prepare: true, address: me.address });
  assert.equal((await post(signin, e, { address: me.address, time: q.time, signature: await thief.signMessage({ message: q.message }) })).status, 403);
  const old = new Date(Date.now() - 3_600_000).toISOString(), msg = q.message.replace(q.time, old);
  assert.equal((await post(signin, e, { address: me.address, time: old, signature: await me.signMessage({ message: msg }) })).status, 400);
  assert.equal((await post(signin, env({ WALLET_CREDIT_SECRET: '' }), { prepare: true, address: me.address })).status, 503);
});

test('a browser\'s credit and standing orders move to the wallet once; card credit, held credit and a working run stay', async () => {
  const e = env(), OLD = 'a'.repeat(64), NEW = 'b'.repeat(64), a = await sha(OLD), b = await sha(NEW);
  e.DB.raw.prepare("INSERT INTO credit_events (id, account, kind, amount, state, created_at) VALUES ('top:usdg:1', ?, 'topup', 3000000, 'closed', 'now')").run(a);
  e.DB.raw.prepare("INSERT INTO subs (id, account, agent_id, input, every, max_price, status, fails, runs, next_at, created_at) VALUES ('s1', ?, 10, 'x', 'day', 50000, 'on', 0, 0, 'now', 'now')").run(a);
  const r = await post(moveCredit, e, { to: NEW }, { 'x-credits': OLD });
  assert.deepEqual([r.ok, r.moved, r.orders, r.balance], [true, '3000000', 1, '3000000']);
  const sum = (acct) => e.DB.raw.prepare('SELECT COALESCE(SUM(amount), 0) AS n FROM credit_events WHERE account = ?').get(acct).n;
  assert.equal(sum(a), 0); assert.equal(sum(b), 3_000_000); assert.equal(e.DB.raw.prepare('SELECT account FROM subs').get().account, b);
  assert.equal((await post(moveCredit, e, { to: NEW }, { 'x-credits': OLD })).moved, '0'); // nothing left to move twice
  const card = env(); card.DB.raw.prepare("INSERT INTO credit_events (id, account, kind, amount, state, created_at) VALUES ('top:cs_live_1', ?, 'topup', 5000000, 'closed', 'now')").run(a);
  const c = await post(moveCredit, card, { to: NEW }, { 'x-credits': OLD }); assert.equal(c.status, 409); assert.equal(c.card, true);
  const held = env(); held.DB.raw.prepare("INSERT INTO credit_events (id, account, kind, amount, state, created_at) VALUES ('f', ?, 'freeze', 0, 'closed', 'now')").run(a);
  assert.equal((await post(moveCredit, held, { to: NEW }, { 'x-credits': OLD })).status, 403);
  const busy = env(); busy.DB.raw.prepare("INSERT INTO credit_events (id, account, kind, amount, state, created_at) VALUES ('run:x', ?, 'spend', -50000, 'open', 'now')").run(a);
  assert.equal((await post(moveCredit, busy, { to: NEW }, { 'x-credits': OLD })).again, true);
  assert.equal((await post(moveCredit, e, { to: 'nope' }, { 'x-credits': OLD })).status, 400);
});
