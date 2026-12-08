// Transactions an agent prepares for its customer to sign: the prepare_transaction tool, and the page at /t/:id.
//
// An agent could only ever read and answer. With this tool it can hand back an action: buy a stock token, swap, send
// USDG or ETH. Zero Lux never sends it. The customer opens the link, connects their own wallet, and signs it there.
//
// How it is kept honest:
//  - The agent describes WHAT it wants (a swap of 5 USDG for TSLA; a send of 3 USDG to an address). It never writes
//    transaction data. Zero Lux builds the transaction itself, from a fixed set of shapes: a transfer, or a swap
//    through the Uniswap v3 router (SwapRouter02) with an approval for that exact amount and nothing more.
//  - What is kept is the intent. When the customer opens the page and connects a wallet, the transaction is built for
//    THAT wallet and simulated on the chain as that wallet (eth_simulateV1: the approval and the swap in order), so the
//    amounts are fresh and a transaction that would fail is never offered. The swap's output always goes to the
//    signing wallet; a swap cannot pay anyone else.
//  - The page decodes the transaction itself (public/tx.js) and refuses to offer it when it does not match what the
//    card shows. The card is built from the intent and the chain, never from the agent's words, so a page that talks
//    an agent into something cannot make the card describe it differently.
//  - Warnings, shown on the card: a recipient or token whose address was not in the customer's own request (where a
//    planted address would come from), a token that is not on the list below, a recipient that is a contract.
//  - Slippage is at most 3%; every swap carries a 20 minute deadline.
//
//  - A limit order (kind "order", src/limit.js) is the third shape: an approval for the orders contract and the order
//    itself, whose figure is worked out from the price the customer gave. Zero Lux fills it later; this page only writes it.
//
//   GET  /api/tx/:id                 -> what the transaction is (the card)
//   POST /api/tx/:id/build {from}    -> the calls for that wallet, simulated: [{to, data, value, what}] and effects
import { getAddress, isAddress, parseUnits, formatUnits, encodeFunctionData, decodeFunctionResult, decodeAbiParameters, parseAbi, encodePacked } from 'viem';
import { reader, USDG } from './chain.js';
import { json, allow, clientKey, readJson } from './line.js';
import { orderIntent, buildOrder, orderWords } from './limit.js';

import { ROUTER, FACTORY, WETH, KNOWN, ROUTER_ABI } from './tokens.js';
export { ROUTER, FACTORY, WETH, KNOWN, ROUTER_ABI };
const ADDRESS_THIS = '0x0000000000000000000000000000000000000002'; // SwapRouter02: "the router itself"
export const MAX_SLIPPAGE = 3, DEFAULT_SLIPPAGE = 1, PER_RUN = 3, KEEP_DAYS = 7, DEADLINE_S = 20 * 60;
const FEES = [100, 500, 3000, 10000];

const ERC20 = parseAbi([
  'function symbol() view returns (string)', 'function name() view returns (string)', 'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)', 'function transfer(address to, uint256 amount) returns (bool)',
]);
const FACTORY_ABI = parseAbi(['function getPool(address,address,uint24) view returns (address)']);

