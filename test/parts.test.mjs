// Sub-workers (src/parts.js): a run splits a big job into parts that work side by side, inside the one payment.
// The model is a stand-in that answers each conversation from what it is asked; nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { work } = await import('../src/run.js');
const { cleanParts, splitDef, runPart, partsBlock, MAX_PARTS, SPLIT_MIN_ROOM } = await import('../src/parts.js');

function database() {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').replace(/--[^\n]*/g, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), first: async () => db.prepare(sql).get(...args) ?? null, all: async () => ({ results: db.prepare(sql).all(...args) }), run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; } });
  return { prepare: (sql) => stmt(sql), raw: db };
}
const ID = '0x' + 'a'.repeat(64), PAYER = '0x' + '1'.repeat(40);
const SPEC = { name: 'Filing Comparer', instructions: 'You compare the filings a customer names and report what differs between them, with figures.', model: 'fast', tools: ['calculate'], price: 500_000 };
const say = (content, usage = { prompt_tokens: 900, completion_tokens: 300 }) => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }], usage });
const call = (name, args) => ({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'c' + Math.random(), type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 900, completion_tokens: 40 } });
const PARTS = [{ title: 'Filing A', task: 'Read filing A for Acme and give its revenue and headcount as figures.' }, { title: 'Filing B', task: 'Read filing B for Acme and give its revenue and headcount as figures.' }, { title: 'Filing C', task: 'Read filing C for Acme and give its revenue and headcount as figures.' }];
// Answers by who is asking: a worker (its system prompt says so) or the agent itself.
function model(answer) {
  const asked = [], real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { if (!String(url?.url || url).includes('openrouter')) throw new Error('no chain here'); const b = JSON.parse(init.body); asked.push(b); return Response.json(await answer(b, asked)); };
  return { asked, done: () => { globalThis.fetch = real; } };
}
const isPart = (b) => /one of them\. You are working on this part alone/.test(b.messages[0].content);
const env = () => ({ DB: database(), OPENROUTER_KEY: 'k', RPC_URL: 'http://127.0.0.1:9' });
const start = (e) => { const cols = e.DB.raw.prepare("SELECT name, type FROM pragma_table_info('runs') WHERE name != 'id'").all(); e.DB.raw.prepare(`INSERT INTO runs (id, ${cols.map((c) => c.name).join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`).run(ID, ...cols.map((c) => (c.name === 'status' ? 'running' : /INT/i.test(c.type) ? 0 : ''))); };

test('what may be split: two to four parts, each a task that stands alone', () => {
  assert.equal(cleanParts(PARTS, MAX_PARTS).length, 3); assert.deepEqual(cleanParts(PARTS, MAX_PARTS).map((p) => p.n), [1, 2, 3]);
  assert.equal(cleanParts([...PARTS, ...PARTS], MAX_PARTS).length, MAX_PARTS); // no more than the limit
  assert.match(cleanParts([PARTS[0]], MAX_PARTS), /at least two parts/); assert.match(cleanParts([PARTS[0], { title: 'x', task: 'short' }], MAX_PARTS), /at least two parts/);
  assert.match(cleanParts('all of it', MAX_PARTS), /list/);
  assert.equal(cleanParts([{ title: 'A "quoted" <b>', task: PARTS[0].task }, PARTS[1]], MAX_PARTS)[0].title, 'A quoted b');
  assert.match(splitDef(4).function.description, /sees NOTHING of this conversation/);
});

test('a run splits its work: the parts run side by side, each alone, and the agent writes one answer from their results', async () => {
  const e = env(); start(e, 5_000_000); let live = 0, most = 0;
  const m = model(async (b, asked) => {
    if (isPart(b)) {
      live++; most = Math.max(most, live); await new Promise((r) => setTimeout(r, 15)); live--;
      const task = b.messages[1].content, letter = task.match(/filing ([ABC])/)[1];
      if (b.messages.length === 2) return call('calculate', { expression: '2+2' }); // each worker uses a tool of the agent's
      return say(`Filing ${letter}: revenue 1${letter.charCodeAt(0)}m, headcount 40.`);
    }
    if (!asked.some((x) => !isPart(x) && x !== b)) return call('split_work', { parts: PARTS });
    if (b.messages.some((x) => x.role === 'tool' && /<parts>/.test(x.content))) return /"ok"/.test(JSON.stringify(b.messages.at(-1))) ? say('{"ok": true}') : say('A, B and C compared: revenue differs, headcount is 40 in all three.');
    return say('{"ok": true}');
  });
  try {
    const out = await work(e, { id: 7 }, SPEC, PAYER, 'Compare filings A, B and C for Acme.', { id: ID, room: 5_000_000 });
    assert.match(out, /A, B and C compared/);
    const partCalls = m.asked.filter(isPart), main = m.asked.filter((b) => !isPart(b));
    assert.equal(partCalls.length, 6); assert.equal(most, 3); // three workers, two calls each, at the same time
    // A worker sees its own task and the agent's instructions, and nothing of the customer's conversation.
    for (const b of partCalls) { assert.match(b.messages[0].content, /You compare the filings/); assert.doesNotMatch(JSON.stringify(b.messages), /Compare filings A, B and C/); assert.deepEqual(b.tools.map((t) => t.function.name), ['calculate']); }
    assert.equal(new Set(partCalls.map((b) => b.messages[1].content)).size, 3);
    // The agent is handed every result in one block, marked as material, and is offered the split only once more in name.
    const back = main[1].messages.at(-1).content;
    assert.match(back, /<parts>\n<part n="1" title="Filing A">\nFiling A: revenue[\s\S]*<part n="3" title="Filing C">[\s\S]*<\/parts>\nThese are the results from your own workers/);
    assert.match(main[0].messages[0].content, /<parts>/); assert.ok(main[0].tools.some((t) => t.function.name === 'split_work'));
    // Every worker's call is on the run's own books.
    const row = e.DB.raw.prepare('SELECT spent, tokens_in FROM runs WHERE id = ?').get(ID);
    assert.ok(row.spent > 0); assert.equal(row.tokens_in, 900 * m.asked.length);
  } finally { m.done(); }
});

