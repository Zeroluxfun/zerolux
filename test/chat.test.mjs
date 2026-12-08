// Talking to an agent in Telegram (src/chat.js): who may spend, what they are told, and what is refused before any
// money moves. The run path is not reached here (every case stops before payment), so nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { generatePrivateKey } from 'viem/accounts';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { parts, chatUpdate, chatChoose } = await import('../src/chat.js');
const { telegramHook, setDeliver } = await import('../src/deliver.js');
const { sha } = await import('../src/credits.js');

const TOKEN = '123456:' + 'A'.repeat(35), CODE = 'c'.repeat(64), ACCOUNT = await sha(CODE), SECRET = (await sha('zerolux telegram hook|' + TOKEN)).slice(0, 48);
function setup({ credit = 1_000_000 } = {}) {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').replace(/--[^\n]*/g, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), first: async () => db.prepare(sql).get(...args) ?? null, all: async () => ({ results: db.prepare(sql).all(...args) }), run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; } });
  db.prepare(`INSERT INTO agents (id, wallet, owner, name, spec, spec_hash, price, status, created_at, v) VALUES (10, ?, ?, 'Address Report', ?, 'h10', 50000, 'live', '2026-01-01T00:00:00Z', 2)`).run('0x' + '2'.repeat(40), '0x' + '3'.repeat(40), JSON.stringify({ name: 'Address Report', tools: [], model: 'fast' }));
  if (credit) db.prepare("INSERT INTO credit_events (id, account, kind, amount, ref, meta, state, created_at) VALUES ('top:usdg:x', ?, 'topup', ?, '0xabc', '{}', 'closed', '2026-12-01T00:00:00Z')").run(ACCOUNT, credit);
  const said = [], real = globalThis.fetch;
  globalThis.fetch = async (u, o) => { const method = String(u).split('/').pop(), body = JSON.parse(o?.body || '{}'); if (method === 'sendMessage') said.push(body); return Response.json({ ok: true, result: method === 'getMe' ? { username: 'zl_bot' } : {} }); };
  const env = { DB: { prepare: (sql) => stmt(sql), raw: db }, CARD_PAYER_KEY: generatePrivateKey(), TELEGRAM_BOT_TOKEN: TOKEN, OPERATOR_KEY: generatePrivateKey(), RPC_URL: 'http://127.0.0.1:9' };
  let n = 0;
  const hook = (chat, text, type = 'private') => telegramHook(new Request('https://zerolux.fun/api/telegram/hook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': SECRET }, body: JSON.stringify({ message: { message_id: ++n, chat: { id: chat, type }, text } }) }), env, null, { chatUpdate, chatChoose });
  const link = async (agent) => (await (await setDeliver(new Request('https://zerolux.fun/api/deliver', { method: 'POST', headers: { 'content-type': 'application/json', 'x-credits': CODE, 'cf-connecting-ip': '1.2.3.4' }, body: JSON.stringify({ telegram: 'link', ...(agent == null ? {} : { agent }) }) }), env)).json()).link.split('start=')[1];
  return { env, db, said, hook, link, last: () => said.at(-1)?.text || '', done: () => { globalThis.fetch = real; } };
}

test('an answer is cut into messages Telegram takes, at a paragraph where one is near', () => {
  assert.deepEqual(parts('short'), { parts: ['short'], cut: false });
  const long = parts('a'.repeat(3000) + '\n\n' + 'b'.repeat(3000));
  assert.equal(long.parts.length, 2); assert.equal(long.parts[0], 'a'.repeat(3000)); assert.equal(long.cut, false);
  const huge = parts('word '.repeat(5000)); assert.equal(huge.parts.length, 4); assert.equal(huge.cut, true); assert.ok(huge.parts.every((p) => p.length <= 3900));
});

test('a chat that is not connected to credit is told how, and can spend nothing', async () => {
  const w = setup();
  try {
    await w.hook(7, 'summarise this address'); assert.match(w.last(), /press "Chat in Telegram"/);
    await w.hook(7, '/start a10'); assert.match(w.last(), /To talk to Address Report here, open https:\/\/zerolux\.fun\/a\/10/);
    assert.equal(w.db.prepare('SELECT COUNT(*) AS n FROM tg_runs').get().n, 0);
  } finally { w.done(); }
});