export const PREPARE_DEF = {
  type: 'function',
  function: {
    name: 'prepare_transaction',
    description: 'Prepare a transaction on Robinhood Chain for the customer to review and sign in their own wallet: a swap (buy or sell a stock token, swap ETH or USDG, through Uniswap) or a send of a token or ETH to an address. You get back a link. Nothing is sent until the customer signs it themselves, and it is simulated for their wallet before they can. Or a limit order (kind "order") on a stock token: the customer names their price, signs it, and Zero Lux fills it by itself when the market reaches that price, never at a worse one, whether or not they are there; use it when the customer gives a price to wait for ("buy TSLA if it drops to 345", "sell my NVDA at 190"), and use "swap" to trade at the market now. Use this tool only when the customer asked for that action, with the amounts, the price and the recipient they gave. Stock tokens Zero Lux knows by symbol: ' + Object.keys(KNOWN).filter((k) => k !== 'USDG' && k !== 'WETH').join(', ') + '; also USDG and ETH. Any other token by its contract address.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['swap', 'send', 'order'] },
        from_token: { type: 'string', description: 'swap: what the customer pays with (a symbol from the list, or a token contract address). order: "USDG" to buy a stock token, or the stock token\'s symbol to sell it' },
        to_token: { type: 'string', description: 'swap: what the customer gets. order: the stock token\'s symbol to buy it, or "USDG" to sell' },
        token: { type: 'string', description: 'send: what is sent' },
        to: { type: 'string', description: 'send: the address it goes to, exactly as the customer gave it' },
        amount: { type: 'string', description: 'swap: how much of from_token to pay; send: how much to send; order: how much of from_token each fill pays. A plain number such as "5" or "0.25".' },
        limit_price: { type: 'string', description: 'order: the customer\'s price in US dollars for one token, exactly as they gave it, such as "345". A buy fills at that price or lower, a sale at that price or higher.' },
        times: { type: 'integer', description: 'order: how many times it may fill (default 1). More than 1 makes it a repeating order, each fill paying amount.' },
        every_hours: { type: 'integer', description: 'order: for a repeating order, the hours between fills (default 24)' },
        good_for_days: { type: 'integer', description: 'order: days until it lapses (default 30; at most 90, or 14 for a repeating order)' },
        slippage_pct: { type: 'number', description: 'swap: the most the price may move before it is refused, in percent (default 1, at most 3)' },
      },
      required: ['kind', 'amount'],
    },
  },
};

const tidy = (s, n) => String(s ?? '').replace(/[^\p{L}\p{N} .&+()_-]/gu, '').trim().slice(0, n);
const shown = (t) => ({ symbol: t.symbol, name: t.name, address: t.address, decimals: t.decimals, known: t.known, native: !!t.native });

// A token by symbol or address. null when it is neither a known symbol nor a token contract.
export async function tokenOf(env, t) {
  const s = String(t ?? '').trim(), up = s.toUpperCase().replace(/^\$/, '');
  if (up === 'ETH') return { symbol: 'ETH', name: 'Ether', address: null, decimals: 18, known: true, native: true };
  if (Object.hasOwn(KNOWN, up)) return { symbol: up, ...KNOWN[up], known: true };
  if (!isAddress(s, { strict: false })) return null;
  const a = getAddress(s), hit = Object.entries(KNOWN).find(([, v]) => v.address.toLowerCase() === a.toLowerCase());
  if (hit) return { symbol: hit[0], ...hit[1], known: true };
  const c = reader(env), read = (functionName) => c.readContract({ address: a, abi: ERC20, functionName }).catch(() => null);
  const [symbol, name, decimals] = await Promise.all([read('symbol'), read('name'), read('decimals')]);
  if (decimals == null || Number(decimals) > 36) return null;
  return { symbol: tidy(symbol, 16) || '?', name: tidy(name, 40) || 'Unnamed token', address: a, decimals: Number(decimals), known: false };
}

const amountOf = (s, decimals) => {
  const v = String(s ?? '').trim().replace(/,/g, '').replace(/^\$/, '');
  if (!/^\d{1,15}(\.\d{1,36})?$/.test(v)) return null;
  const [, frac = ''] = v.split('.');
  if (frac.length > decimals) return null;
  const n = parseUnits(v, decimals);
  return n > 0n ? n : null;
};
const inText = (text, address) => !!address && String(text || '').toLowerCase().includes(address.toLowerCase());

