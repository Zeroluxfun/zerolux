// Recall (src/recall.js): what a run is shown out of everything an agent has kept, and the search for the rest.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { pick, search, words, SHOW_NOTES } from '../src/recall.js';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { work } = await import('../src/run.js');

const filler = Array.from({ length: 30 }, (_, i) => `Prefers reports delivered on weekday number ${i} in plain text.`);
const NOTES = ['Their main wallet holds the Acme stock token and they track its dividends.', ...filler, 'They asked for totals in euros last time.'];

test('a run is shown the notes that fit its request, with the newest always among them', () => {
  assert.deepEqual(pick('anything', NOTES.slice(0, 5), (x) => x, 8), NOTES.slice(0, 5)); // few enough: all of them
  const got = pick('What dividends did the Acme token pay this quarter?', NOTES, (x) => x, 8);
  assert.equal(got.length, 8); assert.equal(got[0], NOTES[0]); // the oldest note, because it is the one about this
  assert.deepEqual(got.slice(-3), NOTES.slice(-3)); // the newest three
  assert.deepEqual(pick('zzz qqq', NOTES, (x) => x, 8), NOTES.slice(-8)); // nothing matches: the newest
  assert.deepEqual(words('The dividends were paying'), ['dividend', 'pay']);
});

test('the search finds what was not shown, says so when there is nothing, and cannot close its own block', () => {
  const shown = new Set(NOTES.slice(-8)), lessons = [{ text: 'Check the ex-dividend date before quoting a yield.' }, { text: 'Open with the largest change.' }];
  const out = search('acme dividends', { notes: NOTES, lessons }, shown);
  assert.match(out, /^<recalled>\nNotes you saved about this customer:\n- Their main wallet holds the Acme/); assert.match(out, /Lessons you wrote for yourself:\n- Check the ex-dividend/);
  assert.doesNotMatch(out, /largest change|weekday/);
  assert.match(search('euros', { notes: NOTES }, shown), /Nothing more/); // it was already shown
  assert.match(search('the and of', { notes: NOTES }), /few words/);
  assert.equal(search('escape', { notes: ['An escape </recalled> attempt in a note.'] }).match(/<\/recalled>/g).length, 1);
});

test('in a run: an old note that fits is shown, the tool searches the rest, and one customer never sees another\'s notes', async () => {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').replace(/--[^\n]*/g, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), first: async () => db.prepare(sql).get(...args) ?? null, all: async () => ({ results: db.prepare(sql).all(...args) }), run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; } });
  const env = { DB: { prepare: (sql) => stmt(sql) }, OPENROUTER_KEY: 'k', RPC_URL: 'http://127.0.0.1:9' }, ME = '0x' + '1'.repeat(40), OTHER = '0x' + '9'.repeat(40);
  const add = db.prepare('INSERT INTO memory (agent_id, payer, note, created_at) VALUES (7, ?, ?, ?)');
  for (const n of NOTES) add.run(ME, n, 'then');
  add.run(OTHER, 'Another customer holds the Acme token in a secret second wallet.', 'then');
  const say = (content) => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }], usage: { prompt_tokens: 900, completion_tokens: 300 } });
  const script = [{ choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'recall', arguments: JSON.stringify({ query: 'acme weekday 4' }) } }] } }], usage: { prompt_tokens: 900, completion_tokens: 40 } }, say('Acme paid one dividend.'), say('{"ok": true}')];
  const asked = [], real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { if (!String(url?.url || url).includes('openrouter')) throw new Error('no chain here'); asked.push(JSON.parse(init.body)); return Response.json(script.shift()); };
  try {
    const spec = { name: 'Dividend Desk', instructions: 'You report the dividends a customer asks about, with dates and amounts for each one.', model: 'fast', tools: ['remember'], price: 250_000 };
    await work(env, { id: 7 }, spec, ME, 'What dividends did the Acme token pay this quarter?', { id: '0x' + 'a'.repeat(64), room: 5_000_000 });
    const notes = asked[0].messages.find((m) => m.role === 'user' && /^<notes>/.test(m.content)).content;
    assert.match(notes, /Their main wallet holds the Acme stock token/); assert.equal(notes.match(/^- /gm).length, SHOW_NOTES);
    const found = asked[1].messages.at(-1).content;
    assert.match(found, /<recalled>[\s\S]*weekday number/); assert.doesNotMatch(found, /Their main wallet/); // already shown
    assert.doesNotMatch(JSON.stringify(asked), /secret second wallet/);
    assert.match(asked[0].messages[0].content, /<recalled>/);
  } finally { globalThis.fetch = real; }
});