test('the link from an agent\'s page connects a private chat, says the price, and never a group', async () => {
  const w = setup();
  try {
    const code = await w.link(10);
    await w.hook(-100, '/start ' + code, 'group'); assert.match(w.last(), /private chat/);
    assert.equal(w.db.prepare('SELECT tg_chat FROM routes').get().tg_chat, null);
    await w.hook(5, '/start ' + code);
    assert.match(w.last(), /You are talking to Address Report \(agent 10\)/); assert.match(w.last(), /costs \$0\.05 from your Zero Lux credit, and you have \$1\.00/);
    const r = w.db.prepare('SELECT * FROM routes').get(); assert.equal(r.tg_chat, '5'); assert.equal(r.tg_spend, 1); assert.equal(r.tg_agent, 10); assert.equal(r.tg_price, 50000); assert.equal(r.tg_code, null);
    await w.hook(6, '/start ' + code); assert.match(w.last(), /expired/); // a link is used once
  } finally { w.done(); }
});

test('a link made for results only does not let the chat spend', async () => {
  const w = setup();
  try {
    await w.hook(5, '/start ' + (await w.link()));
    assert.match(w.last(), /Results from your Zero Lux standing orders/); assert.equal(w.db.prepare('SELECT tg_spend FROM routes').get().tg_spend, 0);
    await w.hook(5, 'do some work'); assert.match(w.last(), /press "Chat in Telegram"/);
  } finally { w.done(); }
});

test('a price that went up, and credit that does not cover a run, are refused before anything is charged', async () => {
  const w = setup();
  try {
    await w.hook(5, '/start ' + (await w.link(10)));
    w.db.exec('UPDATE agents SET price = 80000 WHERE id = 10');
    await w.hook(5, 'report on 0xabc'); assert.match(w.last(), /price is now \$0\.08 a message\. It was \$0\.05/);
    await w.hook(5, '/agent 10'); assert.match(w.last(), /costs \$0\.08/);
    w.db.prepare("INSERT INTO credit_events (id, account, kind, amount, state, created_at) VALUES ('spent', ?, 'spend', -950000, 'closed', '2026-12-02T00:00:00Z')").run(ACCOUNT);
    await w.hook(5, 'report on 0xabc'); assert.match(w.last(), /Not enough credit: a message to Address Report costs \$0\.08 and you have \$0\.05/);
    await w.hook(5, '/balance'); assert.match(w.last(), /You have \$0\.05 of credit/);
    assert.equal(w.db.prepare('SELECT COUNT(*) AS n FROM tg_runs').get().n, 0);
    assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM credit_events WHERE id LIKE 'run:%'").get().n, 0);
  } finally { w.done(); }
});

test('one message at a time, a repeated message is not a second one, and /stop ends the right to spend', async () => {
  const w = setup();
  try {
    await w.hook(5, '/start ' + (await w.link(10)));
    w.db.prepare("INSERT INTO tg_runs (id, chat, account, agent_id, ticket, input, status, tries, lease, created_at) VALUES ('5:900', '5', ?, 10, 't', 'x', 'pending', 1, '2999-01-01T00:00:00Z', 'now')").run(ACCOUNT);
    await w.hook(5, 'another request'); assert.match(w.last(), /Still working on your last message/);
    const before = w.said.length;
    await chatUpdate(w.env, null, { message_id: 900, chat: { id: 5, type: 'private' }, text: 'x' }); assert.equal(w.said.length, before); // Telegram's second copy
    await w.hook(5, '/stop'); assert.match(w.last(), /can no longer spend your credit/);
    const r = w.db.prepare('SELECT tg_chat, tg_spend, tg_agent FROM routes').get(); assert.equal(r.tg_chat, null); assert.equal(r.tg_spend, 0); assert.equal(r.tg_agent, null);
    await w.hook(5, 'another request'); assert.match(w.last(), /press "Chat in Telegram"/);
  } finally { w.done(); }
});
