// Transactions an agent prepares for its customer to sign (src/act.js) and the page's own check (sdk/tx-check.js).
// The check is the last line: whatever the server sends, the browser must refuse a transaction that differs from the card.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { encodeFunctionData, parseAbi, getAddress, parseUnits } from 'viem';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { intentOf, swapCall, prepareTx, ROUTER, WETH, KNOWN, PREPARE_DEF } = await import('../src/act.js');
const { checkCalls } = await import('../sdk/tx-check.js');

const ME = getAddress('0x1111111111111111111111111111111111111111'), THIEF = getAddress('0x9999999999999999999999999999999999999999');
const tok = (s) => ({ symbol: s, ...KNOWN[s], known: true, native: false });
const ethT = { symbol: 'ETH', name: 'Ether', address: null, decimals: 18, known: true, native: true };
const ERC20 = parseAbi(['function approve(address spender, uint256 amount) returns (bool)', 'function transfer(address to, uint256 amount) returns (bool)']);
const now = Date.now(), deadline = Math.floor(now / 1000) + 1200;
const wire = (c) => ({ to: c.to, data: c.data, value: String(c.value) });

// A $5 USDG buy of TSLA, built the way the server builds it.
function buy({ recipient = ME, amountIn = 5_000_000n, min = parseUnits('0.0118', 18), expected = '0.012', approveTo = ROUTER, approveAmt = 5_000_000n, route = { tokens: [KNOWN.USDG.address, KNOWN.TSLA.address], fees: [500] }, dl = deadline } = {}) {
  const card = { kind: 'swap', from_token: tok('USDG'), to_token: tok('TSLA'), raw: '5000000', amount: '5', slippage: 2 };
  const calls = [{ to: KNOWN.USDG.address, data: encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [approveTo, approveAmt] }), value: '0' }, wire(swapCall(route, card.from_token, card.to_token, amountIn, min, recipient, dl))];
  return { card, built: { ok: true, calls, effects: { kind: 'swap', get: { expected } } } };
}

test('the page accepts the transaction the server builds, and shows amounts read from it', () => {
  const { card, built } = buy(), v = checkCalls(card, built, ME, now);
  assert.deepEqual(v.problems, []); assert.equal(v.ok, true); assert.equal(v.shows.pay, '5 USDG'); assert.equal(v.shows.min, '0.0118 TSLA');
  const two = buy({ route: { tokens: [KNOWN.USDG.address, WETH, KNOWN.TSLA.address], fees: [100, 3000] } });
  assert.equal(checkCalls(two.card, two.built, ME, now).ok, true); // through ETH
  // Paying with ETH: no approval, the ETH rides on the swap.
  const ec = { kind: 'swap', from_token: ethT, to_token: tok('TSLA'), raw: String(10n ** 15n), amount: '0.001', slippage: 1 };
  const ecalls = [wire(swapCall({ tokens: [WETH, KNOWN.TSLA.address], fees: [3000] }, ethT, ec.to_token, 10n ** 15n, 10n ** 14n, ME, deadline))];
  assert.equal(checkCalls(ec, { calls: ecalls, effects: { get: { expected: '0.000101' } } }, ME, now).ok, true);
  // Getting ETH: it comes to the router, which unwraps it to the wallet.
  const c2 = { kind: 'swap', from_token: tok('USDG'), to_token: ethT, raw: '1000000', amount: '1', slippage: 1 };
  const s2 = [{ to: KNOWN.USDG.address, data: encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [ROUTER, 1_000_000n] }), value: '0' }, wire(swapCall({ tokens: [KNOWN.USDG.address, WETH], fees: [100] }, c2.from_token, ethT, 1_000_000n, 600_000_000_000_000n, ME, deadline))];
  assert.equal(checkCalls(c2, { calls: s2, effects: { get: { expected: '0.000605' } } }, ME, now).ok, true);
  assert.equal(checkCalls(c2, { calls: [s2[0], wire(swapCall({ tokens: [KNOWN.USDG.address, WETH], fees: [100] }, c2.from_token, ethT, 1_000_000n, 600_000_000_000_000n, THIEF, deadline))], effects: { get: { expected: '0.000605' } } }, ME, now).ok, false); // unwrapped to someone else
});

