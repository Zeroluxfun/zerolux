// The low-wallet alert (floatAlert in src/credits.js) sent to Telegram, and the bot's /id reply. Stand-ins only:
// the chain read and Telegram are answered by a replaced fetch, so nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { generatePrivateKey } from 'viem/accounts';
import { multicall3Abi, decodeFunctionData, encodeFunctionResult } from 'viem';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { floatAlert, sha, reserveCovers, pausedAlert, checkout } = await import('../src/credits.js');


function database() {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args) => ({ bind: (...a) => stmt(sql, a), async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; }, async first() { return db.prepare(sql).get(...args) ?? null; }, async all() { return { results: db.prepare(sql).all(...args) }; } });
  return { raw: db, prepare: (sql) => stmt(sql, []) };
}
const TOKEN = '123456:' + 'a'.repeat(30);
const env = (o = {}) => ({ DB: database(), STRIPE_KEY: 'sk_test_x', CARD_PAYER_KEY: generatePrivateKey(), RPC_URL: 'http://127.0.0.1:9/rpc', TELEGRAM_BOT_TOKEN: TOKEN, ALERT_TELEGRAM_CHAT: '4242424', ...o });
// Replaces fetch: the chain says the wallet holds `usdg` (in millionths), Telegram records what it is asked to send.
function world(usdg, ok = true) {
  const sent = [], real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url?.url || url), body = JSON.parse(init?.body || (url?.text ? await url.text() : '{}'));
    if (u.includes('api.telegram.org')) { sent.push({ method: u.split('/').pop(), ...body }); return Response.json({ ok, result: {} }); }
    // The reader bundles its reads through Multicall3, so the answer is one result per bundled read.
    const word = '0x' + BigInt(usdg).toString(16).padStart(64, '0');
    const call = (q) => { try { const n = decodeFunctionData({ abi: multicall3Abi, data: q.params[0].data }).args[0].length; return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: Array.from({ length: n }, () => ({ success: true, returnData: word })) }); } catch { return word; } };
    const one = (q) => ({ jsonrpc: '2.0', id: q.id, result: q.method === 'eth_chainId' ? '0x1237' : call(q) });
    return Response.json(Array.isArray(body) ? body.map(one) : one(body));
  };
  return { sent, done: () => { globalThis.fetch = real; } };
}

test('a low wallet sends one Telegram alert a day', async () => {
  const e = env(), w = world(2_000_000);
  try {
    assert.deepEqual(await floatAlert(e), { sent: true, low: true });
    assert.equal(w.sent.length, 1);
    assert.equal(w.sent[0].method, 'sendMessage');
    assert.equal(String(w.sent[0].chat_id), '4242424');
    assert.match(w.sent[0].text, /is low\. It holds \$2\.00 in USDG/);
    assert.deepEqual(await floatAlert(e), { sent: false, low: true });
    assert.equal(w.sent.length, 1);
  } finally { w.done(); }
});

test('a wallet that covers the credit sold sends nothing', async () => {
  const e = env(), w = world(70_000_000);
  try { assert.deepEqual(await floatAlert(e), { sent: false, low: false }); assert.equal(w.sent.length, 0); } finally { w.done(); }
});

test('a wallet over $5 still alerts when customers hold more credit than it has', async () => {
  const e = env(), w = world(8_000_000);
  e.DB.raw.prepare("INSERT INTO credit_events (id, account, kind, amount, created_at) VALUES ('top:x', ?, 'topup', 10000000, '2026-01-01T00:00:00.000Z')").run('a'.repeat(64));
  try { assert.equal((await floatAlert(e)).sent, true); assert.match(w.sent[0].text, /customers hold \$10\.00/); } finally { w.done(); }
});

test('an alert Telegram refused is tried again', async () => {
  const e = env(), w = world(1_000_000, false);
  try { assert.deepEqual(await floatAlert(e), { sent: false, low: true }); assert.deepEqual(await floatAlert(e), { sent: false, low: true }); assert.equal(w.sent.length, 2); } finally { w.done(); }
});

test('with nowhere to send it, nothing is tried', async () => {
  const w = world(0);
  try {
    assert.deepEqual(await floatAlert(env({ ALERT_TELEGRAM_CHAT: '' })), { sent: false });
    assert.deepEqual(await floatAlert(env({ TELEGRAM_BOT_TOKEN: '' })), { sent: false });
    assert.equal(alertChat(env({ ALERT_TELEGRAM_CHAT: 'not a chat' })), null);
    assert.equal(w.sent.length, 0);
  } finally { w.done(); }
});

