// The npm package (sdk/): it is the same file the site serves, its types name every export, and a payment signed
// through fromAccount is one the agent's wallet would accept. Fetch is replaced, so nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { verifyTypedData } from 'viem';
import * as sdk from '../sdk/index.js';

const file = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('the package is the file the site serves', () => { assert.equal(file('../sdk/index.js'), file('../public/zerolux.js')); });

test('the types name every export, and nothing that is not there', () => {
  const typed = [...file('../sdk/index.d.ts').matchAll(/^export declare (?:const|class|function) (\w+)/gm)].map((m) => m[1]).sort();
  assert.deepEqual(typed, Object.keys(sdk).sort());
});

const WALLET = '0xee6F977b498af62619ef7456EfEA3a0Bc975B0f2', USDG = '0x1111111111111111111111111111111111111111';
const TERMS = {
  x402Version: 1,
  accepts: [{ scheme: 'exact', network: 'eip155:4663', payTo: WALLET, maxAmountRequired: '2000000', asset: USDG }],
  sign: {
    domain: { name: 'Global Dollar', version: '1', chainId: 4663, verifyingContract: USDG }, primaryType: 'ReceiveWithAuthorization',
    types: { ReceiveWithAuthorization: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }] },
    message: { to: WALLET, value: '2000000', validAfter: '0' },
  },
};
function world() {
  const calls = [], real = globalThis.fetch; let waits = 0;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), ticket: init.headers?.['payment-signature'] || null, body: init.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith('/api/agents')) return Response.json({ agents: [{ id: 41, name: 'Audit', price: '2000000' }], totals: { agents: 1, runs: 0, income: '0', profit: '0' } });
    if (!init.headers?.['payment-signature']) return Response.json(TERMS, { status: 402, headers: { 'payment-required': btoa(JSON.stringify({ x402Version: 2, resource: { url: String(url) }, accepts: [{ scheme: 'exact', network: 'eip155:4663', amount: '2000000', asset: USDG, payTo: WALLET }] })) } });
    if (waits-- > 0) return Response.json({ again: true }, { status: 409, headers: { 'retry-after': '1' } });
    return Response.json({ output: 'done', run: '0x' + 'a'.repeat(64), paid: '2000000', tx: '0x' + 'b'.repeat(64), agent: { id: 41, name: 'Audit' } });
  };
  return { calls, done: () => { globalThis.fetch = real; } };
}

test('run signs a payment the wallet would accept, presents it, and waits for the answer', async () => {
  const account = privateKeyToAccount(generatePrivateKey()), w = world(), seen = [];
  try {
    const out = await sdk.run(41, 'the text', { signer: sdk.fromAccount(account), origin: 'https://example.test', onStatus: (s) => seen.push(s) });
    assert.equal(out.output, 'done');
    assert.deepEqual(w.calls.map((c) => !!c.ticket), [false, true]); // terms, then the ticket
    assert.equal(w.calls[1].body.input, 'the text');
    const sent = JSON.parse(atob(w.calls[1].ticket)), auth = sent.payload.authorization;
    assert.equal(sent.x402Version, 2); assert.equal(sent.accepted.network, 'eip155:4663'); assert.equal(sent.accepted.amount, '2000000'); assert.equal(auth.from, account.address); assert.equal(auth.to, WALLET); assert.equal(auth.value, '2000000');
    assert.equal(await verifyTypedData({ address: account.address, domain: TERMS.sign.domain, types: TERMS.sign.types, primaryType: TERMS.sign.primaryType, message: auth, signature: sent.payload.signature }), true);
    assert.deepEqual(seen, ['signing', 'working']);
  } finally { w.done(); }
});

test('the market reads, and the helpers say plainly what is missing', async () => {
  const w = world();
  try {
    assert.equal((await sdk.getAgents({ origin: 'https://example.test' })).agents[0].id, 41);
    assert.equal(sdk.dollars('2000000'), '$2.00');
    assert.throws(() => sdk.fromAccount({}), /cannot sign/);
    await assert.rejects(sdk.pay(41, 'x', {}), /signer is needed/);
    await assert.rejects(sdk.getAgent('abc'), /not an agent number/);
  } finally { w.done(); }
});

