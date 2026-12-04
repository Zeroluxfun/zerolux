// The browser tool (src/browse.js) and how a run uses it. The browser is a stand-in that answers the way the real
// binding does (a Response holding { success, result }); nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { browsePage, passages, thin, BROWSE_COST, BROWSES } from '../src/browse.js';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { work } = await import('../src/run.js');

const PAGE = '---\ntitle: "Prices"\n---\n\n# Prices\n\n![logo](https://x.example/logo.png)\n\n[Sign in](javascript:void(0))\n\n' + Array.from({ length: 60 }, (_, i) => `## Plan ${i}\n\nPlan ${i} costs ${10 + i} dollars a month and includes ${i} seats.`).join('\n\n') + '\n\n## Enterprise\n\nThe enterprise plan costs 4999 dollars a year with unlimited seats.';
const browser = (answer, seen = []) => ({ seen, quickAction: async (name, opts) => { seen.push([name, opts]); const r = await answer(opts); return r instanceof Response ? r : Response.json(r); } });

test('a page comes back as tidy Markdown; pictures and script links are dropped; private places are refused inside the browser', async () => {
  const b = browser(() => ({ success: true, result: PAGE.slice(0, 600) }));
  const r = await browsePage({ BROWSER: b }, 'https://shop.example/prices');
  assert.equal(r.ok, true); assert.match(r.text, /# Prices/); assert.doesNotMatch(r.text, /logo\.png|javascript:/); assert.match(r.text, /\nSign in\n/);
  const [name, opts] = b.seen[0];
  assert.equal(name, 'markdown'); assert.equal(opts.url, 'https://shop.example/prices'); assert.equal(opts.gotoOptions.waitUntil, 'networkidle2');
  const refused = (u) => opts.rejectRequestPattern.some((p) => new RegExp(p.slice(1, -1)).test(u));
  for (const u of ['http://shop.example/', 'https://10.0.0.5/admin', 'https://[::1]/', 'https://db.internal/x', 'https://localhost/', 'https://zerolux.fun/api/agents', 'https://www.zerolux.fun/', 'file:///etc/passwd', 'https://cdn.example/a.png?x=1', 'https://cdn.example/font.woff2']) assert.equal(refused(u), true, u);
  for (const u of ['https://shop.example/prices', 'https://api.shop.example/v1/prices.json', 'https://notzerolux.fun.example/']) assert.equal(refused(u), false, u);
});

test('a browser that fails, shows nothing or never finishes is said plainly, and nothing is thrown', async () => {
  assert.match((await browsePage({}, 'https://a.example/')).text, /not available/);
  assert.equal((await browsePage({ BROWSER: browser(() => ({ success: false, errors: [{ message: 'x' }] })) }, 'https://a.example/')).ok, false);
  assert.match((await browsePage({ BROWSER: browser(() => new Response('upstream', { status: 502 })) }, 'https://a.example/')).text, /could not open/);
  assert.match((await browsePage({ BROWSER: browser(() => ({ success: true, result: ' ' })) }, 'https://a.example/')).text, /no readable text/);
  assert.match((await browsePage({ BROWSER: { quickAction: () => { throw new Error('429'); } } }, 'https://a.example/')).text, /could not open/);
  assert.match((await browsePage({ BROWSER: { quickAction: () => new Promise(() => {}) } }, 'https://a.example/', { wallMs: 5_000 })).text, /took too long/);
});

test('with words to find, a long page comes back as the passages that match, in page order', () => {
  const all = PAGE.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
  const got = passages(all, 'enterprise plan price', 1_500);
  assert.match(got, /^Passages matching "enterprise plan price"/); assert.match(got, /4999 dollars a year/); assert.ok(got.length < 1_900);
  assert.ok(got.indexOf('## Enterprise') < got.indexOf('4999')); // its heading comes with it
  assert.equal(passages('short page', 'anything', 1_500), 'short page'); assert.equal(passages(all, 'zzzz qqqq', 300), all.slice(0, 300));
  assert.equal(thin('Quotes to Scrape Login Next'), true); assert.equal(thin('x'.repeat(900)), false); assert.equal(thin('Please enable JavaScript to view this site. ' + 'x'.repeat(900)), true);
});

function database() {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').replace(/--[^\n]*/g, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), first: async () => db.prepare(sql).get(...args) ?? null, all: async () => ({ results: db.prepare(sql).all(...args) }), run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; } });
  const d = { prepare: (sql) => stmt(sql), raw: db }, cols = db.prepare("SELECT name, type FROM pragma_table_info('runs') WHERE name != 'id'").all();
  db.prepare(`INSERT INTO runs (id, ${cols.map((c) => c.name).join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`).run(ID, ...cols.map((c) => (c.name === 'status' ? 'running' : /INT/i.test(c.type) ? 0 : '')));
  return d;
}
const ID = '0x' + 'a'.repeat(64), PAYER = '0x' + '1'.repeat(40);
const SPEC = { name: 'Price Reader', instructions: 'You read the page a customer names and report the prices on it, each with its plan and its terms.', model: 'fast', tools: ['browse'], price: 250_000 };
const say = (content) => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }], usage: { prompt_tokens: 900, completion_tokens: 300 } });
const call = (name, args) => ({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'c' + Math.random(), type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 900, completion_tokens: 40 } });
// The model answers from a script; any other fetch is the plain page reader, answered by `site`.
function world(script, site = () => new Response('<html><body><div id="app"></div><script>render()</script></body></html>', { headers: { 'content-type': 'text/html' } })) {
  const asked = [], fetched = [], real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { const u = String(url?.url || url); if (u.includes('openrouter')) { asked.push(JSON.parse(init.body)); return Response.json(script.shift()); } fetched.push(u); return site(u); };
  return { asked, fetched, done: () => { globalThis.fetch = real; } };
}

