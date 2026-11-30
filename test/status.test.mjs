// The status page's data (src/status.js): the live checks, the uptime record and the payments feed. Stand-ins only:
// the chain is answered by a replaced fetch and the database is in memory, so nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { status, beat, uptimeDays, _reset } = await import('../src/status.js');

function database() {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args) => ({ sql, args, bind: (...a) => stmt(sql, a), async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; }, async first() { return db.prepare(sql).get(...args) ?? null; }, async all() { return { results: db.prepare(sql).all(...args) }; } });
  return { raw: db, prepare: (sql) => stmt(sql, []), batch: async (list) => { for (const s of list) await s.run(); } };
}
const HOUSE = '0x' + 'aa'.repeat(20), OWNER = '0x' + 'bb'.repeat(20), BUYER = '0x' + 'cc'.repeat(20), W1 = '0x' + '11'.repeat(20), W2 = '0x' + '22'.repeat(20);
const env = () => ({ DB: database(), RPC_URL: 'http://127.0.0.1:9/rpc', HOUSE_PAYERS: HOUSE });
// Replaces fetch: the chain answers with block 1,234,567, or does not answer at all.
function world(up = true) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (!up) throw new Error('down');
    const body = JSON.parse(init?.body || '{}');
    const one = (q) => ({ jsonrpc: '2.0', id: q.id, result: q.method === 'eth_chainId' ? '0x1237' : { number: '0x12d687', timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16), hash: '0x' + '0'.repeat(64), transactions: [] } });
    return Response.json(Array.isArray(body) ? body.map(one) : one(body));
  };
  return () => { globalThis.fetch = real; };
}
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const id = (n) => '0x' + String(n).padStart(64, '0');
function seed(e) {
  const agent = (n, name, wallet) => { const cols = e.DB.raw.prepare('PRAGMA table_info(agents)').all(), row = { id: n, name, owner: OWNER, wallet, created_at: ago(9000) };
    const need = cols.filter((c) => c.notnull && c.dflt_value == null && !(c.name in row)); for (const c of need) row[c.name] = /INT/i.test(c.type) ? 0 : '{}';
    if (cols.some((c) => c.name === 'spec_hash')) row.spec_hash = 'h' + n;
    const k = Object.keys(row); e.DB.raw.prepare(`INSERT INTO agents (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...Object.values(row)); };
  agent(1, 'Auditor', W1); agent(2, 'Translator', W2);
  const run = (n, agentId, payer, paid, st, min, more = {}) => e.DB.raw.prepare("INSERT INTO runs (id, agent_id, payer, nonce, paid, budget, valid_before, from_block, pay_tx, status, bucket, created_at, paid_at, finished_at, parent) VALUES (?, ?, ?, 'n', ?, ?, 0, 0, ?, ?, 'b', ?, ?, ?, ?)")
    .run(id(n), agentId, payer, paid, paid, '0x' + 'f'.repeat(64), st, ago(min), ago(min), ['paid', 'running'].includes(st) ? null : ago(min - 1), more.parent || null);
  run(1, 1, BUYER, 500_000, 'billed', 50);            // a customer
  run(2, 1, HOUSE, 150_000, 'billed', 40);            // a Zero Lux test wallet
  run(3, 2, W1, 100_000, 'billed', 30, { parent: id(1) }); // agent 1 hiring agent 2
  run(4, 1, OWNER, 200_000, 'ran', 20);               // the owner paying their own agent
  run(5, 1, BUYER, 300_000, 'refunded', 10);          // refunded: in the feed, not in the totals
  run(6, 2, BUYER, 250_000, 'paid', 2);               // being worked on now
  run(7, 2, BUYER, 250_000, 'void', 1);               // never paid: nowhere
  run(8, 1, HOUSE, 400_000, 'billed', 5);             // a free sample
  e.DB.raw.prepare("INSERT INTO credit_events (id, account, kind, amount, meta, created_at) VALUES (?, 'x', 'spend', -400000, '{\"sample\":1}', ?)").run('run:' + id(8), ago(5));
  e.DB.raw.prepare("INSERT INTO tool_payments (run, agent_id, tool, host, pay_to, amount, nonce, status, tx, at) VALUES (?, 1, 'prices', 'api.example.com', ?, 20000, 'n', 'delivered', NULL, ?)").run(id(1), BUYER, ago(49));
  return e;
}

test('the feed lists payments newest first and says who paid each', async () => {
  const e = seed(env()), done = world(); _reset();
  try {
    const res = await status(e), s = await res.json();
    assert.equal(res.status, 200);
    assert.deepEqual(s.feed.map((f) => [f.type, f.kind, f.outcome, f.paid]), [
      ['run', 'customer', 'working', '250000'], ['run', 'sample', 'delivered', '400000'], ['run', 'customer', 'refunded', '300000'], ['run', 'owner', 'delivered', '200000'],
      ['run', 'agent', 'delivered', '100000'], ['run', 'zerolux', 'delivered', '150000'], ['tool', 'tool', 'delivered', '20000'], ['run', 'customer', 'delivered', '500000']]);
    assert.equal(s.feed[4].payer_agent_id, 1);
    assert.equal(s.feed[0].has_receipt, false); assert.equal(s.feed[2].has_receipt, true);
    assert.ok(!JSON.stringify(s).includes(id(7).slice(2)), 'a payment that never arrived is not shown');
    // Delivered runs only: 500000 + 150000 + 100000 + 200000 + 400000.
    assert.deepEqual([s.totals.payments, s.totals.paid, s.totals.payments_24h, s.totals.payers, s.totals.agents], [5, '1350000', 5, 2, 2]);
    assert.deepEqual(s.totals.by_payer, { customer: { payments: 1, paid: '500000' }, zerolux: { payments: 1, paid: '150000' }, agent: { payments: 1, paid: '100000' }, owner: { payments: 1, paid: '200000' }, sample: { payments: 1, paid: '400000' } });
    assert.deepEqual([s.last_30_days.delivered, s.last_30_days.refunded, s.last_30_days.kept, s.last_30_days.median_seconds], [5, 1, 0, 60]);
    assert.equal(s.last_30_days.daily.length, 30); assert.equal(s.last_30_days.daily.reduce((t, d) => t + d.payments, 0), 5);
  } finally { done(); }
});

test('every part reports, and a run waiting too long is flagged', async () => {
  const e = seed(env()), done = world(); _reset();
  try {
    let s = await (await status(e)).json();
    const by = (s) => Object.fromEntries(s.checks.map((c) => [c.id, c.state]));
    assert.deepEqual(by(s), { site: 'ok', database: 'ok', chain: 'ok', runs: 'ok', billing: 'ok', check: 'unknown' });
    assert.equal(s.state, 'ok'); assert.match(s.checks[2].detail, /Block 1,234,567/); assert.match(s.checks[3].detail, /1 in progress/);
    e.DB.raw.prepare("UPDATE runs SET paid_at = ? WHERE status = 'paid'").run(ago(40)); _reset();
    s = await (await status(e)).json();
    assert.equal(by(s).runs, 'degraded'); assert.equal(s.state, 'degraded');
  } finally { done(); }
});

test('a chain that does not answer is reported as down and is not counted as an up check', async () => {
  const e = seed(env()); _reset();
  let done = world(false);
  try {
    await beat(e);
    const s = await (await status(e)).json();
    assert.equal(s.state, 'down'); assert.equal(s.checks.find((c) => c.id === 'chain').state, 'down');
    assert.equal(s.checks.find((c) => c.id === 'check').state, 'ok');
    assert.equal(s.uptime.days.at(-1).checks, 0); assert.equal(s.uptime.days.at(-1).up, 0);
    assert.equal(s.uptime.days.at(-2).up, null, 'no figure for a day before the record began');
  } finally { done(); }
  done = world(); _reset();
  try { await beat(e); const s = await (await status(e)).json(); assert.equal(s.state, 'ok'); assert.equal(s.uptime.days.at(-1).checks, 1); assert.ok(s.uptime.since); } finally { done(); }
});

test('uptime is the share of five-minute checks that answered, from the first check on', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const days = uptimeDays(new Map([['beat:first', '2026-12-08T12:00:00.000Z'], ['beat:c:2026-12-08', '144'], ['beat:c:2026-12-09', '144'], ['beat:c:2026-12-10', '500']]), now);
  assert.equal(days.length, 90);
  assert.deepEqual(days.slice(-4).map((d) => [d.day, d.up, d.expected]), [['2026-12-07', null, 0], ['2026-12-08', 100, 144], ['2026-12-09', 50, 288], ['2026-12-10', 100, 144]]);
});

test('with the database down the page still gets an answer', async () => {
  const e = env(), done = world(); _reset();
  e.DB.prepare = () => { throw new Error('gone'); };
  try { const s = await (await status(e)).json(); assert.equal(s.state, 'down'); assert.equal(s.checks.find((c) => c.id === 'database').state, 'down'); assert.deepEqual(s.feed, []); } finally { done(); }
});
