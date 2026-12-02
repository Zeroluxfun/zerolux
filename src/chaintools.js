// Deeper reads of Robinhood Chain for an agent's read_chain tool (src/tools.js): a contract's verified source, what a
// transaction did call by call, and what a call would do if it were sent.
//
// None of these can move money or change anything. "source" reads Sourcify, the public registry of verified contracts.
// "trace" asks our node to replay a transaction that already happened. "simulate" asks our node to run a call against
// the latest block and throw the result away: nothing is signed, nothing is sent, and no key is involved.
//
// Everything these return is text from outside (a contract's comments, a revert string), handed to the agent as data.
import { isAddress, getAddress, parseAbi, formatUnits, encodeFunctionData, decodeFunctionResult, decodeErrorResult, hexToBigInt } from 'viem';

const SOURCIFY = 'https://sourcify.dev/server/v2/contract/4663/';
const SOURCE_CHARS = 9_000, MAX_CALLS = 60, MAX_MOVES = 20;
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const ETH_LOG = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'; // where a simulated ETH transfer is reported (ERC-7528)
const erc20 = parseAbi(['function symbol() view returns (string)', 'function decimals() view returns (uint8)']);
// The failures a contract most often gives. Any other custom error is shown as its four bytes.
const errors = parseAbi(['error Error(string)', 'error Panic(uint256)', 'error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)', 'error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)', 'error OwnableUnauthorizedAccount(address account)', 'error AccessControlUnauthorizedAccount(address account, bytes32 neededRole)', 'error EnforcedPause()']);
// The calls an agent will meet most, by their first four bytes. Anything else is shown as its four bytes.
const KNOWN = {
  '0xa9059cbb': 'transfer(address,uint256)', '0x23b872dd': 'transferFrom(address,address,uint256)', '0x095ea7b3': 'approve(address,uint256)',
  '0x70a08231': 'balanceOf(address)', '0xdd62ed3e': 'allowance(address,address)', '0x18160ddd': 'totalSupply()',
  '0xe3ee160e': 'transferWithAuthorization(...)', '0xef55bec6': 'receiveWithAuthorization(...)', '0xd505accf': 'permit(...)',
  '0x82ad56cb': 'aggregate3(...)', '0xac9650d8': 'multicall(bytes[])', '0xd0e30db0': 'deposit()', '0x2e1a7d4d': 'withdraw(uint256)',
  '0x40c10f19': 'mint(address,uint256)', '0x42966c68': 'burn(uint256)', '0x3659cfe6': 'upgradeTo(address)', '0x4f1ef286': 'upgradeToAndCall(address,bytes)',
  '0xf2fde38b': 'transferOwnership(address)', '0x715018a6': 'renounceOwnership()', '0x8da5cb5b': 'owner()',
};
const addr = (x, what) => { if (!isAddress(String(x || ''))) throw new Error(`${what} is not a valid address`); return getAddress(String(x)); };
const text = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));
const eth = (hex) => { try { const n = hexToBigInt(hex || '0x0'); return n > 0n ? formatUnits(n, 18) : null; } catch { return null; } };
const fnOf = (input) => { const sel = String(input || '0x').slice(0, 10); return sel.length < 10 ? '(no data: a plain transfer)' : KNOWN[sel] || sel; };