test('a client with a policy refuses before signing, and counts what it signs', async () => {
  const account = privateKeyToAccount(generatePrivateKey()), w = world(), paid = [], alerts = [];
  let signs = 0; const signer = { address: async () => account.address, signTypedData: (td) => { signs++; return account.signTypedData(td); } };
  const make = (policy, more = {}) => sdk.createClient({ signer, origin: 'https://example.test', policy, ...more });
  try {
    await assert.rejects(make({ maxPerCall: '1.99' }).run(41, 'x'), (e) => e.code === 'policy' && e.reason === 'per_call');
    await assert.rejects(make({ allowAgents: [7] }).run(41, 'x'), (e) => e.reason === 'not_allowed');
    await assert.rejects(make({ expiresAt: '2020-01-01' }).run(41, 'x'), (e) => e.reason === 'expired');
    assert.equal(signs, 0); assert.equal(w.calls.filter((c) => c.ticket).length, 0); // nothing signed, nothing presented
    const c = make({ maxPerCall: '2', maxPerDay: '5', allowAgents: [41] }, { onPayment: (p) => paid.push(p), alertAt: 0.8, onBudgetAlert: (a) => alerts.push(a) });
    assert.equal((await c.run(41, 'x')).output, 'done'); assert.equal(await c.spentToday(), 2_000_000n); assert.equal(alerts.length, 0);
    assert.equal(paid[0].amount, 2_000_000n); assert.equal(paid[0].agent, 41); assert.match(paid[0].transaction, /^0x/);
    await c.run(41, 'x'); assert.equal(await c.spentToday(), 4_000_000n); assert.equal(alerts.length, 1); assert.equal(alerts[0].share, 0.8);
    await assert.rejects(c.run(41, 'x'), (e) => e.reason === 'per_day' && /Nothing was signed/.test(e.message)); // $4 + $2 would pass $5
    assert.equal(signs, 2);
    // A ledger of your own keeps the count across clients.
    const kept = new Map(), ledger = { get: async (d) => kept.get(d) || 0n, add: async (d, n) => { kept.set(d, (kept.get(d) || 0n) + n); } };
    await make({ maxPerDay: '3' }, { ledger }).run(41, 'x');
    await assert.rejects(make({ maxPerDay: '3' }, { ledger }).run(41, 'x'), (e) => e.reason === 'per_day');
    assert.equal(sdk.units('0.05'), 50_000n); assert.equal(sdk.units(2), 2_000_000n); assert.throws(() => sdk.units('1.2345678'), /not an amount/);
  } finally { w.done(); }
});

test('the MCP server lists its tools and says plainly that it cannot pay without a wallet', async () => {
  const { spawn } = await import('node:child_process'), { mkdtempSync } = await import('node:fs'), { tmpdir } = await import('node:os');
  const env = { ...process.env, ZEROLUX_HOME: mkdtempSync(tmpdir() + '/zl-'), ZEROLUX_ORIGIN: 'http://127.0.0.1:9' }; delete env.ZEROLUX_KEY;
  const child = spawn(process.execPath, [new URL('../sdk/mcp.js', import.meta.url).pathname], { env, stdio: ['pipe', 'pipe', 'ignore'] });
  const got = []; let buf = '';
  const reply = (id) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('no reply to ' + id)), 8000); const look = () => { const m = got.find((x) => x.id === id); if (m) { clearTimeout(t); res(m); } else setTimeout(look, 20); }; look(); });
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { got.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const send = (m) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  try {
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } }); assert.equal((await reply(1)).result.serverInfo.name, 'zerolux');
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/list' }); assert.deepEqual((await reply(2)).result.tools.map((t) => t.name), ['find_agents', 'get_agent', 'hire_agent', 'pay_link', 'spending']);
    send({ id: 3, method: 'tools/call', params: { name: 'spending', arguments: {} } }); assert.match((await reply(3)).result.content[0].text, /cannot pay/);
    send({ id: 5, method: 'tools/call', params: { name: 'pay_link', arguments: { url: 'https://tools.example/x' } } }); const l = (await reply(5)).result; assert.equal(l.isError, true); assert.match(l.content[0].text, /cannot pay/);
    send({ id: 4, method: 'tools/call', params: { name: 'hire_agent', arguments: { agent: 41, input: 'x' } } }); const r = (await reply(4)).result; assert.equal(r.isError, true); assert.match(r.content[0].text, /cannot pay/);
  } finally { child.kill(); }
});

