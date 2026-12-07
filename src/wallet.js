// What the customer holds on Robinhood Chain: the read_wallet tool.
//
// An agent that can prepare a trade (src/act.js) could not see what its customer has, so it could not size a sale
// ("sell half my Tesla"), spend a share of their cash, or say how a position is doing. This tool reads one wallet:
// its USDG, its ETH and every stock token Zero Lux knows, each stock token valued at the price the customer would
// trade at (its deepest Uniswap pool against USDG, src/stocks.js).
//
//  - Whose wallet. The wallet that paid for the run, when the customer paid from their own wallet. A run paid from
//    credit or by card has no such wallet, so the customer puts their address in the request. An address is read only
//    if it is the paying wallet or is written in the customer's request: nothing an agent read on a web page can
//    point this tool at somebody else's wallet and have it called the customer's.
//  - Reads only. It moves nothing and asks the wallet for nothing; balances on a public chain are public.
//  - Cost: one bundled read for the balances, and one for the prices of the stock tokens actually held.
import { parseAbi, formatUnits, getAddress, isAddress } from 'viem';
import { reader } from './chain.js';
import { KNOWN } from './act.js';
import { stockPrices } from './stocks.js';

export const WALLET_READS = 3; // per run
const ABI = parseAbi(['function balanceOf(address) view returns (uint256)', 'function getEthBalance(address) view returns (uint256)']);
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
const STOCKS = Object.keys(KNOWN).filter((k) => k !== 'USDG' && k !== 'WETH');

export const WALLET_DEF = {
  type: 'function',
  function: {
    name: 'read_wallet',
    description: 'See what the customer holds on Robinhood Chain right now: USDG (their cash), ETH (pays network fees) and every stock token Zero Lux knows (' + STOCKS.join(', ') + '), each with its exact amount and its value in dollars at the on-chain price. Use it before sizing an order from what they hold (sell half, sell all, spend a share of their cash) and to report on their positions. Leave address out to read the wallet that paid for this run; give address only when the customer wrote their wallet address in the request.',
    parameters: { type: 'object', properties: { address: { type: 'string', description: 'The customer\'s wallet address, exactly as they wrote it in the request. Leave out to read the wallet that paid for this run.' } } },
  },
};

// { eth, tokens: { USDG, TSLA, ... } } in smallest units. `env.WALLET_BALANCES` is a seam for tests.
async function balances(env, wallet) {
  if (typeof env.WALLET_BALANCES === 'function') return env.WALLET_BALANCES(wallet);
  const syms = ['USDG', ...STOCKS];
  const got = await reader(env).multicall({ allowFailure: true, contracts: [
    { address: MULTICALL3, abi: ABI, functionName: 'getEthBalance', args: [wallet] },
    ...syms.map((s) => ({ address: KNOWN[s].address, abi: ABI, functionName: 'balanceOf', args: [wallet] })),
  ] });
  if (got[0]?.result == null || got[1]?.result == null) throw new Error('no answer');
  const tokens = {};
  syms.forEach((s, i) => { const v = got[i + 1]?.result; if (v != null) tokens[s] = v; });
  return { eth: got[0].result, tokens };
}

const money = (n) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// The wallet as figures: { wallet, usdg, eth, positions: [{ symbol, name, amount, price, value }], total, unread }.
// `amount` is the exact balance as a decimal string; `price` and `value` are null when no pool priced the token.
export async function holdings(env, wallet) {
  const b = await balances(env, wallet);
  const held = STOCKS.filter((s) => (b.tokens[s] ?? 0n) > 0n);
  const prices = held.length ? await stockPrices(env, held).catch(() => ({})) : {};
  const positions = held.map((s) => {
    const amount = formatUnits(b.tokens[s], KNOWN[s].decimals), price = prices[s.toLowerCase()] ?? null;
    return { symbol: s, name: KNOWN[s].name, amount, price, value: price == null ? null : Number(amount) * price };
  }).sort((x, y) => (y.value ?? 0) - (x.value ?? 0));
  const usdg = formatUnits(b.tokens.USDG ?? 0n, KNOWN.USDG.decimals);
  return { wallet, usdg, eth: formatUnits(b.eth, 18), positions, total: Number(usdg) + positions.reduce((n, p) => n + (p.value ?? 0), 0), unread: STOCKS.filter((s) => b.tokens[s] == null) };
}

// What the agent is told. `who` is the wallet that paid for the run when that is the customer's own; `input` is the customer's request.
export async function readWallet(env, args, { input, who }) {
  const asked = String(args?.address ?? '').trim(), text = typeof input === 'string' ? input : JSON.stringify(input ?? '');
  let wallet = null;
  if (asked) {
    if (!isAddress(asked, { strict: false })) return 'Not read: "' + asked.slice(0, 60) + '" is not a wallet address.';
    if (!(who && who.toLowerCase() === asked.toLowerCase()) && !text.toLowerCase().includes(asked.toLowerCase())) return 'Not read: that address is not in the customer\'s request, so it cannot be treated as their wallet. Ask the customer to send their wallet address.';
    wallet = getAddress(asked);
  } else if (who) wallet = getAddress(who);
  else return 'Not read: this run was not paid from the customer\'s own wallet, so their wallet is not known. If their address is in the request, call read_wallet again with it; if not, ask them to add their wallet address to the request.';
  let h;
  try { h = await holdings(env, wallet); } catch { return 'The chain did not answer, so the wallet could not be read. Say so in your answer.'; }
  const lines = [
    'Wallet ' + h.wallet + ' on Robinhood Chain, read just now.',
    'USDG (cash): ' + h.usdg,
    'ETH (pays network fees): ' + h.eth,
    ...h.positions.map((p) => p.symbol + ' (' + p.name + '): ' + p.amount + ' tokens' + (p.price == null ? ', no on-chain price just now' : ', worth about ' + money(p.value) + ' at ' + money(p.price) + ' each')),
    h.positions.length ? 'USDG and stock tokens together: about ' + money(h.total) + '.' : 'It holds none of the stock tokens Zero Lux knows.',
  ];
  if (h.unread.length) lines.push('Could not be read just now: ' + h.unread.join(', ') + '.');
  lines.push('Amounts are exact; use them as given when sizing an order (to sell everything, use the whole amount). Prices are each token\'s Uniswap pool price against USDG, not a stock exchange quote.');
  return lines.join('\n');
}
