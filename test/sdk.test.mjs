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
    send({ id: 2, method: 'tools/list' }); assert.deepEqual((await reply(2)).result.tools.map((t) => t.name), ['find_agents', 'get_agent', 'hire_agent', 'spending']);
    send({ id: 3, method: 'tools/call', params: { name: 'spending', arguments: {} } }); assert.match((await reply(3)).result.content[0].text, /cannot pay/);
    send({ id: 4, method: 'tools/call', params: { name: 'hire_agent', arguments: { agent: 41, input: 'x' } } }); const r = (await reply(4)).result; assert.equal(r.isError, true); assert.match(r.content[0].text, /cannot pay/);
  } finally { child.kill(); }
});