test('a follow-up carries the earlier run and its code in every request, and needs a result that has one', async () => {
  const account = privateKeyToAccount(generatePrivateKey()), w = world();
  try {
    const first = { run: '0x' + 'a'.repeat(64), follow: { token: 'c'.repeat(40), until: '2030-01-01T00:00:00.000Z' } };
    await sdk.run(41, 'Now the fix for finding 2.', { signer: sdk.fromAccount(account), origin: 'https://example.test', after: first });
    assert.equal(w.calls.length, 2);
    for (const c of w.calls) assert.deepEqual(c.body, { input: 'Now the fix for finding 2.', after: first.run, follow: first.follow.token });
    await sdk.run(41, 'On its own.', { signer: sdk.fromAccount(account), origin: 'https://example.test' });
    assert.deepEqual(w.calls.at(-1).body, { input: 'On its own.' });
    await assert.rejects(sdk.run(41, 'x', { signer: sdk.fromAccount(account), origin: 'https://example.test', after: { run: first.run } }), (e) => e.code === 'no_follow');
    assert.equal(w.calls.length, 4); // nothing was asked or signed for the refused one
    await sdk.run(41, 'The test request.', { signer: sdk.fromAccount(account), origin: 'https://example.test', test: 2 });
    for (const c of w.calls.slice(4)) assert.deepEqual(c.body, { input: 'The test request.', test: 2 }); // a test run names its test in every request
  } finally { w.done(); }
});

// ---- paying any x402 link ----
const TRANSFER = [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }];
const RH_USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', TXH = '0x' + 'cd'.repeat(32);
const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64'), dec = (s) => JSON.parse(Buffer.from(s, 'base64').toString());
const LINK = 'https://tools.example/report';
const offer = (o = {}) => ({ scheme: 'exact', network: 'eip155:4663', amount: '30000', asset: RH_USDG, payTo: WALLET, maxTimeoutSeconds: 120, extra: { name: 'Global Dollar', version: '1' }, ...o });
// A stand-in link. `terms` is what it asks for (null: it is free); `take` decides what a paid request gets back.
function shop(terms, { layout = 2, take = () => new Response('{"rows":3}', { headers: { 'payment-response': enc({ success: true, transaction: TXH }) } }) } = {}) {
  const calls = [], real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const h = init.headers || {}, sent = h['payment-signature'] || h['x-payment'] || null;
    calls.push({ url: String(url), method: init.method, body: init.body ?? null, headers: h, sent, redirect: init.redirect });
    if (!terms) return new Response('free words');
    if (sent) return take(dec(sent));
    return layout === 2 ? Response.json({}, { status: 402, headers: { 'payment-required': enc({ x402Version: 2, resource: { url: LINK }, accepts: terms }) } })
      : Response.json({ x402Version: 1, error: 'Payment required', accepts: terms.map(({ amount, ...a }) => ({ ...a, maxAmountRequired: amount, resource: LINK })) }, { status: 402 });
  };
  return { calls, done: () => { globalThis.fetch = real; } };
}
const counting = () => { const account = privateKeyToAccount(generatePrivateKey()), box = { account, signs: 0 }; box.signer = { address: async (chain) => { box.chain = chain; return account.address; }, signTypedData: (td) => { box.signs++; return account.signTypedData(td); } }; return box; };

test('payLink reads a price, signs exactly that to the payee, and hands back the answer', async () => {
  const me = counting(), w = shop([offer({ amount: '90000' }), offer()]);
  try {
    assert.deepEqual(await sdk.getLinkTerms(LINK), { free: false, price: '30000', coin: 'USDG', network: 'eip155:4663', asset: RH_USDG, payTo: WALLET });
    const r = await sdk.payLink(LINK, { signer: me.signer, maxAmount: '0.05', body: { symbol: 'AAPL' } });
    assert.equal(await r.response.text(), '{"rows":3}'); assert.equal(r.paid, '30000'); assert.equal(r.transaction, TXH); assert.equal(r.payer, me.account.address); assert.equal(r.coin, 'USDG');
    const [, ask, paid] = w.calls; // the first call was getLinkTerms
    assert.equal(ask.sent, null); assert.equal(paid.url, LINK); assert.equal(paid.method, 'POST'); assert.equal(paid.body, '{"symbol":"AAPL"}'); assert.equal(paid.headers['content-type'], 'application/json'); assert.equal(paid.redirect, 'error');
    const sent = dec(paid.headers['payment-signature']), a = sent.payload.authorization;
    assert.equal(sent.x402Version, 2); assert.equal(sent.accepted.amount, '30000'); assert.deepEqual(sent.resource, { url: LINK }); // the cheaper of the two offers
    assert.equal(a.to, WALLET); assert.equal(a.value, '30000'); assert.equal(me.chain, 4663);
    const life = Number(a.validBefore) - Math.floor(Date.now() / 1000); assert.ok(life > 100 && life <= 120);
    assert.equal(await verifyTypedData({ address: me.account.address, domain: { name: 'Global Dollar', version: '1', chainId: 4663, verifyingContract: RH_USDG }, types: { TransferWithAuthorization: TRANSFER }, primaryType: 'TransferWithAuthorization', message: a, signature: sent.payload.signature }), true);
  } finally { w.done(); }
});

