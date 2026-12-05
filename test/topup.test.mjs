// Buying credit with USDG (src/topup.js). The chain and the sender are stand-ins; nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { multicall3Abi, decodeFunctionData, encodeFunctionResult } from 'viem';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { usdgTopup } = await import('../src/topup.js');
const { USDG_DOMAIN } = await import('../src/chain.js');

const house = generatePrivateKey(), HOUSE = privateKeyToAccount(house).address, buyer = privateKeyToAccount(generatePrivateKey());
const ACCOUNT = 'a'.repeat(64), OTHER = 'b'.repeat(64), TX = '0x' + 'c'.repeat(64);
function database() {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').replace(/--[^\n]*/g, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), first: async () => db.prepare(sql).get(...args) ?? null, all: async () => ({ results: db.prepare(sql).all(...args) }), run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; } });
  return { prepare: (sql) => stmt(sql), raw: db };
}
// The sender answers from `send`; the chain says the house wallet holds plenty (so all unspent credit is covered).
function world(send = async () => ({ ok: true, stage: 'mined', hash: TX })) {
  const sentCalls = [], real = globalThis.fetch;
  const env = { DB: database(), CARD_PAYER_KEY: house, RPC_URL: 'http://127.0.0.1:9', SIGNER: { idFromName: () => 'x', get: () => ({ send: async (call) => { sentCalls.push(call); return send(call); } }) } };
  globalThis.fetch = async (url, init) => { const b = JSON.parse(init.body), plenty = '0x' + (10n ** 12n).toString(16).padStart(64, '0'); const call = (x) => { try { const d = decodeFunctionData({ abi: multicall3Abi, data: x.params[0].data }); return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: d.args[0].map(() => ({ success: true, returnData: plenty })) }); } catch { return plenty; } }; const one = (x) => ({ jsonrpc: '2.0', id: x.id, result: x.method === 'eth_chainId' ? '0x1237' : x.method === 'eth_blockNumber' ? '0x100' : x.method === 'eth_getLogs' ? [] : call(x) }); return Response.json(Array.isArray(b) ? b.map(one) : one(b)); };
  return { env, sentCalls, done: () => { globalThis.fetch = real; } };
}
const signed = async (usd, over = {}, who = buyer) => {
  const a = { from: who.address, to: HOUSE, value: String(usd * 1_000_000), validAfter: '0', validBefore: String(Math.floor(Date.now() / 1000) + 600), nonce: '0x' + '7'.repeat(64), ...over };
  const signature = await who.signTypedData({ domain: USDG_DOMAIN, types: { TransferWithAuthorization: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }] }, primaryType: 'TransferWithAuthorization', message: { ...a, value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore) } });
  return { authorization: a, signature };
};
const post = (env, body) => usdgTopup(new Request('https://zerolux.fun/api/credits/usdg', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), env).then(async (r) => ({ status: r.status, ...(await r.json()) }));
const credit = (env, account = ACCOUNT) => env.DB.raw.prepare('SELECT COALESCE(SUM(amount), 0) AS n FROM credit_events WHERE account = ?').get(account).n;

test('the first step says what to sign: exactly that amount, to the wallet that pays agents', async () => {
  const w = world();
  try {
    const t = await post(w.env, { account: ACCOUNT, usd: 5 });
    assert.equal(t.pay_to, HOUSE); assert.equal(t.value, '5000000'); assert.equal(t.sign.primaryType, 'TransferWithAuthorization'); assert.equal(t.sign.domain.chainId, 4663);
    for (const bad of [{ account: ACCOUNT, usd: 3 }, { account: 'me', usd: 5 }, { usd: 5 }]) assert.equal((await post(w.env, bad)).status, 400);
    assert.equal((await post({ ...w.env, CARD_PAYER_KEY: '' }, { account: ACCOUNT, usd: 5 })).status, 503);
  } finally { w.done(); }
});