// A contract's verified source. `file` picks one file by path; `offset` reads on from where the last read stopped.
export async function source(a, f = fetch) {
  const address = addr(a.address, 'address');
  const res = await f(SOURCIFY + address + '?fields=sources,abi,compilation,proxyResolution', { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(12_000) });
  if (res.status === 404) return text({ address, verified: false, note: 'No verified source for this address on Sourcify, the public registry this reads. It may be unverified, verified only elsewhere, or not a contract. Use action "account" to see whether it holds code.' });
  if (!res.ok) throw new Error('the source registry did not answer (' + res.status + ')');
  const d = await res.json(), files = Object.entries(d.sources || {}).map(([path, v]) => ({ path, chars: String(v?.content || '').length }));
  const main = String(d.compilation?.fullyQualifiedName || '').split(':')[0];
  const want = a.file ? String(a.file) : files.some((x) => x.path === main) ? main : files[0]?.path;
  const body = String(d.sources?.[want]?.content ?? ''), from = Math.max(0, Math.floor(Number(a.offset) || 0)), part = body.slice(from, from + SOURCE_CHARS);
  if (a.file && !(want in (d.sources || {}))) throw new Error('this contract has no file by that path; its files are: ' + files.map((x) => x.path).slice(0, 30).join(', '));
  const proxy = d.proxyResolution?.isProxy ? { type: d.proxyResolution.proxyType || null, implementations: (d.proxyResolution.implementations || []).slice(0, 4).map((i) => ({ address: i.address, name: i.name || null })), note: 'This is a proxy: the logic lives in the implementation. Read its source with action "source" and that address.' } : null;
  const functions = (d.abi || []).filter((x) => x.type === 'function').slice(0, 60).map((x) => `${x.name}(${(x.inputs || []).map((i) => i.type).join(',')})${x.stateMutability === 'view' || x.stateMutability === 'pure' ? ' view' : x.stateMutability === 'payable' ? ' payable' : ''}`);
  return text({ address, verified: d.runtimeMatch || d.match || true, name: d.compilation?.name || null, compiler: d.compilation?.compilerVersion || null, proxy,
    files: files.slice(0, 30).map((x) => x.path + ' (' + x.chars + ')'), ...(files.length > 30 ? { files_more: files.length - 30 } : {}), functions, file: want || null, offset: from,
    ...(from + part.length < body.length ? { more: true, next_offset: from + part.length, note: `This file has ${body.length} characters. Read on with the same file and "offset": ${from + part.length}.` } : {}),
    source: part });
}

// What a transaction did, call by call: every internal call in order, what moved, and where it failed if it did.
export async function trace(c, a) {
  const hash = String(a.hash || '');
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error('hash is not a transaction hash');
  const [t, rc] = await Promise.all([c.request({ method: 'debug_traceTransaction', params: [hash, { tracer: 'callTracer' }] }), c.getTransactionReceipt({ hash })]);
  if (!t) throw new Error('our node has no trace for that transaction');
  const calls = []; let total = 0;
  const walk = (n, depth) => {
    total++;
    if (calls.length < MAX_CALLS) calls.push({ depth, type: n.type || 'CALL', from: n.from, to: n.to || null, function: fnOf(n.input), ...(eth(n.value) ? { eth: eth(n.value) } : {}), ...(n.error ? { failed: String(n.revertReason || n.error).slice(0, 160) } : {}) });
    for (const k of n.calls || []) walk(k, depth + 1);
  };
  walk(t, 0);
  const moves = rc.logs.filter((l) => l.topics[0] === TRANSFER && l.topics.length === 3).slice(0, MAX_MOVES).map((l) => ({ token: l.address, from: '0x' + l.topics[1].slice(26), to: '0x' + l.topics[2].slice(26), raw_amount: BigInt(l.data === '0x' ? 0 : l.data) }));
  return text({ hash, status: rc.status, block: rc.blockNumber, calls_total: total, calls, ...(total > calls.length ? { note: `Only the first ${calls.length} of ${total} calls are listed.` } : {}), token_transfers: await named(c, moves), log_count: rc.logs.length });
}

// Adds each token's symbol and a readable amount, for the first few tokens.
async function named(c, moves) {
  const tokens = [...new Set(moves.map((m) => m.token.toLowerCase()))].filter((t) => t !== ETH_LOG).slice(0, 5); if (!tokens.length) return moves;
  let r = []; try { r = await c.multicall({ contracts: tokens.flatMap((address) => [{ address, abi: erc20, functionName: 'symbol' }, { address, abi: erc20, functionName: 'decimals' }]), allowFailure: true }); } catch { return moves; }
  const info = new Map(tokens.map((t, i) => [t, { symbol: r[i * 2]?.status === 'success' ? String(r[i * 2].result).slice(0, 20) : null, decimals: r[i * 2 + 1]?.status === 'success' ? Number(r[i * 2 + 1].result) : null }]));
  return moves.map((m) => { const k = info.get(m.token.toLowerCase()); return k && k.decimals != null ? { ...m, symbol: k.symbol, amount: formatUnits(BigInt(m.raw_amount), k.decimals) } : m; });
}