test('payLink pays the older layout too, in USDC on Base, and never a coin off its list', async () => {
  const me = counting();
  let w = shop([offer({ network: 'base', asset: BASE_USDC, amount: '10000', extra: { name: 'USD Coin', version: '2' } })], { layout: 1, take: () => new Response('ok', { headers: { 'x-payment-response': enc({ success: true, transaction: TXH }) } }) });
  try {
    const r = await sdk.payLink(LINK, { signer: me.signer, maxAmount: 1 });
    assert.equal(r.coin, 'USDC'); assert.equal(r.network, 'eip155:8453'); assert.equal(r.transaction, TXH); assert.equal(me.chain, 8453); assert.equal(w.calls[1].method, 'GET');
    const sent = dec(w.calls[1].headers['x-payment']);
    assert.equal(sent.x402Version, 1); assert.equal(sent.scheme, 'exact'); assert.equal(sent.network, 'base');
    assert.equal(await verifyTypedData({ address: me.account.address, domain: { name: 'USD Coin', version: '2', chainId: 8453, verifyingContract: BASE_USDC }, types: { TransferWithAuthorization: TRANSFER }, primaryType: 'TransferWithAuthorization', message: sent.payload.authorization, signature: sent.payload.signature }), true);
  } finally { w.done(); }
  // The same coin address on another chain, another coin on ours, and a scheme that is not "exact": none is signed for.
  for (const bad of [offer({ network: 'eip155:1' }), offer({ asset: '0x' + '9'.repeat(40) }), offer({ scheme: 'upto' })]) {
    w = shop([bad]); try { await assert.rejects(sdk.payLink(LINK, { signer: me.signer, maxAmount: 1 }), (e) => e.code === 'no_coin' && /nothing was signed/.test(e.message)); } finally { w.done(); }
  }
  w = shop([offer({ payTo: 'someone' })]); try { await assert.rejects(sdk.payLink(LINK, { signer: me.signer, maxAmount: 1 }), (e) => e.code === 'not_x402'); } finally { w.done(); }
  assert.equal(me.signs, 1);
});

test('payLink signs the form only the seller can submit when the link asks for exactly that payment', async () => {
  const me = counting(), real = globalThis.fetch, sent = [];
  const sign = (o = {}) => ({ primaryType: 'ReceiveWithAuthorization', domain: { name: 'Global Dollar', version: '1', chainId: 4663, verifyingContract: RH_USDG }, message: { to: WALLET, value: '30000', validAfter: '0' }, ...o });
  const serve = (sg) => { globalThis.fetch = async (url, init = {}) => { const h = init.headers || {}; if (h['payment-signature']) { sent.push(dec(h['payment-signature'])); return new Response('ok'); } return Response.json({ x402Version: 1, accepts: [], sign: sg }, { status: 402, headers: { 'payment-required': enc({ x402Version: 2, accepts: [offer()] }) } }); }; };
  const check = async (type) => { const a = sent.at(-1).payload; return verifyTypedData({ address: me.account.address, domain: { name: 'Global Dollar', version: '1', chainId: 4663, verifyingContract: RH_USDG }, types: { [type]: TRANSFER }, primaryType: type, message: a.authorization, signature: a.signature }); };
  try {
    serve(sign()); await sdk.payLink(LINK, { signer: me.signer, maxAmount: 1 }); assert.equal(await check('ReceiveWithAuthorization'), true); assert.equal(await check('TransferWithAuthorization'), false);
    // Typed data that names another payee, amount or coin is not followed: the standard form is signed for the offer itself.
    for (const odd of [sign({ message: { to: '0x' + '7'.repeat(40), value: '30000' } }), sign({ message: { to: WALLET, value: '90000' } }), sign({ domain: { name: 'Global Dollar', version: '1', chainId: 4663, verifyingContract: BASE_USDC } }), sign({ primaryType: 'Permit' })]) {
      serve(odd); await sdk.payLink(LINK, { signer: me.signer, maxAmount: 1 }); assert.equal(await check('TransferWithAuthorization'), true); assert.equal(sent.at(-1).payload.authorization.to, WALLET); assert.equal(sent.at(-1).payload.authorization.value, '30000');
    }
  } finally { globalThis.fetch = real; }
});

