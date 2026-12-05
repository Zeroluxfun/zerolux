// Paying on Base (src/base.js). Coinbase's facilitator and the chain are stand-ins; nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { webcrypto } from 'node:crypto';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { getAddress, multicall3Abi, decodeFunctionData, encodeFunctionResult } from 'viem';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { baseOn, baseOffer, bazaar, resourceOf, cdpToken, readBase, baseRun, baseTick, accountOf, BASE, USDC_BASE } = await import('../src/base.js');
const { requirements } = await import('../src/run.js');

// A CDP key as the portal gives one: base64 of a 32-byte seed and its public key.
const pair = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
const jwk = await webcrypto.subtle.exportKey('jwk', pair.privateKey), un = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const SECRET = Buffer.concat([un(jwk.d), un(jwk.x)]).toString('base64');
const PAY_TO = getAddress('0x' + 'b'.repeat(40)), house = generatePrivateKey();
function database() {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').replace(/--[^\n]*/g, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), first: async () => db.prepare(sql).get(...args) ?? null, all: async () => ({ results: db.prepare(sql).all(...args) }), run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; } });
  return { prepare: (sql) => stmt(sql), raw: db };
}
const env = (over = {}) => ({ DB: database(), BASE_PAY_TO: PAY_TO, CDP_KEY_ID: 'key-1', CDP_KEY_SECRET: SECRET, CARD_PAYER_KEY: house, RPC_URL: 'http://127.0.0.1:9', TELEGRAM_BOT_TOKEN: '1:' + 'x'.repeat(24), ALERT_TELEGRAM_CHAT: '12345', ...over });
const AGENT = { id: 7, name: 'Page Briefing', price: 150000, v: 2, status: 'live', wallet: '0x' + '2'.repeat(40), created_at: '2026-01-01T00:00:00Z', spec: JSON.stringify({ tagline: 'Briefs you on any public page.', input_hint: 'A link to the page.' }) };
const buyer = '0x' + '5'.repeat(40);
const payment = (over = {}, a = {}) => ({ x402Version: 2, accepted: { scheme: 'exact', network: BASE, asset: USDC_BASE, amount: '150000', payTo: PAY_TO }, payload: { signature: '0x' + 'ab'.repeat(65), authorization: { from: buyer, to: PAY_TO, value: '150000', validAfter: '0', validBefore: '9999999999', nonce: '0x' + '9'.repeat(64), ...a } }, ...over });
const req = (p, body = { input: 'https://example.com' }) => new Request('https://zerolux.fun/a/7/run', { method: 'POST', headers: { 'content-type': 'application/json', 'payment-signature': btoa(JSON.stringify(p)) }, body: JSON.stringify(body) });
// The world outside: Coinbase's facilitator (scripted), the chain (the house wallet holds plenty), the alert chat.
function world(script = {}) {
  const calls = [], said = [], real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url?.url || url);
    if (u.includes('api.cdp.coinbase.com')) { const what = u.split('/').pop(), body = JSON.parse(init.body); calls.push({ what, body, auth: init.headers.authorization }); const r = (script[what] || (() => (what === 'verify' ? { isValid: true, payer: buyer } : { success: true, transaction: '0x' + 'c'.repeat(64), network: BASE, payer: buyer })))(body); if (r instanceof Error) throw r; return Response.json(r); }
    if (u.includes('api.telegram.org')) { said.push(JSON.parse(init.body).text); return Response.json({ ok: true, result: {} }); }
    const b = JSON.parse(init.body); const plenty = '0x' + (10n ** 12n).toString(16).padStart(64, '0');
    // (the chain reader bundles its reads through Multicall3: each bundled read is answered with a large balance)
    const call = (x) => { try { const d = decodeFunctionData({ abi: multicall3Abi, data: x.params[0].data }); return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: d.args[0].map(() => ({ success: true, returnData: plenty })) }); } catch { return plenty; } };
    const one = (x) => ({ jsonrpc: '2.0', id: x.id, result: x.method === 'eth_chainId' ? '0x1237' : call(x) });
    return Response.json(Array.isArray(b) ? b.map(one) : one(b));
  };
  return { calls, said, done: () => { globalThis.fetch = real; } };
}

