// Proof pages (src/proofs.js): publishing an answer, the public proof, and checking a copy of a report.
// The database holds the real schema; the chain is a stand-in. Nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { canon, canonHash, publish, unpublish, proofOf, proofsOfAgent, verifyCanon } = await import('../src/proofs.js');
const { followToken } = await import('../src/follow.js');
const browser = await import('../public/canon.js');

function database() {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args) => ({ bind: (...a) => stmt(sql, a), async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; }, async first() { return db.prepare(sql).get(...args) ?? null; }, async all() { return { results: db.prepare(sql).all(...args) }; } });
  return { raw: db, prepare: (sql) => stmt(sql, []) };
}
const REPORT = '## Findings\n\n1. **High:** `withdraw()` sends before it updates the balance.\n2. Low: no event on sweep(). See [the docs](https://example.com/docs).\n\nOverall risk: 7.5 of 10, about $1,250.00 at stake.';
const id = (c) => '0x' + c.repeat(64);
const hex = async (t) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, '0')).join('');
async function world() {
  const env = { DB: database(), OPERATOR_KEY: '0x' + '5'.repeat(64), BUILD_KEY: 'house', RPC_URL: 'http://127.0.0.1:9/rpc' };
  env.DB.raw.prepare("INSERT INTO agents (id, name, spec, spec_hash, owner, wallet, price, status, created_at, v) VALUES (7, 'Vault Auditor', ?, 'h7', ?, ?, 2000000, 'live', ?, 2)").run(JSON.stringify({ name: 'Vault Auditor', model: 'fast', tools: [], instructions: 'Audit.' }), '0x' + 'a'.repeat(40), '0x' + '7'.repeat(40), '2026-11-01T00:00:00.000Z');
  const run = async (rid, o = {}) => { const r = { status: 'billed', output: REPORT, parent: null, steps: '["read_chain: source","read_chain: trace"]', ...o };
    env.DB.raw.prepare("INSERT INTO runs (id, agent_id, payer, nonce, paid, budget, valid_before, from_block, status, bucket, created_at, finished_at, output, output_hash, parent, steps, pay_tx) VALUES (?, 7, ?, ?, 2000000, 900000, 0, 0, ?, 'spend:new', ?, ?, ?, ?, ?, ?, ?)")
      .run(rid, '0x' + 'b'.repeat(40), rid, r.status, '2026-12-02T10:00:00.000Z', '2026-12-02T10:00:30.000Z', r.output, r.output == null ? null : 'sha256:' + (await hex(r.hash ?? r.output)), r.parent, r.steps, '0x' + 'c'.repeat(64)); };
  const ask = (method, rid, body, headers = {}) => new Request('https://zerolux.fun/api/runs/' + rid + '/publish', { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { env, run, ask };
}

test('the fingerprint of letters and numbers ignores formatting, and nothing else', async () => {
  const pasted = 'FINDINGS\n1. High: withdraw() sends before it updates the balance.\n2. Low: no event on sweep(). See the docs.\nOverall risk: 7.5 of 10, about $1,250.00 at stake.';
  assert.equal(canon(pasted), canon(REPORT)); // a copy that lost its markup, its link and its capitals
  assert.equal(canon(REPORT), 'findings1highwithdrawsendsbeforeitupdatesthebalance2lownoeventonsweepseethedocsoverallrisk7.5of10about1.250.00atstake');
  for (const changed of [REPORT.replace('High', 'Low'), REPORT.replace('7.5', '75'), REPORT.replace('1,250.00', '1,250.01'), REPORT.replace('no event', 'an event'), REPORT + ' Approved.']) assert.notEqual(canon(changed), canon(REPORT));
  // The page in the browser and the server agree on every sample.
  for (const t of [REPORT, pasted, '', 'Ünïcödé Straße ①②', 'a.b 1.2.3 x,y 4,5', '[link](https://a.b/c(d)) ![pic](x.png) tail', '１２３ ＡＢＣ']) assert.equal(browser.canon(t), canon(t));
  assert.equal(await browser.sha256(canon(REPORT)), await canonHash(REPORT));
});

test('only whoever holds the answer can publish it, and only while it is kept', async () => {
  const { env, run, ask } = await world(); await run(id('1')); await run(id('2'), { output: null }); await run(id('3'), { parent: id('1') }); await run(id('4'), { status: 'failed' }); await run(id('5'), { hash: 'something else' }); await run(id('6'), { output: 'ok' });
  const token = (c) => followToken(env, id(c));
  assert.equal((await publish(ask('POST', id('1'), { token: 'f'.repeat(40) }), env, id('1'))).status, 403);
  assert.equal((await publish(ask('POST', id('1'), {}), env, id('1'))).status, 403);
  assert.equal((await publish(ask('POST', id('1'), { token: await token('2') }), env, id('1'))).status, 403); // another run's code
  for (const [c, status] of [['2', 410], ['3', 404], ['4', 404], ['5', 409], ['6', 400]]) assert.equal((await publish(ask('POST', id(c), { token: await token(c) }), env, id(c))).status, status, 'run ' + c);
  const done = await publish(ask('POST', id('1'), { token: await token('1') }), env, id('1'));
  assert.deepEqual(await done.json(), { ok: true, url: '/p/' + id('1') });
  assert.equal((await (await publish(ask('POST', id('1'), { token: await token('1') }), env, id('1'))).json()).already, true); // twice is the same page
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM proofs').get().n, 1);
});

test('the public proof carries the answer, its fingerprints, the run and how it was made', async () => {
  const { env, run, ask } = await world(); await run(id('1'));
  await publish(ask('POST', id('1'), { token: await followToken(env, id('1')) }), env, id('1'));
  // The run's own copy of the answer is cleared after a day; the published one stays.
  env.DB.raw.prepare('UPDATE runs SET output = NULL, asked = NULL WHERE id = ?').run(id('1'));
  const d = await proofOf(env, id('1').toUpperCase().replace('0X', '0x'));
  assert.equal(d.output, REPORT); assert.equal(d.output_hash, 'sha256:' + (await hex(REPORT))); assert.equal(d.canon_hash, await canonHash(REPORT));
  assert.deepEqual(d.steps, ['read_chain: source', 'read_chain: trace']); assert.deepEqual(d.agent, { id: 7, name: 'Vault Auditor', revision: 1 });
  assert.equal(d.receipt.paid, '2000000'); assert.equal(d.receipt.payment_tx, '0x' + 'c'.repeat(64)); assert.deepEqual(d.chain, { anchored: false }); // an older wallet: no receipt on chain
  assert.match(d.note, /does not show that the answer is right/); assert.ok(!JSON.stringify(d).includes('asked'));
  assert.equal(await proofOf(env, id('9')), null); assert.equal(await proofOf(env, 'nonsense'), null);
  const list = await proofsOfAgent(env, 7); assert.equal(list.length, 1); assert.equal(list[0].url, '/p/' + id('1')); assert.ok(list[0].head.startsWith('Findings 1. High: withdraw()'));
  assert.deepEqual(await proofsOfAgent(env, 8), []);
});

test('a copy of a report is found by its letters and numbers, and a changed one is not', async () => {
  const { env, run, ask } = await world(); await run(id('1'));
  await publish(ask('POST', id('1'), { token: await followToken(env, id('1')) }), env, id('1'));
  const find = async (text) => (await (await verifyCanon(env, await canonHash(text))).json()).match;
  const m = await find('findings 1. HIGH: withdraw() sends before it updates the balance. 2. Low: no event on sweep(). See the docs. Overall risk: 7.5 of 10, about $1,250.00 at stake.');
  assert.deepEqual(m, { run: id('1'), url: '/p/' + id('1'), published_at: m.published_at, agent: { id: 7, name: 'Vault Auditor' } });
  assert.equal(await find(REPORT.replace('High', 'Low')), null); assert.equal(await find(REPORT.replace('7.5', '2.5')), null);
  assert.equal((await verifyCanon(env, 'not a fingerprint')).status, 400);
});

test('the publisher can take it down, and one Zero Lux hides stays hidden', async () => {
  const { env, run, ask } = await world(); await run(id('1')); await run(id('2'));
  const t1 = await followToken(env, id('1')), t2 = await followToken(env, id('2'));
  await publish(ask('POST', id('1'), { token: t1 }), env, id('1')); await publish(ask('POST', id('2'), { token: t2 }), env, id('2'));
  assert.equal((await unpublish(ask('DELETE', id('1'), { token: t2 }), env, id('1'))).status, 403);
  assert.equal((await unpublish(ask('DELETE', id('1'), { token: t1 }), env, id('1'))).status, 200);
  assert.equal(await proofOf(env, id('1')), null);
  assert.equal((await publish(ask('POST', id('1'), { token: t1 }), env, id('1'))).status, 200); // their own to publish again
  assert.equal((await unpublish(ask('DELETE', id('2'), {}, { 'x-build-key': 'house' }), env, id('2'))).status, 200);
  assert.equal(await proofOf(env, id('2')), null); assert.equal((await verifyCanon(env, await canonHash(REPORT))).status, 200);
  assert.equal((await publish(ask('POST', id('2'), { token: t2 }), env, id('2'))).status, 403); // hidden for good
  assert.equal(env.DB.raw.prepare('SELECT output FROM proofs WHERE run_id = ?').get(id('2')).output, ''); // and its text is gone
});
