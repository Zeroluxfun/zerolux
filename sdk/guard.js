// Recovery keys for a QuantumGuard (contracts/src/QuantumGuard.sol): the one-time, hash-based keys that can take an
// agent wallet back when its ordinary key is lost, stolen or broken.
//
// One 32-byte SEED gives every key a guard will ever need: key number n is 512 secrets derived from the seed, the
// guard's own public SALT and n, and its public form is the hash of their 512 hashes. Each key signs exactly one
// message; the message names the next key, and the guard moves to it. Keep the seed offline and apart from the
// ordinary key: it is the whole point.
//
// Two rules keep a one-time key one-time:
//  - ONE GUARD, ONE SALT. Every guard is deployed with a fresh random salt (newSalt), which it keeps in public. Two
//    guards from one seed then share no secrets. Never deploy two guards with the same seed and salt.
//  - NEVER sign two different messages with the same key number. A signature that was made must be the one that is
//    sent, even if the first try failed. guard-cli.js keeps a journal and refuses; do the same if you build your own.
import { keccak256, encodeAbiParameters, concatHex, toHex, isHex, getAddress } from 'viem';

const DOMAIN = keccak256(toHex('ZeroLux.QuantumGuard.v1'));
export const KIND = Object.fromEntries(['setController', 'cancelAll', 'execute', 'setDelay', 'roll'].map((k) => [k, keccak256(toHex(k))]));
const ZERO = '0x' + '00'.repeat(32);
export const MIN_DELAY = 6 * 3600, MAX_DELAY = 30 * 86400;
const seedOk = (seed) => { if (!isHex(seed) || seed.length !== 66 || /^0x0+$/.test(seed)) throw new Error('The seed must be 32 bytes of hex.'); return seed; };

// A fresh seed, from the system's random source.
export const newSeed = () => toHex(crypto.getRandomValues(new Uint8Array(32)));
export const newSalt = newSeed; // public, but must be fresh for every guard

// Secret i of key n. (The words in front keep these apart from anything else ever derived from the seed.)
const secret = (seed, salt, n, i) => keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint64' }, { type: 'uint16' }], [DOMAIN, seed, salt, BigInt(n), i]));
const saltOk = (salt) => { if (!isHex(salt) || salt.length !== 66 || /^0x0+$/.test(salt)) throw new Error('The salt must be 32 bytes of hex: read it from the guard, or make one with newSalt() for a new guard.'); return salt; };
const secrets = (seed, salt, n) => { seedOk(seed); saltOk(salt); return Array.from({ length: 512 }, (_, i) => secret(seed, salt, n, i)); };

// The public form of key n: what the guard stores.
export function keyHash(seed, salt, n) { return keccak256(concatHex(secrets(seed, salt, n).map((s) => keccak256(s)))); }

// The digest key number n signs for an action on one guard on one chain.
export function digest({ chainId, guard, keyNumber, kind, payload = ZERO, nextKey }) {
  return keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }, { type: 'address' }, { type: 'uint64' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes32' }],
    [DOMAIN, BigInt(chainId), getAddress(guard), BigInt(keyNumber), kind, payload, nextKey]));
}

// The signature: for each bit of the digest, most significant first, the secret that bit picks and the other hash of the pair.
export function sign(seed, salt, n, dig) {
  const sec = secrets(seed, salt, n), bits = BigInt(dig), out = [];
  for (let i = 0; i < 256; i++) {
    const bit = Number((bits >> BigInt(255 - i)) & 1n);
    out.push(sec[2 * i + bit], keccak256(sec[2 * i + (1 - bit)]));
  }
  return out;
}

// The same check the contract makes, for trying a signature before it is sent.
export function verify(hash, dig, sig) {
  if (!Array.isArray(sig) || sig.length !== 512) return false;
  const bits = BigInt(dig), pub = [];
  for (let i = 0; i < 256; i++) {
    const bit = Number((bits >> BigInt(255 - i)) & 1n), opened = keccak256(sig[2 * i]);
    pub.push(bit ? sig[2 * i + 1] : opened, bit ? opened : sig[2 * i + 1]);
  }
  return keccak256(concatHex(pub)) === hash;
}

const payloads = {
  setController: (a) => { if (/^0x0+$/.test(String(a.controller))) throw new Error('The new controller cannot be the zero address.'); return keccak256(encodeAbiParameters([{ type: 'address' }], [getAddress(a.controller)])); },
  cancelAll: () => ZERO,
  roll: () => ZERO,
  // (the guard refuses a wait outside these bounds, so it is never signed: a refused message would waste the key's one use)
  setDelay: (a) => { const d = Number(a.delay); if (!Number.isInteger(d) || d < MIN_DELAY || d > MAX_DELAY) throw new Error('The wait must be between ' + MIN_DELAY / 3600 + ' hours and ' + MAX_DELAY / 86400 + ' days.'); return keccak256(encodeAbiParameters([{ type: 'uint32' }], [d])); },
  execute: (a) => { if (!(BigInt(a.minGas || 0) > 0n)) throw new Error('Give minGas: the gas the call needs. The guard will not attempt it with less.'); return keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'bytes32' }, { type: 'uint256' }], [getAddress(a.target), BigInt(a.value || 0), keccak256(a.data || '0x'), BigInt(a.minGas)])); },
};