test('it is off unless the receiving address and both parts of the key are set, and then every agent offers Base first', () => {
  assert.equal(baseOn(env()), true); for (const k of ['BASE_PAY_TO', 'CDP_KEY_ID', 'CDP_KEY_SECRET']) assert.equal(baseOn(env({ [k]: '' })), false);
  assert.deepEqual(baseOffer(env(), AGENT), { scheme: 'exact', network: 'eip155:8453', amount: '150000', asset: USDC_BASE, payTo: PAY_TO, maxTimeoutSeconds: 600, extra: { name: 'USD Coin', version: '2' } });
  const b = bazaar(AGENT);
  assert.deepEqual(b.info.input, { type: 'http', method: 'POST', bodyType: 'json', body: { input: 'A link to the page.' } }); assert.equal(b.schema.properties.input.additionalProperties, false);
  for (const k of b.schema.properties.input.required) assert.ok(k in b.info.input); // the example fits its own schema
  const r = resourceOf(AGENT, 'https://zerolux.fun/a/7/run'); assert.equal(r.description, 'Page Briefing: Briefs you on any public page.'); assert.equal(r.serviceName, 'Page Briefing'); assert.equal(resourceOf({ ...AGENT, name: 'Robinhood Chain Address Report for Everyone' }, 'https://x/').serviceName, 'Robinhood Chain Address Report');
  assert.equal(requirements(AGENT, 'https://zerolux.fun/a/7/run').accepts[0].network, 'eip155:4663'); // what our own page and SDK sign against is unchanged
});

test('a token for Coinbase is signed by the key, names the one call, and lasts two minutes', async () => {
  const t = await cdpToken(env(), 'POST', '/platform/v2/x402/settle', 1_800_000_000_000), [h, b, s] = t.split('.'), dec = (x) => JSON.parse(un(x).toString());
  assert.deepEqual({ ...dec(h), nonce: 0 }, { alg: 'EdDSA', typ: 'JWT', kid: 'key-1', nonce: 0 });
  assert.deepEqual(dec(b), { sub: 'key-1', iss: 'cdp', aud: ['cdp_service'], nbf: 1_800_000_000, exp: 1_800_000_120, uri: 'POST api.cdp.coinbase.com/platform/v2/x402/settle' });
  assert.equal(await webcrypto.subtle.verify('Ed25519', pair.publicKey, un(s), new TextEncoder().encode(h + '.' + b)), true);
  await assert.rejects(() => cdpToken(env({ CDP_KEY_SECRET: btoa('too short') }), 'POST', '/x'), /Ed25519/);
});

test('only a payment for Base is read here; any other is left to the ordinary path', () => {
  assert.equal(readBase(new Request('https://zerolux.fun/a/7/run', { method: 'POST' })), null);
  assert.equal(readBase(req({ ...payment(), accepted: { network: 'eip155:4663' } })), null);
  assert.match(readBase(req(payment({}, { nonce: '0x12' }))).error, /missing fields/);
  const got = readBase(req(payment())); assert.equal(got.a.from, buyer); assert.match(got.key, /^0x[0-9a-f]{64}$/);
});

test('the USDC is settled on Base first, then the house wallet pays the agent, once, however often the request is sent', async () => {
  const e = env(), w = world();
  try {
    const r1 = req(payment()), out = await baseRun(r1, e, AGENT, 'https://example.com', readBase(r1));
    assert.equal(out.reply ? JSON.stringify(await out.reply.json()) : undefined, undefined); assert.deepEqual(w.calls.map((c) => c.what), ['verify', 'settle']);
    assert.match(w.calls[0].auth, /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/); assert.equal(w.calls[1].body.x402Version, 2);
    assert.deepEqual(w.calls[1].body.paymentRequirements, baseOffer(e, AGENT)); assert.ok(w.calls[1].body.paymentPayload.extensions.bazaar.info); assert.equal(w.calls[1].body.paymentPayload.resource.url, 'https://zerolux.fun/a/7/run');
    assert.deepEqual(out.base, { tx: '0x' + 'c'.repeat(64), payer: buyer });
    // What the run path is handed is a USDG payment from the house wallet to the agent's wallet for exactly its price.
    assert.equal(out.pay.to, AGENT.wallet); assert.equal(out.pay.value, 150000n); assert.equal(out.pay.from, privateKeyToAccount(house).address);
    const rows = e.DB.raw.prepare('SELECT kind, amount, state FROM credit_events WHERE account = ? ORDER BY created_at, kind DESC').all(accountOf(buyer));
    assert.deepEqual(rows.map((r) => [r.kind, r.amount]).sort(), [['spend', -150000], ['topup', 150000]]);
    assert.equal(e.DB.raw.prepare('SELECT state FROM base_payments').get().state, 'settled');
    // The same request again (a client picking its run back up): nothing is asked of Coinbase, nothing is credited twice.
    const r2 = req(payment()), again = await baseRun(r2, e, AGENT, 'https://example.com', readBase(r2));
    assert.equal(w.calls.length, 2); assert.equal(again.pay.nonce, out.pay.nonce); assert.equal(e.DB.raw.prepare("SELECT COUNT(*) AS n FROM credit_events WHERE kind = 'topup'").get().n, 1);
  } finally { w.done(); }
});

