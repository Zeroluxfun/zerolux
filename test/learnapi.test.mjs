// Taking one lesson off an agent (src/learn-api.js): only the wallet that owns the agent can, with a signed message.
// The chain's answer to "who owns this wallet" is a stand-in; nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { multicall3Abi, decodeFunctionData, encodeFunctionResult } from 'viem';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { forgetLesson, forgetMessage } = await import('../src/learn-api.js');
const { lessonsOf } = await import('../src/learn.js');

function database() {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args) => ({ bind: (...a) => stmt(sql, a), async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; }, async first() { return db.prepare(sql).get(...args) ?? null; }, async all() { return { results: db.prepare(sql).all(...args) }; } });
  return { raw: db, prepare: (sql) => stmt(sql, []) };
}
const owner = privateKeyToAccount(generatePrivateKey()), stranger = privateKeyToAccount(generatePrivateKey());
const AGENT = { id: 7, wallet: '0x' + '7'.repeat(40) };
// The chain says the agent's wallet is owned by `owner`.
function chain() {
  const real = globalThis.fetch, word = '0x' + owner.address.slice(2).toLowerCase().padStart(64, '0');
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init?.body || (url?.text ? await url.text() : '{}'));
    const call = (q) => { try { const n = decodeFunctionData({ abi: multicall3Abi, data: q.params[0].data }).args[0].length; return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: Array.from({ length: n }, () => ({ success: true, returnData: word })) }); } catch { return word; } };
    const one = (q) => ({ jsonrpc: '2.0', id: q.id, result: q.method === 'eth_chainId' ? '0x1237' : call(q) });
    return Response.json(Array.isArray(body) ? body.map(one) : one(body));
  };
  return () => { globalThis.fetch = real; };
}
function world() {
  const env = { DB: database(), RPC_URL: 'http://127.0.0.1:9/rpc' };
  const add = (agent, text) => Number(env.DB.raw.prepare('INSERT INTO lessons (agent_id, text, run_id, created_at) VALUES (?, ?, ?, ?)').run(agent, text, '0x' + 'a'.repeat(64), new Date().toISOString()).lastInsertRowid);
  return { env, add };
}
const post = (env, lesson, body) => forgetLesson(new Request('https://zerolux.fun/api/agents/7/lessons/' + lesson + '/forget', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), env, AGENT, String(lesson));

test('the owner removes one lesson with a signed message, and the others stay', async () => {
  const { env, add } = world(), done = chain();
  try {
    const first = add(7, 'Check the upgrade path before reading any function.'), second = add(7, 'Give the risk rating in the last line.');
    const ready = await (await post(env, first, { prepare: true })).json();
    assert.equal(ready.text, 'Check the upgrade path before reading any function.'); assert.equal(ready.message, forgetMessage({ agent: 7, lesson: first, time: ready.time }));
    assert.equal((await lessonsOf(env, 7)).length, 2); // asking for the words to sign removes nothing
    const res = await post(env, first, { time: ready.time, signature: await owner.signMessage({ message: ready.message }) });
    assert.equal(res.status, 200); assert.deepEqual((await lessonsOf(env, 7)).map((l) => l.id), [second]);
    assert.equal((await post(env, first, { prepare: true })).status, 404); // it is gone
  } finally { done(); }
});

test('nobody else can, and neither can an old or a borrowed signature', async () => {
  const { env, add } = world(), done = chain();
  try {
    const mine = add(7, 'Check the upgrade path before reading any function.'), other = add(7, 'Give the risk rating in the last line.'), theirs = add(8, 'A lesson another agent keeps, word for word.');
    const ready = await (await post(env, mine, { prepare: true })).json();
    assert.equal((await post(env, mine, { time: ready.time, signature: await stranger.signMessage({ message: ready.message }) })).status, 403);
    assert.equal((await post(env, other, { time: ready.time, signature: await owner.signMessage({ message: ready.message }) })).status, 403); // signed for a different lesson
    const old = new Date(Date.now() - 3600_000).toISOString();
    assert.equal((await post(env, mine, { time: old, signature: await owner.signMessage({ message: forgetMessage({ agent: 7, lesson: mine, time: old }) }) })).status, 400);
    assert.equal((await post(env, mine, { time: ready.time })).status, 400); // no signature
    assert.equal((await post(env, theirs, { prepare: true })).status, 404); // a lesson of another agent is not this agent's to remove
    assert.equal((await lessonsOf(env, 7)).length, 2); assert.equal((await lessonsOf(env, 8)).length, 1);
  } finally { done(); }
});