// The intent, checked and with its warnings, or {error}. `input` is the customer's request, as text.
export async function intentOf(env, args, input = '') {
  const kind = args?.kind, warn = [];
  if (kind === 'order') return orderIntent(env, args);
  if (kind === 'swap') {
    const tin = await tokenOf(env, args.from_token), tout = await tokenOf(env, args.to_token);
    if (!tin) return { error: 'from_token is not a token I can find: give a symbol from the list or a token contract address.' };
    if (!tout) return { error: 'to_token is not a token I can find: give a symbol from the list or a token contract address.' };
    const key = (t) => (t.native ? WETH : t.address).toLowerCase();
    if (key(tin) === key(tout)) return { error: 'Those are the same token' + (tin.native || tout.native ? ' (ETH and WETH are wrapped one to one in a wallet, not swapped).' : '.') };
    const raw = amountOf(args.amount, tin.decimals);
    if (!raw) return { error: 'amount must be a plain number above zero, such as "5" or "0.25", with at most ' + tin.decimals + ' decimals.' };
    const slip = args.slippage_pct == null ? DEFAULT_SLIPPAGE : Number(args.slippage_pct);
    if (!(slip >= 0.1 && slip <= MAX_SLIPPAGE)) return { error: 'slippage_pct must be between 0.1 and ' + MAX_SLIPPAGE + '.' };
    if (!(await routesFor(env, tin, tout)).length) return { error: 'There is no Uniswap v3 pool on Robinhood Chain that trades ' + tin.symbol + ' for ' + tout.symbol + ', directly or through USDG or ETH.' };
    for (const t of [tin, tout]) if (!t.known) warn.push({ code: 'token', text: t.symbol + ' (' + t.address + ') is not a token Zero Lux knows' + (inText(input, t.address) ? '.' : ', and its address was not in your request. Check it is the token you meant.') });
    return { intent: { kind, from_token: shown(tin), to_token: shown(tout), amount: formatUnits(raw, tin.decimals), raw: String(raw), slippage: slip }, warnings: warn };
  }
  if (kind === 'send') {
    const tok = await tokenOf(env, args.token);
    if (!tok) return { error: 'token is not a token I can find: give a symbol from the list or a token contract address.' };
    if (!isAddress(String(args.to ?? ''), { strict: false }) || /^0x0{40}$/i.test(String(args.to))) return { error: 'to must be the address to send to, exactly as the customer gave it.' };
    const to = getAddress(args.to), raw = amountOf(args.amount, tok.decimals);
    if (!raw) return { error: 'amount must be a plain number above zero, such as "5" or "0.25", with at most ' + tok.decimals + ' decimals.' };
    if (!inText(input, to)) warn.push({ code: 'recipient', text: 'The address it goes to was not in your request. Make sure ' + to + ' is the one you meant before you sign.' });
    if (!tok.known) warn.push({ code: 'token', text: tok.symbol + ' (' + tok.address + ') is not a token Zero Lux knows' + (inText(input, tok.address) ? '.' : ', and its address was not in your request.') });
    const code = await reader(env).getCode({ address: to }).catch(() => null);
    if (code && code !== '0x') warn.push({ code: 'contract', text: 'The address it goes to is a contract, not an ordinary wallet. Tokens sent to a contract that does not expect them can be lost.' });
    return { intent: { kind, token: shown(tok), to, amount: formatUnits(raw, tok.decimals), raw: String(raw) }, warnings: warn };
  }
  return { error: 'kind must be "swap", "send" or "order".' };
}

// The ways a swap can go: every v3 pool for the pair, and the best pool on each leg through USDG or WETH.
async function routesFor(env, tin, tout) {
  const c = reader(env), A = tin.native ? WETH : tin.address, B = tout.native ? WETH : tout.address;
  const pools = async (x, y) => {
    const found = await Promise.all(FEES.map((fee) => c.readContract({ address: FACTORY, abi: FACTORY_ABI, functionName: 'getPool', args: [x, y, fee] }).then((p) => ({ fee, pool: p })).catch(() => null)));
    const real = found.filter((f) => f && !/^0x0{40}$/i.test(f.pool));
    // How much of the token on the other side each pool holds: the deepest pool is tried first.
    const held = await Promise.all(real.map((f) => c.readContract({ address: y, abi: ERC20, functionName: 'balanceOf', args: [f.pool] }).catch(() => 0n)));
    return real.map((f, i) => ({ ...f, held: held[i] })).filter((f) => f.held > 0n).sort((a, b) => (b.held > a.held ? 1 : b.held < a.held ? -1 : 0));
  };
  const out = (await pools(A, B)).slice(0, 3).map((p) => ({ tokens: [A, B], fees: [p.fee] }));
  for (const mid of [USDG, WETH]) {
    if ([A, B].some((x) => x.toLowerCase() === mid.toLowerCase())) continue;
    const [one, two] = await Promise.all([pools(A, mid), pools(mid, B)]);
    if (one.length && two.length) out.push({ tokens: [A, mid, B], fees: [one[0].fee, two[0].fee] });
  }
  return out;
}

