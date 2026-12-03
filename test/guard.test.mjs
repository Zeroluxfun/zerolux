// The recovery-key tool (sdk/guard.js). The contract's own checks are in contracts/test/QuantumGuard.t.sol, and the
// two are run against each other on a local chain by art-src/guardlocal.mjs. Nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { keccak256 } from 'viem';
import { newSeed, newSalt, keyHash, digest, sign, verify, recovery, recoveryDigest, KIND } from '../sdk/guard.js';

const seed = '0x' + '07'.repeat(32), salt = '0x' + '5a'.repeat(32), guard = '0x' + '2'.repeat(40), base = { chainId: 4663, guard, salt, keyNumber: 0 };

test('a seed gives the same keys every time, a different key for every number, and nothing for a bad seed', () => {
  assert.equal(keyHash(seed, salt, 0), keyHash(seed, salt, 0)); assert.notEqual(keyHash(seed, salt, 0), keyHash(seed, salt, 1));
  assert.notEqual(keyHash(seed, salt, 0), keyHash('0x' + '08'.repeat(32), salt, 0));
  assert.match(newSeed(), /^0x[0-9a-f]{64}$/); assert.notEqual(newSeed(), newSeed());
  for (const bad of ['0x12', 'hello', '0x' + '00'.repeat(32), null]) assert.throws(() => keyHash(bad, salt, 0));
  for (const bad of ['0x12', undefined, '0x' + '00'.repeat(32)]) assert.throws(() => keyHash(seed, bad, 0));
});

test('a signature opens exactly one secret of each pair, and checks only against its own key and digest', () => {
  const r = recovery(seed, base, 'setController', { controller: '0x' + '3'.repeat(40) });
  assert.equal(r.signature.length, 512); assert.equal(r.nextKey, keyHash(seed, salt, 1));
  assert.equal(verify(keyHash(seed, salt, 0), r.digest, r.signature), true);
  assert.equal(verify(keyHash(seed, salt, 1), r.digest, r.signature), false); // another key
  assert.equal(verify(keyHash(seed, salt, 0), keccak256(r.digest), r.signature), false); // another message
  const bent = [...r.signature]; bent[9] = keccak256(bent[9]);
  assert.equal(verify(keyHash(seed, salt, 0), r.digest, bent), false); assert.equal(verify(keyHash(seed, salt, 0), r.digest, bent.slice(1)), false);
  // The other secret of a pair is never in the signature: only its hash is.
  const other = sign(seed, salt, 0, '0x' + 'ff'.repeat(32)), mine = sign(seed, salt, 0, '0x' + '00'.repeat(32));
  for (let i = 0; i < 256; i++) { assert.notEqual(mine[2 * i], other[2 * i]); assert.equal(keccak256(other[2 * i]), mine[2 * i + 1]); }
});

test('the digest changes with the chain, the guard, the key number, the action and the next key', () => {
  const d = (over = {}) => digest({ ...base, kind: KIND.cancelAll, nextKey: keyHash(seed, salt, 1), ...over });
  const all = [d(), d({ chainId: 1 }), d({ guard: '0x' + '4'.repeat(40) }), d({ keyNumber: 1 }), d({ kind: KIND.roll }), d({ nextKey: keyHash(seed, salt, 2) }), d({ payload: '0x' + '01'.repeat(32) })];
  assert.equal(new Set(all).size, all.length);
});

test('each action signs its own arguments', () => {
  const a = recovery(seed, base, 'execute', { target: guard, value: 1n, data: '0x1234', minGas: 9n });
  assert.notEqual(a.digest, recovery(seed, base, 'execute', { target: guard, value: 2n, data: '0x1234', minGas: 9n }).digest);
  assert.notEqual(a.digest, recovery(seed, base, 'execute', { target: guard, value: 1n, data: '0x1235', minGas: 9n }).digest);
  assert.notEqual(recovery(seed, base, 'setDelay', { delay: 21600 }).digest, recovery(seed, base, 'setDelay', { delay: 43200 }).digest);
  assert.notEqual(recovery(seed, base, 'cancelAll').digest, recovery(seed, base, 'roll').digest);
  assert.throws(() => recovery(seed, base, 'drain'));
});