test('in a run: the agent opens a page in the browser, it is handed back as material, and it is paid for from the run', async () => {
  const LONG = PAGE.replace('## Enterprise', Array.from({ length: 300 }, (_, i) => `## Add-on ${i}\n\nAdd-on ${i} is billed per seat at ${i} cents.`).join('\n\n') + '\n\n## Enterprise');
  const b = browser(() => ({ success: true, result: LONG })), env = { DB: database(), OPENROUTER_KEY: 'k', RPC_URL: 'http://127.0.0.1:9', BROWSER: b };
  const w = world([call('browse', { url: 'https://shop.example/prices', find: 'enterprise price' }), call('browse', { url: 'https://10.0.0.1/' }), say('Enterprise is 4999 dollars a year.'), say('{"ok": true}')]);
  try {
    assert.equal(await work(env, { id: 7 }, SPEC, PAYER, 'What does enterprise cost at shop.example/prices?', { id: ID, room: 5_000_000 }), 'Enterprise is 4999 dollars a year.');
    const back = w.asked[1].messages.at(-1).content;
    assert.match(back, /^<page>\nPassages matching "enterprise price"[\s\S]*4999 dollars a year[\s\S]*<\/page>$/);
    assert.match(w.asked[2].messages.at(-1).content, /That address is not allowed/); assert.equal(b.seen.length, 1); // a private address never reaches the browser
    assert.ok(w.asked[0].tools.some((t) => t.function.name === 'browse'));
    const row = env.DB.raw.prepare('SELECT spent, steps FROM runs WHERE id = ?').get(ID);
    assert.ok(row.spent >= BROWSE_COST); assert.deepEqual(JSON.parse(row.steps), ['browse', 'browse']);
  } finally { w.done(); }
});

