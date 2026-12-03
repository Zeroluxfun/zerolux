// The guard watch (src/guardwatch.js): it finds guards, reads their events, and tells the alert chat. The chain is a
// stand-in that answers from a script and the chat is a stand-in that keeps what it was sent. Nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { encodeEventTopics, encodeAbiParameters, encodeFunctionData, parseAbi } from 'viem';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { guardTick, findGuards, describeCall, pending, guardsView } = await import('../src/guardwatch.js');

function database() {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').replace(/--[^\n]*/g, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), first: async () => db.prepare(sql).get(...args) ?? null, all: async () => ({ results: db.prepare(sql).all(...args) }), run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; } });
  return { prepare: (sql) => stmt(sql), raw: db };
}
const A = (n) => '0x' + String(n).repeat(40), GUARD = A('a'), TREASURY = A('1'), WALLET = A('2'), PLAIN = A('3'), THIEF = A('b');
const ev = parseAbi(['event Queued(bytes32 indexed id, address indexed target, uint256 value, bytes data, uint256 readyAt, uint64 epoch, uint64 n)', 'event Ran(bytes32 indexed id, address indexed target, uint256 value, bytes data)', 'event AllCancelled(uint64 newEpoch)', 'event ControllerSet(address indexed controller)', 'event RecoveryKeySet(uint64 indexed keyNumber, bytes32 key)']);
const wallet = parseAbi(['function withdraw(address token, address to, uint256 amount)']);
const steal = encodeFunctionData({ abi: wallet, functionName: 'withdraw', args: [A('c'), THIEF, 100000000n] });
let logN = 0;
const log = (name, args, data, block) => ({ address: GUARD, blockNumber: BigInt(block), logIndex: logN++, transactionHash: '0x' + String(logN).padStart(64, '0'), topics: encodeEventTopics({ abi: ev, eventName: name, args }), data });
const queued = (id, readyAt, epoch, block) => log('Queued', { id, target: WALLET }, encodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }, { type: 'uint256' }, { type: 'uint64' }, { type: 'uint64' }], [0n, steal, BigInt(readyAt), BigInt(epoch), 1n]), block);
const ID1 = '0x' + '11'.repeat(32), ID2 = '0x' + '22'.repeat(32);

function setup() {
  const env = { DB: database(), TREASURY, TELEGRAM_BOT_TOKEN: '1:' + 'x'.repeat(24), ALERT_TELEGRAM_CHAT: '12345' }, said = [], calls = { multicall: 0, getLogs: 0 };
  env.DB.raw.exec(`INSERT INTO agents (id, wallet, owner, name, spec, spec_hash, price, status, created_at) VALUES (7, '${WALLET}', '${PLAIN}', 'Holder Counter', '{}', 'h', 50000, 'live', 'now')`);
  const chain = { head: 1000n, logs: [], owners: { [TREASURY]: PLAIN, [WALLET]: GUARD }, controllers: { [GUARD]: A('d') } };
  const c = {
    multicall: async ({ contracts }) => { calls.multicall++; return contracts.map((k) => { const v = (k.functionName === 'owner' ? chain.owners : chain.controllers)[k.address.toLowerCase()]; return v ? { status: 'success', result: v } : { status: 'failure' }; }); },
    getBlockNumber: async () => chain.head,
    getLogs: async ({ address, fromBlock, toBlock }) => { calls.getLogs++; assert.deepEqual(address.map((x) => x.toLowerCase()), [GUARD]); return chain.logs.filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock); },
  };
  const real = globalThis.fetch; let up = true;
  globalThis.fetch = async (url, init) => { if (!String(url).includes('api.telegram.org')) throw new Error('no network here'); if (!up) return Response.json({ ok: false }, { status: 500 }); said.push(JSON.parse(init.body).text); return Response.json({ ok: true, result: {} }); };
  return { env, c, chain, said, calls, down: (v) => { up = !v; }, done: () => { globalThis.fetch = real; } };
}

test('a queued call is put in words', () => {
  assert.equal(describeCall(steal).toLowerCase(), `withdraw(token ${A('c')}, to ${THIEF}, amount 100000000)`);
  assert.equal(describeCall('0x'), 'a plain transfer (no call)'); assert.match(describeCall('0xdeadbeef00'), /does not know \(0xdeadbeef\)/);
});

