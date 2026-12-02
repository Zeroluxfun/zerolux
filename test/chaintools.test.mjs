// The deeper chain reads (src/chaintools.js): a contract's verified source, a transaction call by call, and what a
// call would do. The registry and the node are stand-ins; nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeFunctionData, encodeAbiParameters, encodeErrorResult, parseAbi, pad, toHex } from 'viem';
const { source, trace, simulate } = await import('../src/chaintools.js');

const A = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', B = '0x68184C449E1a8f34fA18d289737129FD27B66f8F', ME = '0xf07E0d9409A8610ef5E2C44BC03A65D6D27547DF', DEAD = '0x000000000000000000000000000000000000dEaD';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const topic = (a) => pad(a.toLowerCase(), { size: 32 });
const moved = (token, from, to, n) => ({ address: token, topics: [TRANSFER, topic(from), topic(to)], data: toHex(BigInt(n), { size: 32 }) });
// A node that answers the two special methods from a script, and says every token is USDG with six decimals.
const node = (answers) => ({ asked: [], async request(q) { this.asked.push(q); return answers[q.method]; }, async getTransactionReceipt() { return answers.receipt; },
  async multicall({ contracts }) { return contracts.map((c) => ({ status: 'success', result: c.functionName === 'symbol' ? 'USDG' : 6 })); } });
const registry = (status, body) => async (url) => { registry.asked = String(url); return new Response(JSON.stringify(body), { status }); };

test('source gives the main file, says when a contract is a proxy, and reads on through a long file', async () => {
  const long = '// SPDX\n' + 'x'.repeat(20_000);
  const body = { runtimeMatch: 'exact_match', compilation: { name: 'Vault', compilerVersion: '0.8.29', fullyQualifiedName: 'src/Vault.sol:Vault' }, proxyResolution: { isProxy: true, proxyType: 'EIP1967Proxy', implementations: [{ address: B, name: 'VaultV2' }] },
    sources: { 'lib/Ownable.sol': { content: 'contract Ownable {}' }, 'src/Vault.sol': { content: long } }, abi: [{ type: 'function', name: 'withdraw', inputs: [{ type: 'uint256' }], stateMutability: 'nonpayable' }, { type: 'function', name: 'owner', inputs: [], stateMutability: 'view' }, { type: 'event', name: 'Swept' }] };
  const d = JSON.parse(await source({ address: A.toLowerCase() }, registry(200, body)));
  assert.ok(registry.asked.endsWith('/4663/' + A + '?fields=sources,abi,compilation,proxyResolution'));
  assert.equal(d.name, 'Vault'); assert.equal(d.file, 'src/Vault.sol'); assert.equal(d.source.length, 9_000); assert.ok(d.source.startsWith('// SPDX')); assert.equal(d.more, true); assert.equal(d.next_offset, 9_000);
  assert.deepEqual(d.proxy.implementations, [{ address: B, name: 'VaultV2' }]); assert.deepEqual(d.functions, ['withdraw(uint256)', 'owner() view']); assert.deepEqual(d.files, ['lib/Ownable.sol (19)', 'src/Vault.sol (20008)']);
  const rest = JSON.parse(await source({ address: A, file: 'src/Vault.sol', offset: 18_000 }, registry(200, body)));
  assert.equal(rest.source.length, 2_008); assert.equal(rest.more, undefined);
  assert.equal(JSON.parse(await source({ address: A, file: 'lib/Ownable.sol' }, registry(200, body))).source, 'contract Ownable {}');
  await assert.rejects(source({ address: A, file: 'nope.sol' }, registry(200, body)), /no file by that path/);
  assert.equal(JSON.parse(await source({ address: A }, registry(404, {}))).verified, false);
  await assert.rejects(source({ address: 'not an address' }, registry(200, body)), /not a valid address/);
  await assert.rejects(source({ address: A }, registry(503, {})), /did not answer/);
});