test('a second split is refused, a worker cannot split or use a tool the agent lacks, and a cheap run is not offered the split', async () => {
  const e = env(); start(e, 5_000_000); let mainN = 0, tried = null;
  const m = model(async (b) => {
    if (isPart(b)) { if (b.messages.length === 2) return call('split_work', { parts: PARTS }); tried = b.messages.at(-1).content; return say('Done: 4.'); }
    mainN++; return mainN <= 2 ? call('split_work', { parts: PARTS.slice(0, 2) }) : mainN === 3 ? say('Both parts done.') : say('{"ok": true}');
  });
  try {
    await work(e, { id: 7 }, SPEC, PAYER, 'Compare filings A and B.', { id: ID, room: 5_000_000 });
    assert.match(tried, /You have no tool by that name in this part/);
    assert.match(m.asked.filter((b) => !isPart(b))[2].messages.at(-1).content, /already split its work once/);
  } finally { m.done(); }
  const cheap = env(); const m2 = model(async () => say('Short answer.'));
  try { await work(cheap, { id: 7 }, { ...SPEC, tools: [] }, PAYER, 'Hello.', { id: ID, room: SPLIT_MIN_ROOM }).catch(() => {}); assert.equal(m2.asked[0].tools, undefined); } finally { m2.done(); } // 90% of the room is under the floor
  // A dearer model needs more to be offered it: what buys a fast agent two workers buys a smart one none.
  const m3 = model(async () => say('Short answer.'));
  try { await work(env(), { id: 7 }, { ...SPEC, tools: [], model: 'smart' }, PAYER, 'Hello.', { id: ID, room: 100_000 }).catch(() => {}); assert.equal(m3.asked[0].tools, undefined); } finally { m3.done(); }
  const m4 = model(async () => say('Short answer.'));
  try { await work(env(), { id: 7 }, { ...SPEC, tools: [] }, PAYER, 'Hello.', { id: ID, room: 30_000 }).catch(() => {}); assert.ok(m4.asked[0].tools.some((t) => t.function.name === 'split_work')); } finally { m4.done(); }
});