test('with no guard there is nothing to read; an owner that names a controller is found and watched', async () => {
  const t = setup();
  try {
    t.chain.owners[WALLET] = PLAIN; // everything owned by an ordinary key
    assert.deepEqual(await guardTick(t.env, t.c), { guards: 0 }); assert.equal(t.calls.getLogs, 0); assert.equal(t.said.length, 0);
    t.chain.owners[WALLET] = GUARD; // the agent's wallet is handed to a guard
    assert.deepEqual(await findGuards(t.env, t.c), [{ address: GUARD, label: 'Agent 7 (Holder Counter)' }]);
    assert.deepEqual(await findGuards(t.env, t.c), []); // once
    assert.equal(t.env.DB.raw.prepare('SELECT COUNT(*) AS n FROM guards').get().n, 1); // the ordinary owner is not one
  } finally { t.done(); }
});

test('a thief\'s queued call is told at once, with what it would do and how to stop it; then the recovery is told', async () => {
  const t = setup();
  try {
    const soon = Math.floor(Date.now() / 1000) + 24 * 3600;
    await guardTick(t.env, t.c); // finds the guard, reads from a little way back
    assert.match(t.said[0], /now watching Agent 7 \(Holder Counter\)/); assert.equal(t.said.length, 1);
    t.chain.head = 1010n; t.chain.logs.push(queued(ID1, soon, 0, 1005));
    assert.deepEqual(await guardTick(t.env, t.c), { guards: 1, seen: 1, told: 1 });
    assert.match(t.said[1], /QUEUED on Agent 7 \(Holder Counter\)/); assert.match(t.said[1], new RegExp('withdraw\\(token ' + A('c') + ', to ' + THIEF + ', amount 100000000\\)', 'i'));
    assert.match(t.said[1], /It can run after 20\d\d-\d\d-\d\d \d\d:\d\d UTC/); assert.match(t.said[1], new RegExp('guard-cli.js recover ' + GUARD + ' controller', 'i'));
    assert.equal((await pending(t.env)).length, 1); assert.equal((await guardsView(t.env)).guards[0].queued[0].call.startsWith('withdraw('), true);
    // The same blocks are never told twice.
    assert.deepEqual(await guardTick(t.env, t.c), { guards: 1, seen: 0, told: 0 }); assert.equal(t.said.length, 2);
    // The owner answers with the recovery key: a new ordinary key, and the queue voided.
    t.chain.head = 1020n;
    t.chain.logs.push(log('RecoveryKeySet', { keyNumber: 1n }, encodeAbiParameters([{ type: 'bytes32' }], [ID2]), 1015), log('ControllerSet', { controller: A('e') }, '0x', 1015), log('AllCancelled', {}, encodeAbiParameters([{ type: 'uint64' }], [1n]), 1015));
    assert.equal((await guardTick(t.env, t.c)).told, 3);
    assert.match(t.said.slice(2).join('\n'), /NEW ORDINARY KEY[\s\S]*Queue voided/);
    assert.equal((await pending(t.env)).length, 0); assert.deepEqual((await guardsView(t.env)).guards[0].queued, []);
  } finally { t.done(); }
});

test('an alert that did not go out is sent on the next tick, and a call still standing is said again before it can run', async () => {
  const t = setup();
  try {
    await guardTick(t.env, t.c);
    t.chain.head = 1010n; t.chain.logs.push(queued(ID1, Math.floor(Date.now() / 1000) + 3600, 0, 1005)); // an hour from running
    t.down(true);
    assert.equal((await guardTick(t.env, t.c)).told, 0); assert.equal(t.said.length, 1);
    t.down(false);
    assert.equal((await guardTick(t.env, t.c)).told, 2); // the alert, and the reminder since it is under two hours away
    assert.match(t.said[1], /QUEUED/); assert.match(t.said[2], /STILL QUEUED/);
    assert.equal((await guardTick(t.env, t.c)).told, 0); // the reminder is said once
    // Once it has run, it is told and no longer pending.
    t.chain.head = 1030n; t.chain.logs.push(log('Ran', { id: ID1, target: WALLET }, encodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], [0n, steal]), 1025));
    await guardTick(t.env, t.c); assert.match(t.said.at(-1), /RAN on Agent 7/); assert.equal((await pending(t.env)).length, 0);
  } finally { t.done(); }
});

test('a long gap is caught up a span at a time, and the first key of a new guard is not news', async () => {
  const t = setup();
  try {
    await guardTick(t.env, t.c);
    t.chain.head = 1_000_000n; t.chain.logs.push(log('RecoveryKeySet', { keyNumber: 0n }, encodeAbiParameters([{ type: 'bytes32' }], [ID2]), 1500));
    const before = t.said.length; await guardTick(t.env, t.c);
    assert.equal(t.env.DB.raw.prepare("SELECT n FROM limits WHERE k = 'block' AND day = 'guardwatch'").get().n, 1000 + 1 + 20000);
    assert.equal(t.said.length, before); assert.equal(t.env.DB.raw.prepare('SELECT told FROM guard_events').get().told, 1);
  } finally { t.done(); }
});