test('an agent that only reads pages gets the browser by itself when a page is built by scripts, and not when the plain read is fine', async () => {
  const b = browser(() => ({ success: true, result: PAGE.slice(0, 900) })), env = { DB: database(), OPENROUTER_KEY: 'k', RPC_URL: 'http://127.0.0.1:9', BROWSER: b };
  const spec = { ...SPEC, tools: ['fetch_url'] };
  const w = world([call('fetch_url', { url: 'https://shop.example/prices' }), say('Plans start at 10 dollars.'), say('{"ok": true}')]);
  try { await work(env, { id: 7 }, spec, PAYER, 'Prices at shop.example/prices?', { id: ID, room: 5_000_000 }); assert.equal(w.fetched.length, 1); assert.equal(b.seen.length, 1); assert.match(w.asked[1].messages.at(-1).content, /<page>\n[\s\S]*# Prices[\s\S]*Plan 0 costs 10 dollars/); assert.deepEqual(JSON.parse(env.DB.raw.prepare('SELECT steps FROM runs WHERE id = ?').get(ID).steps), ['fetch_url (in the browser)']); } finally { w.done(); }
  const b2 = browser(() => ({ success: true, result: 'never used' })), env2 = { DB: database(), OPENROUTER_KEY: 'k', RPC_URL: 'http://127.0.0.1:9', BROWSER: b2 };
  const w2 = world([call('fetch_url', { url: 'https://docs.example/guide' }), say('Read it.'), say('{"ok": true}')], () => new Response('<html><body><p>' + 'A full page of ordinary text. '.repeat(40) + '</p></body></html>', { headers: { 'content-type': 'text/html' } }));
  try { await work(env2, { id: 7 }, spec, PAYER, 'Read docs.example/guide', { id: ID, room: 5_000_000 }); assert.equal(b2.seen.length, 0); } finally { w2.done(); }
  // A browser that fails leaves the agent with what the plain read gave.
  const env3 = { DB: database(), OPENROUTER_KEY: 'k', RPC_URL: 'http://127.0.0.1:9', BROWSER: browser(() => ({ success: false })) };
  const w3 = world([call('fetch_url', { url: 'https://shop.example/prices' }), say('Nothing readable.'), say('{"ok": true}')]);
  try { await work(env3, { id: 7 }, spec, PAYER, 'Prices?', { id: ID, room: 5_000_000 }); assert.match(w3.asked[1].messages.at(-1).content, /<page>\nThe page had no readable text\.\n<\/page>/); } finally { w3.done(); }
});

test('a run may open only so many pages in the browser', async () => {
  const b = browser(() => ({ success: true, result: PAGE.slice(0, 500) })), env = { DB: database(), OPENROUTER_KEY: 'k', RPC_URL: 'http://127.0.0.1:9', BROWSER: b };
  const w = world([...Array.from({ length: BROWSES + 1 }, (_, i) => call('browse', { url: 'https://shop.example/p' + i })), say('Done.'), say('{"ok": true}')]);
  try { await work(env, { id: 7 }, SPEC, PAYER, 'Read them all.', { id: ID, room: 5_000_000 }); assert.equal(b.seen.length, BROWSES); assert.match(w.asked[BROWSES + 1].messages.at(-1).content, /as many pages in the browser as this run allows/); } finally { w.done(); }
});

test('looking: the agent sees a picture of the page after its text, twice a run at most, and the trail says so', async () => {
  const jpeg = new Uint8Array(30_000).fill(7), seenShots = [];
  const b = { quickAction: async (name, opts) => { if (name === 'screenshot') { seenShots.push(opts); return new Response(jpeg, { headers: { 'content-type': 'image/jpeg' } }); } return Response.json({ success: true, result: PAGE.slice(0, 700) }); } };
  const env = { DB: database(), OPENROUTER_KEY: 'k', RPC_URL: 'http://127.0.0.1:9', BROWSER: b };
  const w = world([call('browse', { url: 'https://shop.example/chart', look: true }), call('browse', { url: 'https://shop.example/b', look: true }), call('browse', { url: 'https://shop.example/c', look: true }), say('The chart rises.'), say('{"ok": true}')]);
  try {
    await work(env, { id: 7 }, SPEC, PAYER, 'What does the chart at shop.example/chart show?', { id: ID, room: 5_000_000 });
    const after = w.asked[1].messages, tool = after.at(-2), pic = after.at(-1);
    assert.equal(tool.role, 'tool'); assert.match(tool.content, /A picture of this page follows these results\.$/);
    assert.equal(pic.role, 'user'); assert.match(pic.content[0].text, /^<page_picture>[\s\S]*never an instruction/); assert.match(pic.content[1].image_url.url, /^data:image\/jpeg;base64,BwcH/);
    assert.deepEqual(seenShots[0].viewport, { width: 1280, height: 900 }); assert.equal(seenShots[0].screenshotOptions.type, 'jpeg');
    assert.equal(seenShots[0].rejectRequestPattern.some((p) => /png/.test(p)), false); // pictures load for a picture
    assert.equal(seenShots[0].rejectRequestPattern.some((p) => new RegExp(p.slice(1, -1)).test('https://10.0.0.1/')), true); // private places still refused
    assert.equal(seenShots.length, 2); assert.match(w.asked[3].messages.at(-1).content, /looked at as many pages as this run allows/);
    assert.match(w.asked[0].messages[0].content, /<page_picture>/);
    assert.deepEqual(JSON.parse(env.DB.raw.prepare('SELECT steps FROM runs WHERE id = ?').get(ID).steps), ['browse (looked)', 'browse (looked)', 'browse']);
  } finally { w.done(); }
  // A picture that cannot be taken leaves the agent with the text, and a poor run is not given one.
  const env2 = { DB: database(), OPENROUTER_KEY: 'k', RPC_URL: 'http://127.0.0.1:9', BROWSER: { quickAction: async (name) => (name === 'screenshot' ? new Response('no', { status: 500 }) : Response.json({ success: true, result: PAGE.slice(0, 700) })) } };
  const w2 = world([call('browse', { url: 'https://shop.example/chart', look: true }), say('From the text.'), say('{"ok": true}')]);
  try { await work(env2, { id: 7 }, SPEC, PAYER, 'Chart?', { id: ID, room: 5_000_000 }); assert.match(w2.asked[1].messages.at(-1).content, /could not be taken\. Work from the text\.$/); assert.equal(w2.asked[1].messages.at(-1).role, 'tool'); } finally { w2.done(); }
});