// The router call for one route. Output goes to `from`, through the router when it is unwrapped to ETH.
export function swapCall(route, tin, tout, amountIn, minOut, from, deadline) {
  const toRouter = tout.native, recipient = toRouter ? ADDRESS_THIS : from;
  const inner = route.fees.length === 1
    ? encodeFunctionData({ abi: ROUTER_ABI, functionName: 'exactInputSingle', args: [{ tokenIn: route.tokens[0], tokenOut: route.tokens[1], fee: route.fees[0], recipient, amountIn, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n }] })
    : encodeFunctionData({ abi: ROUTER_ABI, functionName: 'exactInput', args: [{ path: encodePacked(['address', 'uint24', 'address', 'uint24', 'address'], [route.tokens[0], route.fees[0], route.tokens[1], route.fees[1], route.tokens[2]]), recipient, amountIn, amountOutMinimum: minOut }] });
  const data = [inner, ...(toRouter ? [encodeFunctionData({ abi: ROUTER_ABI, functionName: 'unwrapWETH9', args: [minOut, from] })] : [])];
  return { to: ROUTER, data: encodeFunctionData({ abi: ROUTER_ABI, functionName: 'multicall', args: [BigInt(deadline), data] }), value: tin.native ? amountIn : 0n };
}
const outOf = (data) => decodeAbiParameters([{ type: 'uint256' }], decodeFunctionResult({ abi: ROUTER_ABI, functionName: 'multicall', data })[0])[0];
const why = (r) => String(r?.error?.shortMessage || r?.error?.message || r?.error || 'it would fail').replace(/https?:\/\/\S+/g, '').slice(0, 160);