// Everything a recovery call needs: the next key and the signature, made with key `keyNumber` (read it from the guard).
// kind is one of setController {controller}, cancelAll, execute {target, value, data, minGas}, setDelay {delay}, roll.
// `salt` is the guard's own (read it from the guard). recoveryDigest gives the digest alone, so a caller can check
// its journal BEFORE any secret is derived into a signature.
export function recoveryDigest(seed, { chainId, guard, salt, keyNumber }, kind, args = {}) {
  if (!payloads[kind]) throw new Error('No recovery action called ' + kind + '.');
  const nextKey = keyHash(seed, salt, Number(keyNumber) + 1);
  return { nextKey, digest: digest({ chainId, guard, keyNumber, kind: KIND[kind], payload: payloads[kind](args), nextKey }) };
}
export function recovery(seed, at, kind, args = {}) {
  const { nextKey, digest: dig } = recoveryDigest(seed, at, kind, args);
  return { nextKey, signature: sign(seed, at.salt, Number(at.keyNumber), dig), digest: dig };
}

export const guardAbi = [
  { type: 'constructor', inputs: [{ name: 'controller_', type: 'address' }, { name: 'recoveryKey_', type: 'bytes32' }, { name: 'delay_', type: 'uint32' }, { name: 'salt_', type: 'bytes32' }] },
  ...['salt:bytes32', 'controller:address', 'recoveryKey:bytes32', 'keyNumber:uint64', 'delay:uint32', 'epoch:uint64', 'queued:uint64'].map((f) => ({ type: 'function', name: f.split(':')[0], stateMutability: 'view', inputs: [], outputs: [{ type: f.split(':')[1] }] })),
  { type: 'function', name: 'readyAt', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'queue', stateMutability: 'nonpayable', inputs: [{ name: 'target', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' }], outputs: [{ name: 'id', type: 'bytes32' }, { name: 'n', type: 'uint64' }] },
  { type: 'function', name: 'run', stateMutability: 'nonpayable', inputs: [{ name: 'target', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' }, { name: 'n', type: 'uint64' }], outputs: [{ type: 'bytes' }] },
  { type: 'function', name: 'cancel', stateMutability: 'nonpayable', inputs: [{ name: 'target', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' }, { name: 'n', type: 'uint64' }], outputs: [] },
  { type: 'function', name: 'recoverController', stateMutability: 'nonpayable', inputs: [{ name: 'newController', type: 'address' }, { name: 'nextKey', type: 'bytes32' }, { name: 'sig', type: 'bytes32[512]' }], outputs: [] },
  { type: 'function', name: 'recoverCancelAll', stateMutability: 'nonpayable', inputs: [{ name: 'nextKey', type: 'bytes32' }, { name: 'sig', type: 'bytes32[512]' }], outputs: [] },
  { type: 'function', name: 'recoverExecute', stateMutability: 'nonpayable', inputs: [{ name: 'target', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' }, { name: 'minGas', type: 'uint256' }, { name: 'nextKey', type: 'bytes32' }, { name: 'sig', type: 'bytes32[512]' }], outputs: [{ name: 'ok', type: 'bool' }, { name: 'out', type: 'bytes' }] },
  { type: 'function', name: 'recoverSetDelay', stateMutability: 'nonpayable', inputs: [{ name: 'delay_', type: 'uint32' }, { name: 'nextKey', type: 'bytes32' }, { name: 'sig', type: 'bytes32[512]' }], outputs: [] },
  { type: 'function', name: 'recoverRoll', stateMutability: 'nonpayable', inputs: [{ name: 'nextKey', type: 'bytes32' }, { name: 'sig', type: 'bytes32[512]' }], outputs: [] },
  { type: 'event', name: 'RecoveryRan', inputs: [{ name: 'target', type: 'address', indexed: true }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' }, { name: 'ok', type: 'bool' }] },
  { type: 'event', name: 'Queued', inputs: [{ name: 'id', type: 'bytes32', indexed: true }, { name: 'target', type: 'address', indexed: true }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' }, { name: 'readyAt', type: 'uint256' }, { name: 'epoch', type: 'uint64' }, { name: 'n', type: 'uint64' }] },
];
