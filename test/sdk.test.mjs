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
  const calls = [], real = globalThis.fetch; let waits = 1;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), ticket: init.headers?.['x-payment'] || null, body: init.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith('/api/agents')) return Response.json({ agents: [{ id: 41, name: 'Audit', price: '2000000' }], totals: { agents: 1, runs: 0, income: '0', profit: '0' } });
    if (!init.headers?.['x-payment']) return Response.json(TERMS, { status: 402 });
    if (waits-- > 0) return Response.json({ again: true }, { status: 409, headers: { 'retry-after': '1' } });
    return Response.json({ output: 'done', run: '0x' + 'a'.repeat(64), paid: '2000000', agent: 41 });
  };
  return { calls, done: () => { globalThis.fetch = real; } };
}

test('run signs a payment the wallet would accept, presents it, and waits for the answer', async () => {
  const account = privateKeyToAccount(generatePrivateKey()), w = world(), seen = [];
  try {
    const out = await sdk.run(41, 'the text', { signer: sdk.fromAccount(account), origin: 'https://example.test', onStatus: (s) => seen.push(s) });
    assert.equal(out.output, 'done');
    assert.deepEqual(w.calls.map((c) => !!c.ticket), [false, true, true]); // terms, then the same ticket twice
    assert.equal(w.calls[1].ticket, w.calls[2].ticket);
    assert.equal(w.calls[1].body.input, 'the text');
    const sent = JSON.parse(atob(w.calls[1].ticket)), auth = sent.payload.authorization;
    assert.equal(sent.network, 'eip155:4663'); assert.equal(auth.from, account.address); assert.equal(auth.to, WALLET); assert.equal(auth.value, '2000000');
    assert.equal(await verifyTypedData({ address: account.address, domain: TERMS.sign.domain, types: TERMS.sign.types, primaryType: TERMS.sign.primaryType, message: auth, signature: sent.payload.signature }), true);
    assert.deepEqual(seen, ['signing', 'working', 'working']);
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
