// Signing in with a wallet, so credit, standing orders, watches and the inbox follow the wallet and not one browser.
//
// Credit belongs to a credit code (64 hex characters) whose SHA-256 is the account (src/credits.js). A code made at
// random lives in one browser and is lost with it. Signing in gives a wallet ITS code, the same on every device:
// the code is an HMAC of the wallet's address under WALLET_CREDIT_SECRET, a secret only this Worker holds. The rest
// of the site does not change: it is handed a code, as before.
//
//   POST /api/credits/signin  {"prepare": true, "address"}            -> {message, time}
//   POST /api/credits/signin  {"address", "time", "signature"}        -> {code, account}
//   POST /api/credits/move    x-credits: <old code>, {"to": <code>}   -> {moved, orders}
//
//  - The message names this site and the moment it was made. A signature is good for a few minutes and only once.
//  - A wallet that is a contract (a multisig, a QuantumGuard) signs the contract way; the chain is asked (src/shelf.js).
//  - Whoever holds WALLET_CREDIT_SECRET could make any wallet's code. It is its own secret, used for nothing else.
//  - Moving: everything a browser's code holds (credit, standing orders, their results, long jobs) goes to another
//    code the same browser holds, once. Credit bought by card stays with its code, since card credit carries the
//    limits that keep stolen cards out (src/credits.js); credit on hold, or with a run still working, waits.
import { keccak256, isAddress, getAddress, toHex } from 'viem';
import { json, allow, clientKey, readJson } from './line.js';
import { isAccount, sha, balanceOf } from './credits.js';
import { timeOk } from './profile.js';
import { signedBy } from './shelf.js';

export const signinMessage = ({ address, time }) => ['Zero Lux (zerolux.fun): sign in to your credit', 'Wallet: ' + address, 'Time: ' + time, 'Signing this costs nothing and moves no money.'].join('\n');
export const signinOn = (env) => typeof env.WALLET_CREDIT_SECRET === 'string' && env.WALLET_CREDIT_SECRET.length >= 32;

// The credit code that belongs to a wallet.
export async function walletCode(env, address) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.WALLET_CREDIT_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('zerolux wallet credit v1|' + getAddress(address).toLowerCase()));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function signin(request, env) {
  if (!signinOn(env)) return json({ error: 'Signing in with a wallet is not switched on.' }, 503);
  const body = await readJson(request);
  if (!body || !isAddress(String(body.address || ''))) return json({ error: 'Send {"address"}: the wallet signing in.' }, 400);
  const address = getAddress(body.address);
  if (body.prepare === true) { const time = new Date().toISOString(); return json({ time, message: signinMessage({ address, time }) }); }
  if (!(await allow(env, 'signin:' + clientKey(request), 200))) return json({ error: 'Too many sign-ins from this network today.' }, 429);
  if (!timeOk(body.time)) return json({ error: 'That signature is too old. Sign in again.' }, 400);
  const signature = String(body.signature || '');
  if (!/^0x[0-9a-fA-F]{130,4000}$/.test(signature)) return json({ error: 'The signature is missing.' }, 400);
  if (!(await signedBy(env, address, signinMessage({ address, time: body.time }), signature))) return json({ error: 'That was not signed by ' + address + '.' }, 403);
  // Once only: a signature that has been used to sign in cannot be used again.
  const used = await env.DB.prepare("INSERT OR IGNORE INTO limits (k, day, n) VALUES (?, 'signin', 1)").bind('signin:' + keccak256(toHex(signature.toLowerCase())).slice(2, 42)).run();
  if (!used.meta.changes) return json({ error: 'That signature has already been used. Sign in again.' }, 409);
  const code = await walletCode(env, address);
  return json({ ok: true, address, code, account: await sha(code), balance: String(await balanceOf(env, await sha(code))) });
}

// Everything one code holds, moved to another the same browser holds.
export async function moveCredit(request, env) {
  const from = request.headers.get('x-credits') || '', body = await readJson(request), to = String(body?.to || '');
  if (!isAccount(from) || !isAccount(to)) return json({ error: 'Send the code to move from in x-credits and the code to move to as "to".' }, 400);
  if (from === to) return json({ ok: true, moved: '0', orders: 0 });
  if (!(await allow(env, 'move:' + clientKey(request), 40))) return json({ error: 'Too many moves from this network today.' }, 429);
  const a = await sha(from), b = await sha(to);
  if (await env.DB.prepare("SELECT 1 FROM credit_events WHERE account = ? AND kind = 'freeze' LIMIT 1").bind(a).first()) return json({ error: 'This credit is on hold, so it stays where it is.' }, 403);
  if (await env.DB.prepare("SELECT 1 FROM credit_events WHERE account = ? AND kind = 'topup' AND id LIKE 'top:cs_%' LIMIT 1").bind(a).first()) return json({ error: 'Credit bought by card stays with its code. Keep using that code for it.', card: true }, 409);
  if (await env.DB.prepare("SELECT 1 FROM credit_events WHERE account = ? AND kind = 'spend' AND state = 'open' LIMIT 1").bind(a).first()) return json({ error: 'A run paid from this credit is still working. Try again in a minute.', again: true }, 409);
  const left = await balanceOf(env, a), id = 'move:' + a.slice(0, 16) + ':' + Date.now(), at = new Date().toISOString();
  // One transaction: the credit leaves only if it is still there, and arrives only if it left.
  const out = await env.DB.batch([
    ...(left > 0 ? [
      env.DB.prepare("INSERT INTO credit_events (id, account, kind, amount, ref, state, created_at) SELECT ?1, ?2, 'move', -?3, ?4, 'closed', ?5 WHERE (SELECT COALESCE(SUM(amount), 0) FROM credit_events WHERE account = ?2) >= ?3").bind(id + ':out', a, left, b.slice(0, 16), at),
      env.DB.prepare("INSERT INTO credit_events (id, account, kind, amount, ref, state, created_at) SELECT ?1, ?2, 'move', ?3, ?4, 'closed', ?5 WHERE EXISTS (SELECT 1 FROM credit_events WHERE id = ?6)").bind(id + ':in', b, left, a.slice(0, 16), at, id + ':out'),
    ] : []),
    env.DB.prepare('UPDATE subs SET account = ? WHERE account = ?').bind(b, a),
    env.DB.prepare('UPDATE deliveries SET account = ? WHERE account = ?').bind(b, a),
    env.DB.prepare('UPDATE jobs SET account = ? WHERE account = ?').bind(b, a),
  ]);
  const moved = left > 0 && out[1]?.meta?.changes ? left : 0, orders = out[left > 0 ? 2 : 0]?.meta?.changes || 0;
  return json({ ok: true, moved: String(moved), orders, balance: String(await balanceOf(env, b)) });
}
