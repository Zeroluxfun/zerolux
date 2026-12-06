// The signing page's own check of a prepared transaction (public/tx.js; bundled to public/txlib.js).
//
// The server builds the calls a wallet will sign (src/act.js). This file decodes those calls in the customer's
// browser and compares them, field by field, with what the card says. Any difference and the page offers nothing
// to sign. So a fault or a compromise on the server, or an agent talked into something, cannot put a different
// recipient, token or amount in front of the wallet than the one the customer read.
//
// checkCalls(card, built, from, now) -> { ok, problems: [plain sentences], shows: {pay, min, to} }
//   card  : GET /api/tx/:id   (kind, from_token, to_token, token, to, raw, slippage, router)
//   built : POST /api/tx/:id/build   (calls [{to, data, value}], effects)
//   from  : the connected wallet
import { decodeFunctionData, parseAbi, getAddress, parseUnits, formatUnits } from 'viem';

export const ROUTER = '0xCaf681a66D020601342297493863E78C959E5cb2';
export const WETH = '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73';
export const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const ADDRESS_THIS = '0x0000000000000000000000000000000000000002';
const ERC20 = parseAbi(['function approve(address spender, uint256 amount) returns (bool)', 'function transfer(address to, uint256 amount) returns (bool)']);
const ROUTER_ABI = parseAbi([
  'struct ExactInputSingleParams { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }',
  'struct ExactInputParams { bytes path; address recipient; uint256 amountIn; uint256 amountOutMinimum; }',
  'function exactInputSingle(ExactInputSingleParams params) payable returns (uint256 amountOut)',
  'function exactInput(ExactInputParams params) payable returns (uint256 amountOut)',
  'function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)',
  'function unwrapWETH9(uint256 amountMinimum, address recipient) payable',
]);

const same = (a, b) => { try { return getAddress(a) === getAddress(b); } catch { return false; } };
const decode = (abi, data) => { try { return decodeFunctionData({ abi, data }); } catch { return null; } };