// The calls for one wallet, simulated as that wallet. {ok, calls, effects, gas_eth} or {ok: false, error}.
export async function buildFor(env, intent, from, now = Date.now()) {
  if (intent.kind === 'order') return buildOrder(env, intent, from, now);
  const c = reader(env), who = getAddress(from);
  const fmt = (n, t) => formatUnits(n, t.decimals) + ' ' + t.symbol;
  const holds = (t) => (t.native ? c.getBalance({ address: who }) : c.readContract({ address: t.address, abi: ERC20, functionName: 'balanceOf', args: [who] }));
  const price = c.getGasPrice().catch(() => 0n);
  if (intent.kind === 'send') {
    const t = intent.token, amt = BigInt(intent.raw), have = await holds(t);
    if (have < amt) return { ok: false, error: 'This wallet holds ' + fmt(have, t) + ', which is less than ' + fmt(amt, t) + '.' };
    const call = t.native ? { to: intent.to, data: '0x', value: amt, what: 'Send ' + fmt(amt, t) } : { to: t.address, data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [intent.to, amt] }), value: 0n, what: 'Send ' + fmt(amt, t) };
    const sim = await c.simulateCalls({ account: who, calls: [call] });
    if (sim.results[0].status !== 'success') return { ok: false, error: 'The chain says this send would fail: ' + why(sim.results[0]) };
    const gas = sim.results[0].gasUsed;
    return { ok: true, calls: [wire(call)], effects: { kind: 'send', pay: { ...t, amount: formatUnits(amt, t.decimals), raw: String(amt) }, to: intent.to }, gas: String(gas), gas_eth: formatUnits(gas * (await price), 18) };
  }
  const tin = intent.from_token, tout = intent.to_token, amt = BigInt(intent.raw), have = await holds(tin);
  if (have < amt) return { ok: false, error: 'This wallet holds ' + fmt(have, tin) + ', which is less than ' + fmt(amt, tin) + '.' };
  const approve = tin.native || (await c.readContract({ address: tin.address, abi: ERC20, functionName: 'allowance', args: [who, ROUTER] })) >= amt ? null
    : { to: tin.address, data: encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [ROUTER, amt] }), value: 0n, what: 'Let the Uniswap router take exactly ' + fmt(amt, tin) };
  const deadline = Math.floor(now / 1000) + DEADLINE_S, routes = await routesFor(env, tin, tout);
  // Every route, simulated as this wallet with nothing held back, to find what each would pay.
  const tried = await Promise.all(routes.map(async (route) => {
    const sim = await c.simulateCalls({ account: who, calls: [...(approve ? [approve] : []), swapCall(route, tin, tout, amt, 0n, who, deadline)] }).catch((e) => ({ results: [{ status: 'failure', error: e }] }));
    const last = sim.results[sim.results.length - 1];
    return last?.status === 'success' ? { route, out: outOf(last.data) } : { route, error: why(last) };
  }));
  const best = tried.filter((t) => t.out > 0n).sort((a, b) => (b.out > a.out ? 1 : -1))[0];
  if (!best) return { ok: false, error: 'The chain says this swap would fail for this wallet' + (tried[0]?.error ? ': ' + tried[0].error : '.') };
  const min = (best.out * BigInt(Math.round((100 - intent.slippage) * 100))) / 10_000n;
  const swap = { ...swapCall(best.route, tin, tout, amt, min, who, deadline), what: 'Swap ' + fmt(amt, tin) + ' for at least ' + fmt(min, tout) };
  const calls = [...(approve ? [approve] : []), swap];
  const sim = await c.simulateCalls({ account: who, calls });
  const bad = sim.results.find((r) => r.status !== 'success');
  if (bad) return { ok: false, error: 'The chain says this swap would fail for this wallet: ' + why(bad) };
  const gas = sim.results.reduce((s, r) => s + r.gasUsed, 0n);
  const sym = (a) => (a.toLowerCase() === WETH.toLowerCase() ? 'ETH' : Object.entries(KNOWN).find(([, v]) => v.address.toLowerCase() === a.toLowerCase())?.[0] || (a === tin.address ? tin.symbol : tout.symbol));
  return {
    ok: true, calls: calls.map(wire), deadline,
    effects: { kind: 'swap', pay: { ...tin, amount: formatUnits(amt, tin.decimals), raw: String(amt) }, get: { ...tout, expected: formatUnits(outOf(sim.results[sim.results.length - 1].data), tout.decimals), min: formatUnits(min, tout.decimals), min_raw: String(min) }, route: best.route.tokens.map(sym).join(' > '), fees: best.route.fees.map((f) => f / 10_000 + '%'), slippage: intent.slippage, router: ROUTER, approval: !!approve },
    gas: String(gas), gas_eth: formatUnits(gas * (await price), 18),
  };
}
const wire = (c) => ({ to: c.to, data: c.data, value: String(c.value), what: c.what });