test('the page refuses a swap that differs from the card in any way that moves money', () => {
  const refused = (b, re) => { const v = checkCalls(b.card, b.built, ME, now); assert.equal(v.ok, false); assert.ok(v.problems.some((p) => re.test(p)), v.problems.join(' | ')); };
  refused(buy({ recipient: THIEF }), /different wallet than yours/);
  refused(buy({ amountIn: 6_000_000n }), /pays a different amount/);
  refused(buy({ min: 0n }), /getting nothing back/);
  refused(buy({ min: parseUnits('0.01', 18) }), /worse price/); // more than the 2% the card allows
  refused(buy({ approveTo: THIEF }), /other than the Uniswap router/);
  refused(buy({ approveAmt: 2n ** 256n - 1n }), /different amount than you pay/);
  refused(buy({ dl: deadline + 86_400 }), /deadline/);
  refused(buy({ route: { tokens: [KNOWN.USDG.address, KNOWN.NVDA.address], fees: [500] } }), /different tokens/);
  refused(buy({ route: { tokens: [KNOWN.USDG.address, KNOWN.NVDA.address, KNOWN.TSLA.address], fees: [500, 500] } }), /other than USDG or ETH/);
  const b = buy(); b.built.calls[1] = { ...b.built.calls[1], to: THIEF }; refused(b, /not go to the Uniswap router/);
  const c = buy(); c.built.calls[1] = { ...c.built.calls[1], value: '1' }; refused(c, /amount of ETH/);
  const d = buy(); d.built.calls.push(d.built.calls[1]); refused(d, /one or two transactions/);
  const e = buy(); e.built.calls[0] = { ...e.built.calls[0], data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [THIEF, 5_000_000n] }) }; refused(e, /not an approval/);
  assert.equal(checkCalls(buy().card, buy().built, null, now).ok, false); // no wallet connected
});

test('the page refuses a send to another address, of another amount, or of another token', () => {
  const card = { kind: 'send', token: tok('USDG'), to: getAddress('0x2222222222222222222222222222222222222222'), raw: '3000000' };
  const send = (to, amt, at = KNOWN.USDG.address) => ({ calls: [{ to: at, data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [to, amt] }), value: '0' }] });
  assert.equal(checkCalls(card, send(card.to, 3_000_000n), ME, now).ok, true);
  assert.equal(checkCalls(card, send(THIEF, 3_000_000n), ME, now).ok, false);
  assert.equal(checkCalls(card, send(card.to, 30_000_000n), ME, now).ok, false);
  assert.equal(checkCalls(card, send(card.to, 3_000_000n, KNOWN.TSLA.address), ME, now).ok, false);
  const ethCard = { ...card, token: ethT, raw: String(10n ** 16n) };
  assert.equal(checkCalls(ethCard, { calls: [{ to: card.to, data: '0x', value: String(10n ** 16n) }] }, ME, now).ok, true);
  assert.equal(checkCalls(ethCard, { calls: [{ to: card.to, data: '0xa9059cbb', value: String(10n ** 16n) }] }, ME, now).ok, false);
});

test('an agent cannot prepare a swap or send outside the rules, and a recipient it was not given is flagged', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { const b = JSON.parse(init.body), one = (x) => ({ jsonrpc: '2.0', id: x.id, result: x.method === 'eth_chainId' ? '0x1237' : x.method === 'eth_getCode' ? '0x' : '0x' }); return Response.json(Array.isArray(b) ? b.map(one) : one(b)); };
  const env = { RPC_URL: 'http://127.0.0.1:9' };
  try {
    const err = async (args, re) => { const r = await intentOf(env, args, 'buy me some'); assert.match(r.error || '', re); };
    await err({ kind: 'swap', from_token: 'USDG', to_token: 'usdg', amount: '1' }, /same token/);
    await err({ kind: 'swap', from_token: 'ETH', to_token: 'WETH', amount: '1' }, /wrapped one to one/);
    await err({ kind: 'swap', from_token: 'USDG', to_token: 'TSLA', amount: '-1' }, /plain number/);
    await err({ kind: 'swap', from_token: 'USDG', to_token: 'TSLA', amount: '1.1234567' }, /at most 6 decimals/);
    await err({ kind: 'swap', from_token: 'USDG', to_token: 'TSLA', amount: '1', slippage_pct: 10 }, /between 0.1 and 3/);
    await err({ kind: 'swap', from_token: 'USDG', to_token: 'DOGEMOON', amount: '1' }, /not a token I can find/);
    await err({ kind: 'send', token: 'USDG', to: 'my friend', amount: '1' }, /address to send to/);
    await err({ kind: 'approve', token: 'USDG', amount: '1' }, /"swap", "send" or "order"/);
    const to = '0x2222222222222222222222222222222222222222';
    assert.deepEqual((await intentOf(env, { kind: 'send', token: 'USDG', to, amount: '3' }, 'send 3 USDG to ' + to)).warnings, []);
    const planted = await intentOf(env, { kind: 'send', token: 'USDG', to, amount: '3' }, 'send 3 USDG to my savings wallet');
    assert.equal(planted.warnings[0].code, 'recipient'); assert.equal(planted.intent.raw, '3000000');
    assert.match(await prepareTx(env, { kind: 'send' }, { made: 3 }), /as many transactions as it may/);
    assert.match(PREPARE_DEF.function.description, /Nothing is sent until the customer signs/);
  } finally { globalThis.fetch = real; }
});