// What a call would do if it were sent now: whether it would succeed, what it would return or why it would fail, and
// what would move. It is run against the latest block and thrown away. Nothing is signed and nothing is sent.
export async function simulate(c, a) {
  const to = addr(a.address, 'address'), from = a.from ? addr(a.from, 'from') : '0x0000000000000000000000000000000000000000';
  let data = '0x', abi = null;
  if (a.signature) {
    const signature = String(a.signature).trim().slice(0, 300);
    if (!/^function\s+\w+\s*\(/.test(signature)) throw new Error('signature must look like "function name(types)" or "function name(types) returns (types)"');
    abi = parseAbi([signature]); data = encodeFunctionData({ abi, functionName: abi[0].name, args: (Array.isArray(a.args) ? a.args : []).slice(0, 12) });
  } else if (a.data != null) { data = String(a.data); if (!/^0x([0-9a-fA-F]{2}){0,5000}$/.test(data)) throw new Error('data must be hex bytes starting with 0x'); }
  let value = 0n; if (a.value != null && a.value !== '') { const m = /^(\d{1,12})(?:\.(\d{1,18}))?$/.exec(String(a.value).trim()); if (!m) throw new Error('value is an amount of ETH, such as "0.01"'); value = BigInt(m[1]) * 10n ** 18n + BigInt((m[2] || '').padEnd(18, '0') || '0'); }
  const out = await c.request({ method: 'eth_simulateV1', params: [{ blockStateCalls: [{ calls: [{ from, to, data, ...(value ? { value: '0x' + value.toString(16) } : {}) }] }], validation: false, traceTransfers: true }, 'latest'] });
  const r = out?.[0]?.calls?.[0]; if (!r) throw new Error('our node returned no result for that call');
  const ok = r.status === '0x1', res = { simulated: true, note: 'This call was not sent. It was run against the latest block and thrown away.', from, to, function: abi ? abi[0].name : fnOf(data), would_succeed: ok, gas_used: Number(hexToBigInt(r.gasUsed || '0x0')) };
  if (ok) {
    if (abi && abi[0].outputs?.length && r.returnData && r.returnData !== '0x') { try { res.returns = decodeFunctionResult({ abi, functionName: abi[0].name, data: r.returnData }); } catch { res.returns_raw = String(r.returnData).slice(0, 600); } }
    else if (r.returnData && r.returnData !== '0x') res.returns_raw = String(r.returnData).slice(0, 600);
    const logs = r.logs || [];
    res.eth_transfers = logs.filter((l) => String(l.address).toLowerCase() === ETH_LOG && l.topics?.[0] === TRANSFER).slice(0, MAX_MOVES).map((l) => ({ from: '0x' + l.topics[1].slice(26), to: '0x' + l.topics[2].slice(26), eth: formatUnits(BigInt(l.data === '0x' ? 0 : l.data), 18) }));
    res.token_transfers = await named(c, logs.filter((l) => String(l.address).toLowerCase() !== ETH_LOG && l.topics?.[0] === TRANSFER && l.topics.length === 3).slice(0, MAX_MOVES).map((l) => ({ token: l.address, from: '0x' + l.topics[1].slice(26), to: '0x' + l.topics[2].slice(26), raw_amount: BigInt(l.data === '0x' ? 0 : l.data) })));
    res.other_events = logs.filter((l) => l.topics?.[0] !== TRANSFER).length;
  } else {
    const d = r.error?.data;
    let why = null; if (d && d !== '0x') { try { const e = decodeErrorResult({ abi: errors, data: d }); why = e.errorName === 'Error' ? String(e.args[0]).slice(0, 200) : e.errorName === 'Panic' ? 'Panic code ' + String(e.args[0]) : e.errorName + '(' + (e.args || []).map(String).join(', ').slice(0, 160) + ')'; } catch { why = 'custom error ' + String(d).slice(0, 10) + ' (the contract\'s source says which error has these four bytes)'; } }
    res.would_fail_with = why || String(r.error?.message || 'execution reverted').slice(0, 160);
  }
  return text(res);
}
