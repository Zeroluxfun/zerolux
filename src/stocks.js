// What a stock token costs on Robinhood Chain right now, for price watches (src/subs.js).
//
// A watch on a stock token is there to hand its customer a trade when the price is right, so the price it watches is
// the one they would trade at: the token's deepest Uniswap v3 pool against USDG on this chain, read from the chain
// itself. That is not the share's price on a stock exchange, and when the exchanges are closed the two can drift apart.
//
// Cost: the pool for each token is found once and kept (settings, 'pool:<symbol>'); after that every watched token is
// priced in one bundled read per tick of the timer, and nothing is read at all while nobody watches a stock token.
import { parseAbi } from 'viem';
import { reader, USDG } from './chain.js';
import { KNOWN, FACTORY } from './tokens.js';

export const WATCH_STOCKS = Object.keys(KNOWN).filter((k) => k !== 'USDG' && k !== 'WETH').map((s) => s.toLowerCase());
const FEES = [100, 500, 3000, 10000];
const MIN_POOL_USDG = 1_000_000_000n; // a pool holding under 1,000 USDG is too thin to be anyone's price
const POOL_KEEP_MS = 7 * 86_400_000; // the deepest pool is looked for again once a week
const ABI = parseAbi([
  'function getPool(address,address,uint24) view returns (address)', 'function balanceOf(address) view returns (uint256)',
  'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)',
]);

// US dollars for one whole token, from a v3 pool's square-root price. The pool's first token is the one with the lower address.
export function priceFromSqrt(sqrtPriceX96, token, decimals, usd = USDG, usdDecimals = 6) {
  const r = (Number(sqrtPriceX96) / 2 ** 96) ** 2; // second token per first token, in their smallest units
  if (!(r > 0) || !Number.isFinite(r)) return null;
  const scale = 10 ** (decimals - usdDecimals), p = BigInt(token) < BigInt(usd) ? r * scale : scale / r;
  return Number.isFinite(p) && p > 0 ? p : null;
}

// { tsla: 363.6, ... } for the symbols asked. A token with no pool deep enough, or that the chain did not answer for, is left out.
export async function stockPrices(env, symbols) {
  const want = [...new Set(symbols.map((s) => String(s).toLowerCase()))].filter((s) => WATCH_STOCKS.includes(s));
  if (!want.length) return {};
  if (typeof env.STOCK_PRICES === 'function') return env.STOCK_PRICES(want); // tests
  const c = reader(env), pools = {}, since = new Date(Date.now() - POOL_KEEP_MS).toISOString();
  const kept = (await env.DB.prepare("SELECT k, v FROM settings WHERE k LIKE 'pool:%'").all().catch(() => ({ results: [] }))).results;
  for (const row of kept) { const [pool, at] = String(row.v).split('|'); if (at > since) pools[row.k.slice(5)] = pool; }
  const missing = want.filter((s) => !pools[s]);
  if (missing.length) {
    const tok = (s) => KNOWN[s.toUpperCase()].address;
    const found = await c.multicall({ contracts: missing.flatMap((s) => FEES.map((fee) => ({ address: FACTORY, abi: ABI, functionName: 'getPool', args: [tok(s), USDG, fee] }))), allowFailure: true });
    const cands = missing.flatMap((s, i) => FEES.map((_, j) => ({ s, pool: found[i * FEES.length + j]?.result })).filter((x) => x.pool && !/^0x0{40}$/i.test(x.pool)));
    const held = cands.length ? await c.multicall({ contracts: cands.map((x) => ({ address: USDG, abi: ABI, functionName: 'balanceOf', args: [x.pool] })), allowFailure: true }) : [];
    for (const s of missing) {
      const best = cands.map((x, i) => ({ ...x, usdg: held[i]?.result ?? 0n })).filter((x) => x.s === s && x.usdg >= MIN_POOL_USDG).sort((a, b) => (b.usdg > a.usdg ? 1 : -1))[0];
      if (!best) continue;
      pools[s] = best.pool;
      await env.DB.prepare('INSERT OR REPLACE INTO settings (k, v) VALUES (?, ?)').bind('pool:' + s, best.pool + '|' + new Date().toISOString()).run().catch(() => {});
    }
  }
  const have = want.filter((s) => pools[s]);
  if (!have.length) return {};
  const slots = await c.multicall({ contracts: have.map((s) => ({ address: pools[s], abi: ABI, functionName: 'slot0' })), allowFailure: true });
  const out = {};
  have.forEach((s, i) => { const q = slots[i]?.result?.[0], t = KNOWN[s.toUpperCase()], p = q ? priceFromSqrt(q, t.address, t.decimals) : null; if (p) out[s] = p; });
  return out;
}