test('a signed transfer is sent to the chain and becomes credit once, however often it is presented', async () => {
  const w = world();
  try {
    const p = await signed(5), r = await post(w.env, { account: ACCOUNT, usd: 5, ...p });
    assert.equal(r.ok, true); assert.equal(r.credit, '5000000'); assert.equal(r.balance, '5000000'); assert.equal(r.transaction, TX);
    assert.equal(w.sentCalls.length, 1); assert.equal(w.sentCalls[0].functionName, 'transferWithAuthorization'); assert.deepEqual(w.sentCalls[0].args.slice(0, 3), [buyer.address, HOUSE, 5_000_000n]);
    const again = await post(w.env, { account: ACCOUNT, usd: 5, ...p }); assert.equal(again.ok, true); assert.equal(w.sentCalls.length, 1); assert.equal(credit(w.env), 5_000_000);
    // The same signed transfer cannot be claimed by another account.
    const stolen = await post(w.env, { account: OTHER, usd: 5, ...p }); assert.equal(stolen.status, 409); assert.equal(credit(w.env, OTHER), 0);
  } finally { w.done(); }
});

test('nothing is credited for a transfer that is for another amount or receiver, is not signed by the payer, or is out of time', async () => {
  const w = world();
  try {
    const nothing = async (body, status, re) => { const r = await post(w.env, body); assert.equal(r.status, status); if (re) assert.match(r.error, re); assert.equal(credit(w.env), 0); };
    await nothing({ account: ACCOUNT, usd: 10, ...(await signed(5)) }, 400, /not 10 dollars/);
    await nothing({ account: ACCOUNT, usd: 5, ...(await signed(5, { to: buyer.address })) }, 400, /not 5 dollars of USDG to/);
    const p = await signed(5); await nothing({ account: ACCOUNT, usd: 5, authorization: { ...p.authorization, from: HOUSE }, signature: p.signature }, 400, /not from the paying wallet/);
    await nothing({ account: ACCOUNT, usd: 5, ...(await signed(5, { validBefore: String(Math.floor(Date.now() / 1000) - 5) })) }, 400, /valid now/);
    await nothing({ account: ACCOUNT, usd: 5, ...(await signed(5, { validBefore: String(Math.floor(Date.now() / 1000) + 86_400) })) }, 400, /at most 15 minutes/);
    await nothing({ account: ACCOUNT, usd: 5, authorization: { from: buyer.address }, signature: '0x12' }, 400, /missing fields/);
    assert.equal(w.sentCalls.length, 0);
  } finally { w.done(); }
});

test('a transfer the chain refuses, or does not confirm, gives no credit; an account cannot pass 100 dollars', async () => {
  let w = world(async () => ({ ok: false, stage: 'revert', error: 'insufficient' }));
  try { const r = await post(w.env, { account: ACCOUNT, usd: 5, ...(await signed(5)) }); assert.equal(r.status, 402); assert.match(r.error, /may not hold enough USDG/); assert.equal(credit(w.env), 0); } finally { w.done(); }
  w = world(async () => ({ ok: false, stage: 'wait', hash: TX }));
  try {
    const p = await signed(5), r = await post(w.env, { account: ACCOUNT, usd: 5, ...p }); assert.equal(r.status, 503); assert.equal(r.again, true); assert.equal(credit(w.env), 0);
    // Sent again while the chain shows no such transfer: it is not sent a second time until the chain can be asked... and here it is sent again only because nothing landed.
    assert.equal(w.env.DB.raw.prepare('SELECT state FROM usdg_topups').get().state, 'sent');
  } finally { w.done(); }
  w = world();
  try { w.env.DB.raw.prepare("INSERT INTO credit_events (id, account, kind, amount, state, created_at) VALUES ('x', ?, 'topup', 99000000, 'closed', 'now')").run(ACCOUNT); const r = await post(w.env, { account: ACCOUNT, usd: 5, ...(await signed(5)) }); assert.equal(r.status, 400); assert.match(r.error, /at most \$100/); assert.equal(w.sentCalls.length, 0); } finally { w.done(); }
});