test('payLink signs nothing for a free link, a price over the ceiling, or a call with no ceiling', async () => {
  const me = counting();
  let w = shop(null);
  try {
    const r = await sdk.payLink(LINK, { signer: me.signer, maxAmount: '0.01' }); assert.equal(await r.response.text(), 'free words'); assert.equal(r.paid, '0'); assert.equal(r.transaction, null);
    assert.deepEqual(await sdk.getLinkTerms(LINK), { free: true });
    await assert.rejects(sdk.payLink(LINK, { signer: me.signer }), (e) => e.code === 'no_limit'); assert.equal(w.calls.length, 2); // not even asked
    await assert.rejects(sdk.payLink('http://tools.example/x', { signer: me.signer, maxAmount: 1 }), (e) => e.code === 'bad_link');
    await assert.rejects(sdk.payLink('not a link', { signer: me.signer, maxAmount: 1 }), (e) => e.code === 'bad_link');
  } finally { w.done(); }
  w = shop([offer()]);
  try {
    await assert.rejects(sdk.payLink(LINK, { signer: me.signer, maxAmount: '0.02' }), (e) => e.code === 'policy' && e.reason === 'per_call' && /\$0\.03/.test(e.message));
    await assert.rejects(sdk.payLink(LINK, { maxAmount: 1 }), (e) => e.code === 'no_signer');
    assert.equal(w.calls.filter((c) => c.sent).length, 0);
  } finally { w.done(); }
  // A link that turns the payment down says so, and one that fails after it still hands its answer back.
  w = shop([offer()], { take: () => Response.json({ error: 'insufficient\nfunds' }, { status: 402 }) });
  try { await assert.rejects(sdk.payLink(LINK, { signer: me.signer, maxAmount: 1 }), (e) => e.code === 'refused' && /It said: insufficient funds/.test(e.message)); } finally { w.done(); }
  w = shop([offer()], { take: () => new Response('broke', { status: 500 }) });
  try { const r = await sdk.payLink(LINK, { signer: me.signer, maxAmount: 1 }); assert.equal(r.response.ok, false); assert.equal(r.paid, '30000'); assert.equal(r.transaction, null); } finally { w.done(); }
  assert.equal(me.signs, 2);
});

test('a client pays links inside the same limits as runs', async () => {
  const me = counting(), w = shop([offer()]), paid = [];
  const make = (policy, more = {}) => sdk.createClient({ signer: me.signer, policy, ...more });
  try {
    await assert.rejects(make({}).payLink(LINK), (e) => e.code === 'no_limit'); // a client with no cap for one call needs one given
    await assert.rejects(make({ maxPerCall: '0.02' }).payLink(LINK), (e) => e.reason === 'per_call' && /This link costs \$0\.03/.test(e.message));
    await assert.rejects(make({ maxPerCall: 1, allowAgents: [41] }).payLink(LINK), (e) => e.reason === 'not_allowed'); // a list of agents pays nothing else
    await assert.rejects(make({ maxPerCall: 1, allowHosts: ['other.example'] }).payLink(LINK), (e) => e.reason === 'not_allowed');
    await assert.rejects(make({ maxPerCall: 1, expiresAt: '2020-01-01' }).payLink(LINK), (e) => e.reason === 'expired');
    await assert.rejects(make({ maxPerCall: 1 }).payLink(LINK, { maxAmount: '0.01' }), (e) => e.reason === 'per_call'); // a lower ceiling for one call
    assert.equal(me.signs, 0);
    const c = make({ maxPerCall: '0.05', maxPerDay: '0.07', allowAgents: [41], allowHosts: ['Tools.Example'] }, { onPayment: (p) => paid.push(p) });
    assert.deepEqual(c.policy.allowHosts, ['tools.example']);
    assert.equal((await c.payLink(LINK)).paid, '30000'); assert.equal(await c.spentToday(), 30_000n);
    assert.deepEqual({ ...paid[0], spentToday: 0 }, { agent: null, url: LINK, amount: 30_000n, transaction: TXH, run: null, spentToday: 0 });
    await c.payLink(LINK); await assert.rejects(c.payLink(LINK), (e) => e.reason === 'per_day'); // $0.06 + $0.03 would pass $0.07
    assert.equal(me.signs, 2);
  } finally { w.done(); }
});