test('two guards from one seed share no secrets, so signing on one says nothing about the other', () => {
  const a = sign(seed, salt, 0, '0x' + '00'.repeat(32)), b = sign(seed, newSalt(), 0, '0x' + '00'.repeat(32));
  const seen = new Set(a); assert.equal(b.some((x) => seen.has(x)), false);
  assert.notEqual(keyHash(seed, salt, 0), keyHash(seed, newSalt(), 0));
});

test('a message the guard would refuse is never signed, so it cannot waste a key', () => {
  assert.throws(() => recovery(seed, base, 'setDelay', { delay: 60 }), /between/);
  assert.throws(() => recovery(seed, base, 'setDelay', { delay: 31 * 86400 }), /between/);
  assert.throws(() => recovery(seed, base, 'setController', { controller: '0x' + '0'.repeat(40) }), /zero/);
  assert.throws(() => recovery(seed, base, 'execute', { target: guard, data: '0x' }), /minGas/);
  assert.notEqual(recovery(seed, base, 'execute', { target: guard, data: '0x', minGas: 1n }).digest, recovery(seed, base, 'execute', { target: guard, data: '0x', minGas: 2n }).digest);
  // The digest alone can be had without a signature, for a journal check first.
  const d = recoveryDigest(seed, base, 'cancelAll'); assert.equal(d.digest, recovery(seed, base, 'cancelAll').digest); assert.equal(d.signature, undefined);
});

test('the site takes a guarded wallet\'s signed message from the guard\'s controller, and from nobody else', async () => {
  const { registerHooks } = await import('node:module');
  registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
  const { guardSigned } = await import('../src/chain.js');
  const { generatePrivateKey, privateKeyToAccount } = await import('viem/accounts');
  const ctrl = privateKeyToAccount(generatePrivateKey()), other = privateKeyToAccount(generatePrivateKey()), message = 'Zero Lux: change agent 7';
  const guarded = { readContract: async ({ functionName }) => { assert.equal(functionName, 'controller'); return ctrl.address; } };
  const plain = { readContract: async () => { throw new Error('execution reverted'); } }; // an ordinary wallet, or a contract with no controller
  assert.equal(await guardSigned(guarded, guard, message, await ctrl.signMessage({ message })), true);
  assert.equal(await guardSigned(guarded, guard, message, await other.signMessage({ message })), false);
  assert.equal(await guardSigned(guarded, guard, message + '!', await ctrl.signMessage({ message })), false);
  assert.equal(await guardSigned(plain, guard, message, await ctrl.signMessage({ message })), false);
  assert.equal(await guardSigned({ readContract: async () => '0x' + '0'.repeat(40) }, guard, message, await ctrl.signMessage({ message })), false);
  assert.equal(await guardSigned(guarded, guard, message, '0x1234'), false);
});

test('the browser bundle derives the same keys, digests and signatures as the tool it was built from', async () => {
  const web = await import('../public/guardlib.js');
  assert.equal(web.keyHash(seed, salt, 0), keyHash(seed, salt, 0)); assert.equal(web.keyHash(seed, salt, 3), keyHash(seed, salt, 3));
  const args = { target: guard, value: 5n, data: '0x1234', minGas: 400000n };
  const a = web.recovery(seed, base, 'execute', args), b = recovery(seed, base, 'execute', args);
  assert.equal(a.digest, b.digest); assert.equal(a.nextKey, b.nextKey); assert.deepEqual(a.signature, b.signature);
  assert.equal(web.verify(keyHash(seed, salt, 0), b.digest, b.signature), true);
  const { GUARD_BYTECODE } = await import('../sdk/guard-bytecode.js'); assert.equal(web.GUARD_BYTECODE, GUARD_BYTECODE);
});
