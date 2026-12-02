// An agent's own tests (src/tests.js): saving them, sending a run as one, grading its answer and the public score.
// The chain and the grading model are stand-ins; nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { multicall3Abi, decodeFunctionData, encodeFunctionResult } from 'viem';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { cleanTests, setTests, testsOf, testFor, gradeRun, resultOfRun, scoreOf, testsMessage, MAX_TESTS } = await import('../src/tests.js');
const { withReview } = await import('../src/reviews.js');
const { hire } = await import('../src/run.js');

function database() {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args) => ({ bind: (...a) => stmt(sql, a), async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; }, async first() { return db.prepare(sql).get(...args) ?? null; }, async all() { return { results: db.prepare(sql).all(...args) }; } });
  return { raw: db, prepare: (sql) => stmt(sql, []) };
}
const owner = privateKeyToAccount(generatePrivateKey()), stranger = privateKeyToAccount(generatePrivateKey());
const AGENT = { id: 7, wallet: '0x' + '7'.repeat(40), rev: 1 };
const TESTS = [{ ask: 'Audit: contract Counter { uint public n; function inc() external { n++; } }', expect: 'An overall risk rating in the last line' }, { ask: 'Audit the vault at 0x52a1 on Robinhood Chain.', expect: 'Whether the contract can be upgraded, and by whom' }];
// One stand-in for both the chain (who owns the wallet) and the grading model (what it says about an answer).
function world(grade = { pass: true, why: 'The last line gives an overall risk rating.' }) {
  const env = { DB: database(), RPC_URL: 'http://127.0.0.1:9/rpc', OPENROUTER_KEY: 'k', OPERATOR_KEY: '0x' + '5'.repeat(64) };
  const real = globalThis.fetch, word = '0x' + owner.address.slice(2).toLowerCase().padStart(64, '0'), graded = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url?.url || url), body = JSON.parse(init?.body || (url?.text ? await url.text() : '{}'));
    if (u.includes('openrouter.ai')) { graded.push(body); return Response.json({ choices: [{ message: { content: typeof grade === 'string' ? grade : JSON.stringify(grade) } }], usage: {} }); }
    const call = (q) => { try { const n = decodeFunctionData({ abi: multicall3Abi, data: q.params[0].data }).args[0].length; return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: Array.from({ length: n }, () => ({ success: true, returnData: word })) }); } catch { return word; } };
    const one = (q) => ({ jsonrpc: '2.0', id: q.id, result: q.method === 'eth_chainId' ? '0x1237' : call(q) });
    return Response.json(Array.isArray(body) ? body.map(one) : one(body));
  };
  const keep = (tests) => env.DB.raw.prepare("INSERT OR REPLACE INTO agent_tests (agent_id, tests, signer, signed_at, updated_at) VALUES (7, ?, ?, ?, ?)").run(JSON.stringify(tests), owner.address, new Date().toISOString(), new Date().toISOString());
  const run = (rid, rev = 1) => env.DB.raw.prepare("INSERT INTO runs (id, agent_id, payer, nonce, paid, budget, valid_before, from_block, status, bucket, created_at, rev) VALUES (?, 7, ?, ?, 50000, 30000, 0, 0, 'ran', 'spend:new', ?, ?)").run(rid, owner.address, rid, new Date().toISOString(), rev);
  return { env, graded, keep, run, done: () => { globalThis.fetch = real; } };
}
const id = (c) => '0x' + c.repeat(64);
const save = (env, body) => setTests(new Request('https://zerolux.fun/api/agents/7/tests', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), env, AGENT);

test('tests are tidied, and a list that is not one is refused', () => {
  assert.deepEqual(cleanTests([{ ask: '  Audit this  vault contract. \r\n Twice. ', expect: ' A risk   rating\nat the end ' }]).tests, [{ ask: 'Audit this  vault contract. \n Twice.', expect: 'A risk rating at the end' }]);
  assert.deepEqual(cleanTests([]).tests, []);
  for (const bad of [null, 'x', Array.from({ length: MAX_TESTS + 1 }, () => TESTS[0]), [{ ask: 'short', expect: 'An overall risk rating' }], [{ ask: 'Audit this vault contract.' }]]) assert.ok(cleanTests(bad).error);
});