// What the agent is told, and the row kept. `who` is the customer's wallet when the run knows it.
export async function prepareTx(env, args, { runId, agentId, input, who, made }) {
  if (made >= PER_RUN) return 'This run has prepared as many transactions as it may (' + PER_RUN + '). Answer with what you have.';
  let r;
  try { r = await intentOf(env, args, typeof input === 'string' ? input : JSON.stringify(input ?? '')); } catch { return 'The chain did not answer, so the transaction could not be prepared. Say so in your answer.'; }
  if (r.error) return 'Not prepared: ' + r.error;
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const now = new Date(), until = new Date(now.getTime() + KEEP_DAYS * 86_400_000);
  await env.DB.prepare('INSERT INTO tx_intents (id, run_id, agent_id, intent, warnings, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, runId, agentId, JSON.stringify(r.intent), JSON.stringify(r.warnings), now.toISOString(), until.toISOString()).run();
  const i = r.intent;
  if (i.kind === 'order') {
    let fits = '';
    if (who) { try { const b = await buildFor(env, i, who); fits = b.ok ? ' Checked for the paying wallet just now: it can be written.' : ' Checked for the paying wallet just now, it could NOT be written: ' + b.error + ' Tell the customer.'; } catch { fits = ''; } }
    return 'Prepared a limit order to ' + orderWords(i) + '. The customer reviews and signs it at https://zerolux.fun/t/' + id + ' (put that address on a line of its own in your answer). It is not placed until they sign it in their own wallet. Once they do, Zero Lux fills it by itself when the pool reaches their price, never at a worse price than theirs; their money stays in their own wallet until a fill, and they can see or cancel it at https://zerolux.fun/orders. The market is about $' + Number(r.market).toPrecision(6) + ' now, so ' + (r.reached ? 'it would fill soon after they sign.' : 'it waits for the price to come to it.') + ' Say it is ready to sign, never that it is placed or filled.' + fits + ' The link works for ' + KEEP_DAYS + ' days.';
  }
  const what = i.kind === 'swap' ? 'a swap of ' + i.amount + ' ' + i.from_token.symbol + ' for ' + i.to_token.symbol + ' through Uniswap' : 'a send of ' + i.amount + ' ' + i.token.symbol + ' to ' + i.to;
  let check = '';
  if (who) {
    try { const b = await buildFor(env, i, who); check = b.ok ? (i.kind === 'swap' ? ' Simulated for the paying wallet just now: it would get about ' + Number(b.effects.get.expected).toPrecision(6) + ' ' + b.effects.get.symbol + ' (at least ' + Number(b.effects.get.min).toPrecision(6) + ').' : ' Simulated for the paying wallet just now: it would go through.') : ' Simulated for the paying wallet just now, it would NOT go through: ' + b.error + ' Tell the customer.'; }
    catch { check = ''; }
  }
  return 'Prepared ' + what + '. The customer reviews and signs it at https://zerolux.fun/t/' + id + ' (put that address on a line of its own in your answer). Nothing is sent until they sign it in their own wallet, and it is simulated for their wallet when they open it, so say it is ready to sign, never that it is done.' + check
    + (r.warnings.length ? ' The page will warn them: ' + r.warnings.map((w) => w.text).join(' ') : '') + ' The link works for ' + KEEP_DAYS + ' days.';
}

// ---- the page's two calls ----
async function rowOf(env, id) {
  if (!/^[0-9a-f]{32}$/.test(id)) return null;
  return env.DB.prepare('SELECT t.*, a.name AS agent_name FROM tx_intents t LEFT JOIN agents a ON a.id = t.agent_id WHERE t.id = ?').bind(id).first();
}
export async function txView(env, id) {
  const row = await rowOf(env, id);
  if (!row) return json({ error: 'No transaction at this address.' }, 404);
  return json({ id: row.id, ...JSON.parse(row.intent), warnings: JSON.parse(row.warnings || '[]'), agent: { id: row.agent_id, name: row.agent_name }, run: row.run_id, created_at: row.created_at, expires_at: row.expires_at, expired: row.expires_at < new Date().toISOString(), router: ROUTER, chain_id: 4663 });
}
export async function txBuild(request, env, id) {
  const row = await rowOf(env, id);
  if (!row) return json({ error: 'No transaction at this address.' }, 404);
  if (row.expires_at < new Date().toISOString()) return json({ error: 'This transaction has expired. Ask the agent again.' }, 410);
  const body = await readJson(request);
  if (!isAddress(String(body?.from ?? ''), { strict: false })) return json({ error: 'Send {"from"}: the wallet that will sign.' }, 400);
  if (!(await allow(env, 'txbuild:' + clientKey(request), 300))) return json({ error: 'Too many checks from this network today.' }, 429);
  try { return json(await buildFor(env, JSON.parse(row.intent), body.from)); }
  catch { return json({ ok: false, error: 'The chain did not answer just now. Try again in a moment.' }, 503); }
}