export function checkCalls(card, built, from, now = Date.now()) {
  const problems = [], no = (s) => problems.push(s);
  const calls = Array.isArray(built?.calls) ? built.calls : [];
  const val = (c) => { try { return BigInt(c.value || 0); } catch { return -1n; } };
  const shows = {};
  if (!from || !/^0x[0-9a-fA-F]{40}$/.test(from)) no('No wallet is connected.');
  if (card.kind === 'send') {
    const t = card.token, raw = BigInt(card.raw);
    if (calls.length !== 1) no('A send is one transaction, and this is ' + calls.length + '.');
    const c = calls[0] || {};
    if (t.native) {
      if (!same(c.to, card.to)) no('It would send to a different address than the card shows.');
      if (val(c) !== raw) no('It would send a different amount of ETH than the card shows.');
      if (c.data && c.data !== '0x') no('A plain ETH send carries no other instructions, and this one does.');
    } else {
      const d = decode(ERC20, c.data);
      if (!same(c.to, t.address)) no('It is for a different token than the card shows.');
      if (!d || d.functionName !== 'transfer') no('It is not a plain transfer.');
      else { if (!same(d.args[0], card.to)) no('It would send to a different address than the card shows.'); if (d.args[1] !== raw) no('It would send a different amount than the card shows.'); }
      if (val(c) !== 0n) no('It would also send ETH.');
    }
    shows.pay = formatUnits(raw, t.decimals) + ' ' + t.symbol; shows.to = card.to;
    return { ok: !problems.length, problems, shows };
  }
  if (card.kind !== 'swap') return { ok: false, problems: ['This is not a kind of transaction this page knows.'], shows };
  const tin = card.from_token, tout = card.to_token, raw = BigInt(card.raw);
  const A = tin.native ? WETH : tin.address, B = tout.native ? WETH : tout.address;
  if (calls.length < 1 || calls.length > 2) no('A swap is one or two transactions, and this is ' + calls.length + '.');
  if (calls.length === 2) {
    const [a] = calls, d = decode(ERC20, a.data);
    if (tin.native) no('Paying with ETH needs no approval, and this asks for one.');
    if (!same(a.to, tin.address)) no('The approval is for a different token than the one you pay with.');
    if (!d || d.functionName !== 'approve') no('The first transaction is not an approval.');
    else { if (!same(d.args[0], ROUTER)) no('The approval is for someone other than the Uniswap router.'); if (d.args[1] !== raw) no('The approval is for a different amount than you pay.'); }
    if (val(a) !== 0n) no('The approval would also send ETH.');
  }
  const s = calls[calls.length - 1] || {}, m = decode(ROUTER_ABI, s.data);
  if (!same(s.to, ROUTER)) no('The swap does not go to the Uniswap router.');
  if (!m || m.functionName !== 'multicall') { no('The swap is not in the form this page knows.'); return { ok: false, problems, shows }; }
  const [deadline, inner] = m.args;
  if (deadline < BigInt(Math.floor(now / 1000)) || deadline > BigInt(Math.floor(now / 1000) + 3600)) no('Its deadline is not within the next hour.');
  if (val(s) !== (tin.native ? raw : 0n)) no('It would send a different amount of ETH than the card shows.');
  if (inner.length !== (tout.native ? 2 : 1)) no('The swap carries ' + inner.length + ' steps, not the ' + (tout.native ? 2 : 1) + ' this page expects.');
  const first = decode(ROUTER_ABI, inner[0]);
  let min = null;
  const payTo = tout.native ? ADDRESS_THIS : from;
  if (first?.functionName === 'exactInputSingle') {
    const p = first.args[0];
    if (!same(p.tokenIn, A) || !same(p.tokenOut, B)) no('The swap is between different tokens than the card shows.');
    if (p.amountIn !== raw) no('The swap pays a different amount than the card shows.');
    if (!same(p.recipient, payTo)) no('What the swap buys would go to a different wallet than yours.');
    if (p.sqrtPriceLimitX96 !== 0n) no('The swap carries a price limit this page did not expect.');
    min = p.amountOutMinimum;
  } else if (first?.functionName === 'exactInput') {
    const p = first.args[0], path = String(p.path).toLowerCase().replace(/^0x/, '');
    // A path is token (20 bytes), fee (3), token, fee (3), token. Through USDG or WETH only.
    const hop = (i) => '0x' + path.slice(i, i + 40);
    if (path.length !== 2 * (20 + 3 + 20 + 3 + 20)) no('The swap goes through more pools than this page allows.');
    else {
      if (!same(hop(0), A) || !same(hop(path.length - 40), B)) no('The swap is between different tokens than the card shows.');
      if (!same(hop(46), USDG) && !same(hop(46), WETH)) no('The swap goes through a token other than USDG or ETH.');
    }
    if (p.amountIn !== raw) no('The swap pays a different amount than the card shows.');
    if (!same(p.recipient, payTo)) no('What the swap buys would go to a different wallet than yours.');
    min = p.amountOutMinimum;
  } else no('The swap is not in the form this page knows.');
  if (tout.native) {
    const u = decode(ROUTER_ABI, inner[1] || '0x');
    if (!u || u.functionName !== 'unwrapWETH9') no('The ETH would not be unwrapped to your wallet.');
    else { if (!same(u.args[1], from)) no('The ETH would go to a different wallet than yours.'); if (min !== null && u.args[0] !== min) no('The ETH it promises does not match the swap.'); }
  }
  // The least it may pay must be within the slippage the card shows of what the chain said it would pay.
  if (min !== null) {
    let expected = null; try { expected = parseUnits(String(built.effects?.get?.expected ?? ''), tout.decimals); } catch {}
    const floor = expected === null ? null : (expected * BigInt(Math.round((100 - Number(card.slippage)) * 100))) / 10_000n;
    if (min <= 0n) no('It would accept getting nothing back.');
    else if (floor === null || min + 1n < floor) no('It would accept a worse price than the ' + card.slippage + '% the card allows.');
    shows.min = formatUnits(min, tout.decimals) + ' ' + tout.symbol;
  }
  shows.pay = formatUnits(raw, tin.decimals) + ' ' + tin.symbol;
  return { ok: !problems.length, problems, shows };
}
export { formatUnits };
