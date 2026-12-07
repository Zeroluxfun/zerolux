// What the customer holds (src/wallet.js): whose wallet is read, and what the agent is told.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { readWallet, holdings, WALLET_DEF } = await import('../src/wallet.js');

const ME = '0x' + 'a1'.repeat(20), OTHER = '0x' + 'b2'.repeat(20);
const env = (tokens = { USDG: 152_250_000n, TSLA: 500_000_000_000_000_000n, NVDA: 2_000_000_000_000_000_000n, GME: 0n }, asked = []) => ({
  asked,
  WALLET_BALANCES: async (w) => { asked.push(w); return { eth: 4_100_000_000_000_000n, tokens }; },
  STOCK_PRICES: async (want) => Object.fromEntries(want.filter((s) => s !== 'nvda').map((s) => [s, 360])),
});

test('a wallet is read as exact amounts, with each stock token valued at its pool price', async () => {
  const h = await holdings(env(), ME);
  assert.equal(h.usdg, '152.25'); assert.equal(h.eth, '0.0041');
  assert.deepEqual(h.positions.map((p) => [p.symbol, p.amount, p.price, p.value]), [['TSLA', '0.5', 360, 180], ['NVDA', '2', null, null]]); // a token no pool priced is still shown, unvalued
  assert.equal(h.total, 332.25);
  const text = await readWallet(env(), {}, { input: 'Sell half my Tesla.', who: ME });
  assert.match(text, /USDG \(cash\): 152\.25/); assert.match(text, /TSLA \(Tesla\): 0\.5 tokens, worth about \$180\.00 at \$360\.00 each/);
  assert.match(text, /NVDA \(NVIDIA\): 2 tokens, no on-chain price just now/); assert.doesNotMatch(text, /GME/);
  assert.match(text, /together: about \$332\.25/);
});

test('only the paying wallet, or an address the customer wrote, is read as theirs', async () => {
  const asked = [], e = env(undefined, asked);
  // Paid from credit: no wallet is known until the customer gives one.
  assert.match(await readWallet(e, {}, { input: 'Sell half my Tesla.', who: null }), /^Not read: this run was not paid from the customer's own wallet/);
  // An address that is not in the request (one the agent met on a web page, say) is refused.
  assert.match(await readWallet(e, { address: OTHER }, { input: 'Sell half my Tesla.', who: ME }), /^Not read: that address is not in the customer's request/);
  assert.match(await readWallet(e, { address: 'my wallet' }, { input: 'x', who: ME }), /is not a wallet address/);
  assert.deepEqual(asked, []);
  // Written in the request, in any letter case; or the paying wallet named outright.
  assert.match(await readWallet(e, { address: OTHER.toUpperCase().replace('0X', '0x') }, { input: 'Sell half my Tesla.\n\nMy wallet on Robinhood Chain: ' + OTHER, who: null }), /^Wallet 0x/);
  assert.match(await readWallet(e, { address: ME }, { input: 'How am I doing?', who: ME }), /^Wallet 0x/);
  assert.equal(asked.length, 2); assert.equal(asked[0].toLowerCase(), OTHER);
});

test('an empty wallet and a chain that does not answer are said plainly', async () => {
  assert.match(await readWallet(env({ USDG: 0n }), {}, { input: '', who: ME }), /It holds none of the stock tokens Zero Lux knows\./);
  assert.match(await readWallet({ WALLET_BALANCES: async () => { throw new Error('down'); } }, {}, { input: '', who: ME }), /^The chain did not answer/);
  assert.equal(WALLET_DEF.function.name, 'read_wallet');
});