test('nothing reaches an agent for a payment that is wrong, does not check out, or does not settle', async () => {
  const run = async (p, script, agent = AGENT, input = 'work', e = env()) => { const w = world(script); try { const r = req(p), out = await baseRun(r, e, agent, input, readBase(r)); return { out, w, e, body: out.reply ? await out.reply.json() : null, status: out.reply?.status }; } finally { w.done(); } };
  const noCredit = (x) => assert.equal(x.e.DB.raw.prepare('SELECT COUNT(*) AS n FROM credit_events').get().n, 0);
  let x = await run(payment({}, { value: '100' })); assert.match(x.body.error, /not for this agent's price/); assert.equal(x.w.calls.length, 0); noCredit(x);
  x = await run(payment({}, { to: '0x' + '6'.repeat(40) })); assert.match(x.body.error, /not for this agent's price/); assert.equal(x.w.calls.length, 0);
  x = await run(payment(), {}, AGENT, '  '); assert.equal(x.status, 400); assert.equal(x.w.calls.length, 0); // no work: nothing is even checked
  x = await run(payment(), {}, { ...AGENT, status: 'paused' }); assert.equal(x.status, 409); assert.equal(x.w.calls.length, 0);
  x = await run(payment(), { verify: () => ({ isValid: false, invalidReason: 'insufficient_funds' }) }); assert.match(x.body.error, /did not check out \(insufficient_funds\)/); assert.deepEqual(x.w.calls.map((c) => c.what), ['verify']); noCredit(x);
  x = await run(payment(), { settle: () => ({ success: false, errorReason: 'invalid_transaction_state', transaction: '' }) }); assert.equal(x.status, 402); assert.match(x.body.error, /did not settle/); noCredit(x);
  x = await run(payment(), { settle: () => new Error('timeout') }); assert.equal(x.status, 503); assert.match(x.body.error, /will not be charged twice/); noCredit(x); assert.equal(x.e.DB.raw.prepare('SELECT state FROM base_payments').get().state, 'unsettled');
  x = await run(payment(), {}, AGENT, 'work', env({ CDP_KEY_ID: '' })); assert.equal(x.status, 400); assert.match(x.body.error, /not switched on/);
  // A payment made for one agent cannot be spent on another.
  const e = env(); await run(payment(), {}, AGENT, 'work', e); x = await run(payment(), {}, { ...AGENT, id: 8 }, 'work', e); assert.match(x.body.error, /another agent/);
});

test('credit left on a Base payer with no run open is owed back, and the alert chat is told once a day', async () => {
  const e = env(), w = world();
  try {
    assert.deepEqual(await baseTick(e), { owed: 0 });
    e.DB.raw.prepare("INSERT INTO credit_events (id, account, kind, amount, ref, state, created_at) VALUES ('base:x', ?, 'topup', 150000, '0xabc', 'closed', 'now')").run(accountOf(buyer));
    assert.deepEqual(await baseTick(e), { owed: 1 }); assert.match(w.said[0], /owed USDC back on Base[\s\S]*0x5555[\s\S]*\$0\.15/);
    await baseTick(e); assert.equal(w.said.length, 1);
    assert.deepEqual(await baseTick(env({ BASE_PAY_TO: '' })), { owed: 0 });
  } finally { w.done(); }
});