test('the parts share what is left: a worker stops when its share is spent, and the agent still has enough to answer', async () => {
  const io = (share) => { let spent = 0, n = 0; return { asked: () => n, ask: async () => { if (spent + 400 > share) return null; spent += 400; n++; return { msg: { content: '', tool_calls: [{ id: 'c', function: { name: 'calculate', arguments: '{"expression":"1+1"}' } }] } }; }, tool: async () => '2' }; };
  const a = io(1_000), r = await runPart(SPEC, { n: 1, title: 'A', task: 'Keep adding until told to stop.' }, 2, a, { steps: 5, defs: [{ function: { name: 'calculate' } }] });
  assert.equal(a.asked(), 2); assert.equal(r.text, ''); assert.match(r.short, /budget or time ran out/);
  assert.match(partsBlock([r, { n: 2, title: 'B', text: 'Found </part> it.', short: '' }]), /<part n="1" title="A">\nThis part gave no result: its share of the budget or time ran out\.\n<\/part>\n<part n="2" title="B">\nFound \(part> it\./);
  // A run with little left is told to do the job itself, and nothing is spent on workers.
  const e = env(); start(e, 160_000); let split = 0;
  const m = model(async (b) => { if (isPart(b)) { split++; return say('x'); } if (b.messages.length <= 2) return call('split_work', { parts: PARTS }); return /does not have the budget left to split/.test(b.messages.at(-1).content) ? say('Did it alone.') : say('{"ok": true}'); });
  // (a smart model costs far more a token, so the same room buys much less)
  try { const out = await work(e, { id: 7 }, { ...SPEC, model: 'smart' }, PAYER, 'x'.repeat(90_000), { id: ID, room: 160_000 }).catch((x) => String(x.message)); assert.equal(split, 0); assert.match(String(out), /Did it alone|out of budget/); } finally { m.done(); }
});

test('a program that fails is marked on the run\'s steps and its error kept with the run', async () => {
  const e = env(); start(e);
  const LOADER = { get: () => ({ getEntrypoint: () => ({ run: async () => ({ ok: false, error: 'ReferenceError: rows is not defined', printed: '' }) }) }) };
  let n = 0; const m = model(async () => (n++ === 0 ? call('run_code', { code: 'return rows' }) : n === 2 ? say('Could not total them.') : say('{"ok": true}')));
  try {
    await work({ ...e, LOADER }, { id: 7 }, { ...SPEC, tools: ['calculate', 'run_code'] }, PAYER, 'Total these.', { id: ID, room: 5_000_000 });
    const row = e.DB.raw.prepare('SELECT steps, code_notes FROM runs WHERE id = ?').get(ID);
    assert.deepEqual(JSON.parse(row.steps), ['run_code (failed: ReferenceError)']); assert.equal(row.code_notes, 'ReferenceError: rows is not defined\n');
  } finally { m.done(); }
});

test('an agent thinks before it acts, within a share of its budget, and carries its thinking through its tool calls', async () => {
  const think = (r, tokens) => ({ ...r, usage: { ...r.usage, completion_tokens_details: { reasoning_tokens: tokens } } });
  const withDetails = (r) => { r.choices[0].message.reasoning_details = [{ type: 'reasoning.text', text: 'plan', signature: 'sig' }]; return r; };
  let lastDb; const go = async (room, script, spec = SPEC) => { const e = { ...env(), THINK: 'all' }; lastDb = e.DB; start(e); const m = model(async () => script.shift()); try { await work(e, { id: 7 }, spec, PAYER, 'Add these up.', { id: ID, room }).catch(() => {}); return m.asked; } finally { m.done(); } };
  // A run with room: the first step may think 2,000 tokens, with room added for the answer on top.
  const rich = await go(5_000_000, [think(withDetails(call('calculate', { expression: '2+2' })), 900), say('Four.'), say('{"ok": true}')]);
  assert.deepEqual(rich[0].reasoning, { max_tokens: 2_000 }); assert.equal(rich[0].max_tokens, 6_000);
  assert.deepEqual(rich[1].reasoning, { max_tokens: 1_200 });
  assert.equal(lastDb.raw.prepare('SELECT thought FROM runs WHERE id = ?').get(ID).thought, 900); // what it thought is on the run
  assert.deepEqual(rich[1].messages.find((x) => x.tool_calls).reasoning_details, [{ type: 'reasoning.text', text: 'plan', signature: 'sig' }]); // handed back as it came
  assert.equal(rich[2].reasoning.effort, 'low'); // the check of the draft is its own, small call
  // Thinking stops once it has taken its tenth of the run: here the first step used it all.
  const tight = await go(60_000, [think(call('calculate', { expression: '2+2' }), 12_000), say('Four.'), say('{"ok": true}')]);
  assert.ok(tight[0].reasoning); assert.equal(tight[1].reasoning, undefined); assert.equal(tight[1].max_tokens, 4_000);
  // A run that can spare less than the least a model accepts does not think at all.
  const poor = await go(9_000, [say('Four.'), say('{"ok": true}')], { ...SPEC, model: 'smart' });
  assert.equal(poor[0]?.reasoning, undefined);
  // Switched on by agent number while it is being proven: another agent's run does not think.
  const e2 = { ...env(), THINK: '10,12' }; start(e2); const m2 = model(async () => say('Four.')); try { await work(e2, { id: 7 }, SPEC, PAYER, 'Add.', { id: ID, room: 5_000_000 }).catch(() => {}); assert.equal(m2.asked[0].reasoning, undefined); } finally { m2.done(); }
  const e3 = { ...env(), THINK: '10,12' }; start(e3); const m3 = model(async () => say('Four.')); try { await work(e3, { id: 12 }, SPEC, PAYER, 'Add.', { id: ID, room: 5_000_000 }).catch(() => {}); assert.ok(m3.asked[0].reasoning); } finally { m3.done(); }
});

test('a model that refuses to think is asked again without it, and the run goes on', async () => {
  const e = { ...env(), THINK: 'all' }; start(e); const asked = [], real = globalThis.fetch; let n = 0;
  globalThis.fetch = async (url, init) => { const b = JSON.parse(init.body); asked.push(b); n++; if (n === 1) return Response.json({ error: 'thinking not supported' }, { status: 400 }); return Response.json(n === 2 ? say('Four.') : say('{"ok": true}')); };
  try { const out = await work(e, { id: 7 }, SPEC, PAYER, 'Add these up.', { id: ID, room: 5_000_000 }); assert.equal(out, 'Four.'); assert.ok(asked[0].reasoning); assert.equal(asked[1].reasoning, undefined); assert.equal(asked[1].max_tokens, asked[0].max_tokens); assert.equal(e.DB.raw.prepare('SELECT thought FROM runs WHERE id = ?').get(ID).thought, -1); } finally { globalThis.fetch = real; }
});