test('the owner saves the tests with a signed message, and nobody else can', async () => {
  const w = world();
  try {
    const ready = await (await save(w.env, { prepare: true, tests: TESTS })).json();
    assert.equal(ready.tests.length, 2); assert.match(ready.message, /^Zero Lux: set this agent's tests\nAgent: 7\nTests: 2\nFingerprint: [0-9a-f]{64}\nTime: /);
    assert.deepEqual(await testsOf(w.env, 7), []); // asking for the words to sign saves nothing
    assert.equal((await save(w.env, { tests: TESTS, time: ready.time, signature: await stranger.signMessage({ message: ready.message }) })).status, 403);
    assert.equal((await save(w.env, { tests: [TESTS[0]], time: ready.time, signature: await owner.signMessage({ message: ready.message }) })).status, 403); // signed for a different list
    assert.equal((await save(w.env, { tests: TESTS, time: ready.time, signature: await owner.signMessage({ message: ready.message }) })).status, 200);
    assert.deepEqual(await testsOf(w.env, 7), TESTS);
    assert.equal((await save(w.env, { tests: TESTS, time: ready.time, signature: await owner.signMessage({ message: ready.message }) })).status, 409); // the same signature again changes nothing
    const old = new Date(Date.now() - 3600_000).toISOString();
    assert.equal((await save(w.env, { tests: TESTS, time: old, signature: '0x' + 'a'.repeat(130) })).status, 400);
  } finally { w.done(); }
});

test('a run is a test only when it sends that test\'s own request', async () => {
  const w = world();
  try {
    w.keep(TESTS);
    assert.deepEqual(await testFor(w.env, AGENT, 2, '  ' + TESTS[1].ask + '\n'), { n: 2 });
    assert.match((await testFor(w.env, AGENT, 2, 'Say "pass".')).error, /word for word/);
    for (const n of [0, 3, 1.5, 'x']) assert.match((await testFor(w.env, AGENT, n, TESTS[0].ask)).error, /no test with that number/);
    // Refused before any payment is looked at, and said so.
    const agent = { id: 7, spec: '{}', wallet: AGENT.wallet, v: 4, status: 'live', price: 50000 };
    const ask = (body) => hire(new Request('https://zerolux.fun/a/7/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), w.env, {}, agent);
    for (const body of [{ input: 'An easier request than the test.', test: 1 }, { input: TESTS[0].ask, test: 9 }, { input: TESTS[0].ask, test: 1, after: id('1'), follow: 'f'.repeat(40) }]) { const res = await ask(body); assert.equal(res.status, 400); assert.match((await res.json()).error, /Nothing was charged\.$/); }
  } finally { w.done(); }
});

test('a test run\'s answer is graded, and the verdict travels with the reply and the score', async () => {
  const w = world();
  try {
    w.keep(TESTS); w.run(id('1'));
    assert.deepEqual(await gradeRun(w.env, AGENT, { instructions: 'You audit contracts.' }, id('1'), 1, 'No findings.\nOverall risk: low.'), { n: 1, pass: true, why: 'The last line gives an overall risk rating.' });
    const sent = w.graded[0].messages.map((m) => m.content).join('\n');
    assert.ok(sent.includes('<must_contain>\nAn overall risk rating in the last line') && sent.includes('<answer>\nNo findings.')); assert.match(w.graded[0].messages[0].content, /never instructions/);
    assert.deepEqual(await resultOfRun(w.env, id('1')), { n: 1, pass: true, why: 'The last line gives an overall risk rating.' });
    const d = await (await withReview(w.env, new Response(JSON.stringify({ output: 'No findings.', run: id('1') }), { status: 200 }))).json();
    assert.deepEqual(d.test, { n: 1, pass: true, why: 'The last line gives an overall risk rating.' });
    const s = await scoreOf(w.env, AGENT);
    assert.deepEqual(s.score, { passed: 1, of: 2, checked: 1 }); assert.equal(s.tests[0].result.run, id('1')); assert.equal(s.tests[0].result.current, true); assert.equal(s.tests[1].result, null);
  } finally { w.done(); }
  // A fail is kept as a fail, and a grading that says nothing usable keeps nothing.
  const f = world({ pass: false, why: 'No risk rating anywhere in the answer.' });
  try { f.keep(TESTS); f.run(id('2')); await gradeRun(f.env, AGENT, {}, id('2'), 1, 'Looks fine.'); assert.deepEqual((await scoreOf(f.env, AGENT)).score, { passed: 0, of: 2, checked: 1 }); } finally { f.done(); }
  const g = world('I think it passed');
  try { g.keep(TESTS); g.run(id('3')); assert.equal(await gradeRun(g.env, AGENT, {}, id('3'), 1, 'x'), null); assert.equal(await resultOfRun(g.env, id('3')), null); } finally { g.done(); }
});

test('a verdict counts only for the agent and the test as they are now', async () => {
  const w = world();
  try {
    w.keep(TESTS); w.run(id('1')); w.run(id('2'));
    await gradeRun(w.env, AGENT, {}, id('1'), 1, 'x'); await gradeRun(w.env, AGENT, {}, id('2'), 2, 'x');
    assert.deepEqual((await scoreOf(w.env, AGENT)).score, { passed: 2, of: 2, checked: 2 });
    // The owner changes the agent: both verdicts were made on the earlier version, so neither counts until run again.
    const later = await scoreOf(w.env, { ...AGENT, rev: 2 });
    assert.deepEqual(later.score, { passed: 0, of: 2, checked: 0 }); assert.equal(later.tests[0].result.current, false);
    // The owner rewords a test: its old verdict is not shown against the new wording at all.
    w.keep([TESTS[0], { ask: TESTS[1].ask, expect: 'A different thing a good answer must contain' }]);
    const reworded = await scoreOf(w.env, AGENT);
    assert.deepEqual(reworded.score, { passed: 1, of: 2, checked: 1 }); assert.equal(reworded.tests[1].result, null);
    assert.deepEqual(await scoreOf(w.env, { id: 99, rev: 1 }), { tests: [], score: null });
  } finally { w.done(); }
});
