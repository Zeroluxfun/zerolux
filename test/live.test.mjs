// Live progress: a run writes its steps as it goes, and whoever paid can read them while it works.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { keccak256, concat } from 'viem';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { work } = await import('../src/run.js');
const { progressOf } = await import('../src/api.js');

const FROM = '0x' + '1'.repeat(40), NONCE = '0x' + '7'.repeat(64), ID = keccak256(concat([FROM, NONCE]));
function database(status = 'running') {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').replace(/--[^\n]*/g, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), first: async () => db.prepare(sql).get(...args) ?? null, all: async () => ({ results: db.prepare(sql).all(...args) }), run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; } });
  const cols = db.prepare("SELECT name, type FROM pragma_table_info('runs') WHERE name != 'id'").all();
  db.prepare(`INSERT INTO runs (id, ${cols.map((c) => c.name).join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`).run(ID, ...cols.map((c) => (c.name === 'status' ? status : c.name === 'created_at' || c.name === 'started_at' ? new Date(Date.now() - 9_000).toISOString() : /INT/i.test(c.type) ? 0 : '')));
  return { prepare: (sql) => stmt(sql), raw: db };
}
const say = (content) => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }], usage: { prompt_tokens: 900, completion_tokens: 300 } });
const call = (name, args) => ({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'c' + Math.random(), type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 900, completion_tokens: 40 } });

test('while a run works, its steps and what it is doing now can be read; when it is done, so can that', async () => {
  const env = { DB: database(), OPENROUTER_KEY: 'k', RPC_URL: 'http://127.0.0.1:9' }, seen = [], script = [call('calculate', { expression: '2+2' }), call('calculate', { expression: '3+3' }), say('Ten.'), say('{"ok": true}')], real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { if (!String(url?.url || url).includes('openrouter')) throw new Error('no chain here'); seen.push(await progressOf(env, FROM, NONCE)); return Response.json(script.shift()); };
  try {
    await work(env, { id: 7 }, { name: 'Adder', instructions: 'You add the numbers a customer sends and show each sum on its own line with the total.', model: 'fast', tools: ['calculate'], price: 250_000 }, FROM, 'Add 2+2 and 3+3.', { id: ID, room: 5_000_000 });
    assert.deepEqual(seen.map((p) => [p.state, p.now, p.steps.length]), [['working', 'Reading the job', 0], ['working', 'Working', 1], ['working', 'Working', 1], ['working', 'Checking the draft', 1]]);
    assert.deepEqual(seen[2].steps, ['Did the arithmetic (twice)']); assert.ok(seen[1].seconds >= 8); assert.equal(seen[0].run, ID.toLowerCase());
  } finally { globalThis.fetch = real; }
});

test('a run that has not landed, one that is finished, and a bad request are each said plainly', async () => {
  const env = { DB: database('billed') };
  assert.equal((await progressOf(env, FROM, NONCE)).state, 'done');
  assert.deepEqual(await progressOf(env, FROM, '0x' + '8'.repeat(64)).then((p) => [p.state, p.now]), ['waiting', 'Waiting for the payment to land']);
  assert.equal((await progressOf({ DB: database('refunded') }, FROM, NONCE)).state, 'stopped');
  assert.equal(await progressOf(env, 'me', NONCE), null); assert.equal(await progressOf(env, FROM, '0x12'), null);
  assert.equal((await progressOf({ DB: database('paid') }, FROM, NONCE)).now, 'Starting');
});