test('the bot answers /id with the chat id, only for Telegram itself', async () => {
  const e = env(), w = world(0);
  const hook = (secret) => telegramHook(new Request('https://zerolux.fun/api/telegram/hook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret }, body: JSON.stringify({ message: { chat: { id: 987654321 }, text: '/id' } }) }), e);
  try {
    assert.equal((await hook('wrong')).status, 404);
    assert.equal(w.sent.length, 0);
    assert.equal((await hook((await sha('zerolux telegram hook|' + TOKEN)).slice(0, 48))).status, 200);
    assert.match(w.sent[0].text, /987654321/);
  } finally { w.done(); }
});

test('credit is sold only when the wallet covers unspent credit plus the purchase', async () => {
  const e = env();
  e.DB.raw.prepare("INSERT INTO credit_events (id, account, kind, amount, created_at) VALUES ('top:y', ?, 'topup', 10000000, '2026-01-01T00:00:00.000Z')").run('b'.repeat(64));
  e.DB.raw.prepare("INSERT INTO credit_events (id, account, kind, amount, created_at) VALUES ('run:y', ?, 'spend', -4000000, '2026-01-01T00:00:00.000Z')").run('b'.repeat(64));
  // Customers hold $6. A wallet with $11 covers a $5 purchase and not a $10 one; a wallet with $2 covers neither.
  let w = world(11_000_000);
  try { assert.equal(await reserveCovers(e, 5_000_000), true); assert.equal(await reserveCovers(e, 10_000_000), false); } finally { w.done(); }
  w = world(2_000_000);
  try { assert.equal(await reserveCovers(e, 1_000_000), false); } finally { w.done(); }
});

test('nothing is sold when the chain does not answer', async () => {
  const real = globalThis.fetch; globalThis.fetch = async () => { throw new Error('down'); };
  try { assert.equal(await reserveCovers(env(), 1_000_000), false); } finally { globalThis.fetch = real; }
});

test('a customer turned away sends an alert at once, then not again for fifteen minutes', async () => {
  const e = env(), w = world(2_000_000);
  e.DB.raw.prepare("INSERT INTO credit_events (id, account, kind, amount, created_at) VALUES ('top:z', ?, 'topup', 6000000, '2026-01-01T00:00:00.000Z')").run('c'.repeat(64));
  try {
    assert.equal(await pausedAlert(e, 'spend', 'They tried to pay $1.95 from their credit for a run of agent 49 and were told paying from credit is paused.'), true);
    assert.equal(w.sent.length, 1);
    assert.match(w.sent[0].text, /a customer was just turned away\. They tried to pay \$1\.95 .* holds \$2\.00 in USDG and customers hold \$6\.00 of unspent credit/);
    assert.equal(await pausedAlert(e, 'spend', 'again'), false); // the same kind, inside the quarter hour
    assert.equal(await pausedAlert(e, 'card', 'They tried to buy $10.00 of credit by card and were told card payment is paused.'), true); // another kind is its own notice
    assert.equal(w.sent.length, 2);
  } finally { w.done(); }
});

test('a card checkout refused for want of reserve alerts and still tells the customer it is paused', async () => {
  const e = env(), w = world(2_000_000);
  try {
    const res = await checkout(new Request('https://zerolux.fun/api/credits/checkout', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.4' }, body: JSON.stringify({ account: 'd'.repeat(64), pack: '10' }) }), e);
    assert.equal(res.status, 503); assert.match((await res.json()).error, /Card payment is paused/);
    assert.equal(w.sent.length, 1); assert.match(w.sent[0].text, /tried to buy \$10\.00 of credit by card/);
  } finally { w.done(); }
});

test('an alert that cannot be sent is tried again and never changes what the customer is told', async () => {
  const w = world(2_000_000, false);
  try { const e = env(); assert.equal(await pausedAlert(e, 'spend', 'x'), false); assert.equal(await pausedAlert(e, 'spend', 'x'), false); assert.equal(w.sent.length, 2); assert.equal(await pausedAlert(env({ ALERT_TELEGRAM_CHAT: '' }), 'spend', 'x'), false); } finally { w.done(); }
});
const { telegramHook, alertChat } = await import('../src/deliver.js');