test('trace lists every call in order with its depth, names the common ones, and shows where one failed', async () => {
  const c = node({ debug_traceTransaction: { type: 'CALL', from: ME, to: A, input: '0xeb218483aa', value: '0xde0b6b3a7640000', calls: [
    { type: 'DELEGATECALL', from: A, to: B, input: '0xa9059cbb' + '00'.repeat(64), calls: [{ type: 'STATICCALL', from: A, to: B, input: '0x70a08231' + '00'.repeat(32) }] },
    { type: 'CALL', from: A, to: DEAD, input: '0x', value: '0x0', error: 'execution reverted', revertReason: 'Not the owner' }] },
    receipt: { status: 'reverted', blockNumber: 12n, logs: [moved(A, ME, DEAD, 2_500_000)] } });
  const d = JSON.parse(await trace(c, { hash: '0x' + 'ab'.repeat(32) }));
  assert.deepEqual(c.asked[0], { method: 'debug_traceTransaction', params: ['0x' + 'ab'.repeat(32), { tracer: 'callTracer' }] });
  assert.equal(d.calls_total, 4); assert.deepEqual(d.calls.map((x) => x.depth), [0, 1, 2, 1]);
  assert.deepEqual(d.calls.map((x) => x.function), ['0xeb218483', 'transfer(address,uint256)', 'balanceOf(address)', '(no data: a plain transfer)']);
  assert.equal(d.calls[0].eth, '1'); assert.equal(d.calls[3].failed, 'Not the owner'); assert.equal(d.status, 'reverted');
  assert.deepEqual(d.token_transfers[0], { token: A, from: ME.toLowerCase(), to: DEAD.toLowerCase(), raw_amount: '2500000', symbol: 'USDG', amount: '2.5' });
  await assert.rejects(trace(c, { hash: '0x12' }), /not a transaction hash/);
  // A very long transaction is cut, and says so.
  const big = node({ debug_traceTransaction: { type: 'CALL', from: ME, to: A, input: '0x', calls: Array.from({ length: 90 }, () => ({ type: 'CALL', from: A, to: B, input: '0x' })) }, receipt: { status: 'success', blockNumber: 1n, logs: [] } });
  const b = JSON.parse(await trace(big, { hash: '0x' + 'cd'.repeat(32) })); assert.equal(b.calls.length, 60); assert.equal(b.calls_total, 91); assert.match(b.note, /first 60 of 91/);
});

test('simulate runs a call without sending it, and says what would move or why it would fail', async () => {
  const erc20 = parseAbi(['function transfer(address to, uint256 amount) returns (bool)']);
  const ok = node({ eth_simulateV1: [{ calls: [{ status: '0x1', gasUsed: '0xbba6', returnData: encodeAbiParameters([{ type: 'bool' }], [true]), logs: [moved(A, ME, DEAD, 10_000), moved('0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', ME, DEAD, 10n ** 16n), { address: A, topics: ['0x' + '11'.repeat(32)], data: '0x' }] }] }] });
  const d = JSON.parse(await simulate(ok, { address: A, from: ME, signature: 'function transfer(address to, uint256 amount) returns (bool)', args: [DEAD, '10000'], value: '0.01' }));
  const sent = ok.asked[0]; assert.equal(sent.method, 'eth_simulateV1'); assert.equal(sent.params[1], 'latest'); assert.equal(sent.params[0].traceTransfers, true);
  assert.deepEqual(sent.params[0].blockStateCalls[0].calls[0], { from: ME, to: A, data: encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [DEAD, 10_000n] }), value: '0x2386f26fc10000' });
  assert.equal(d.simulated, true); assert.match(d.note, /was not sent/); assert.equal(d.would_succeed, true); assert.equal(d.returns, true); assert.equal(d.gas_used, 48038);
  assert.deepEqual(d.token_transfers, [{ token: A, from: ME.toLowerCase(), to: DEAD.toLowerCase(), raw_amount: '10000', symbol: 'USDG', amount: '0.01' }]);
  assert.deepEqual(d.eth_transfers, [{ from: ME.toLowerCase(), to: DEAD.toLowerCase(), eth: '0.01' }]); assert.equal(d.other_events, 1);
  // A call that would fail gives its reason: a message, a known error by name, or the four bytes of one it does not know.
  const fail = (data) => node({ eth_simulateV1: [{ calls: [{ status: '0x0', gasUsed: '0x1', returnData: '0x', logs: [], error: { message: 'execution reverted', data } }] }] });
  const why = async (data) => JSON.parse(await simulate(fail(data), { address: A, data: '0x12345678' })).would_fail_with;
  assert.equal(await why(encodeErrorResult({ abi: parseAbi(['error Error(string)']), args: ['Not the owner'] })), 'Not the owner');
  assert.match(await why(encodeErrorResult({ abi: parseAbi(['error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)']), args: [ME, 5n, 9n] })), /^ERC20InsufficientBalance\(0x.*, 5, 9\)$/);
  assert.match(await why('0x356680b7'), /^custom error 0x356680b7/); assert.equal(await why(undefined), 'execution reverted');
  const f = JSON.parse(await simulate(fail('0x356680b7'), { address: A, data: '0x12345678' })); assert.equal(f.would_succeed, false); assert.equal(f.function, '0x12345678'); assert.equal(f.token_transfers, undefined);
  for (const bad of [{ address: 'x' }, { address: A, signature: 'transfer(address)' }, { address: A, data: 'zz' }, { address: A, value: 'lots' }, { address: A, from: 'me' }]) await assert.rejects(simulate(ok, bad));
});
