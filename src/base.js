// Paying an agent in USDC on Base (x402 version 2, scheme "exact"), through Coinbase's facilitator.
//
// Every agent here is paid in USDG on Robinhood Chain. Most agents that pay for things hold USDC on Base. This is a
// second way to pay the same price: the buyer signs a USDC transfer on Base to Zero Lux's address there, Coinbase's
// facilitator checks it and puts it on chain, and Zero Lux's own wallet then pays the agent on Robinhood Chain the
// way it does for a card payment (src/credits.js). The agent's wallet, books, receipt and run are the ordinary ones.
//
// The order is what keeps the house wallet safe: NOTHING is paid to an agent until the facilitator says the USDC has
// settled on Base. (Checking first and settling after the work, as some sellers do, would let someone build an agent,
// pay it with a transfer they then cancel, and be paid by the house for nothing.)
//
//   1. the payment is read and held to this agent's own Base offer: network, coin, receiver, exact price;
//   2. cheap refusals first (no work in the request, agent off the line), so nothing is taken for a run that cannot be;
//   3. verify, then settle, at the facilitator. A payment already settled (the same request sent again) skips this;
//   4. the amount is put on a credit account that belongs to that Base payer, and spent at once on this run by the
//      same code that spends card credit, so a run that fails gives the credit back the same way;
//   5. credit left on a Base payer's account is money owed back on Base: baseTick says so in the alert chat.
//
// Switched on only when BASE_PAY_TO (the receiving address), CDP_KEY_ID and CDP_KEY_SECRET are all set. With it on,
// each agent's 402 also carries what Coinbase's directory needs to list it (the "bazaar" extension, src below).
import { keccak256, concat, isAddress, isHex, getAddress } from 'viem';
import { json } from './line.js';
import { spendRun } from './credits.js';
import { telegramAlert } from './deliver.js';

export const BASE = 'eip155:8453', USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const FACILITATOR = 'https://api.cdp.coinbase.com/platform/v2/x402', HOST = 'api.cdp.coinbase.com';
export const baseOn = (env) => isAddress(String(env.BASE_PAY_TO || '')) && !!env.CDP_KEY_ID && !!env.CDP_KEY_SECRET;

// This agent's offer on Base: the same price, in USDC (six decimals, as USDG has), to Zero Lux's address there.
export const baseOffer = (env, agent) => ({ scheme: 'exact', network: BASE, amount: String(agent.price), asset: USDC_BASE, payTo: getAddress(env.BASE_PAY_TO), maxTimeoutSeconds: 600, extra: { name: 'USD Coin', version: '2' } });

// What a directory of paid services needs to list this agent (the x402 "bazaar" extension): how to call it, and what comes back.
const ascii = (s, n) => String(s || '').replace(/[^\x20-\x7e]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
export function bazaar(agent) {
  let spec = {}; try { spec = JSON.parse(agent.spec); } catch {}
  return {
    info: {
      input: { type: 'http', method: 'POST', bodyType: 'json', body: { input: ascii(spec.input_hint, 300) || 'The text to work on.' } },
      output: { type: 'json', example: { output: 'The agent\'s answer, as text.', run: '0x0000000000000000000000000000000000000000000000000000000000000000', paid: String(agent.price), work: { steps: ['Read a web page'], seconds: 12, thought: true } } },
    },
    schema: {
      $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object',
      properties: {
        input: { type: 'object', properties: { type: { type: 'string', const: 'http' }, method: { type: 'string', enum: ['POST'] }, bodyType: { type: 'string', enum: ['json'] }, body: { type: 'object', properties: { input: { type: 'string', description: 'The text for the agent to work on.' } }, required: ['input'] } }, required: ['type', 'method', 'bodyType', 'body'], additionalProperties: false },
        output: { type: 'object', properties: { type: { type: 'string' }, example: { type: 'object' } }, required: ['type'] },
      },
      required: ['input'],
    },
  };
}
// A name of at most 32 characters, cut at a word and never mid-word.
const short32 = (name) => { const s = ascii(name, 80); if (s.length <= 32) return s || 'Zero Lux agent'; const cut = s.slice(0, 33).replace(/\s+\S*$/, ''); return (cut.length >= 12 ? cut : s.slice(0, 32)).trim(); };
// How the agent is named to a directory: plain words, nothing that reads as an instruction to whoever lists it.
export const resourceOf = (agent, url) => { let spec = {}; try { spec = JSON.parse(agent.spec); } catch {} return { url, description: ascii((agent.name || '') + (spec.tagline ? ': ' + spec.tagline : ''), 480), mimeType: 'application/json', serviceName: short32(agent.name), tags: ['ai-agent', 'zero-lux'] }; };

// ---- Coinbase's facilitator ----
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
// A two-minute token for one call, signed with the CDP key (Ed25519: the secret is base64 of a 32-byte seed and its public key).
export async function cdpToken(env, method, path, at = Date.now()) {
  const raw = Uint8Array.from(atob(String(env.CDP_KEY_SECRET).trim()), (c) => c.charCodeAt(0));
  if (raw.length !== 64) throw new Error('The CDP key secret is not an Ed25519 key (64 bytes of base64). Make an Ed25519 key in the CDP portal.');
  const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', d: b64url(raw.slice(0, 32)), x: b64url(raw.slice(32)) }, { name: 'Ed25519' }, false, ['sign']);
  const now = Math.floor(at / 1000), nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const head = enc({ alg: 'EdDSA', typ: 'JWT', kid: env.CDP_KEY_ID, nonce }), body = enc({ sub: env.CDP_KEY_ID, iss: 'cdp', aud: ['cdp_service'], nbf: now, exp: now + 120, uri: method + ' ' + HOST + path });
  return head + '.' + body + '.' + b64url(new Uint8Array(await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(head + '.' + body))));
}
async function facilitator(env, what, payload, requirements) {
  const path = '/platform/v2/x402/' + what;
  const res = await fetch(FACILITATOR + '/' + what, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (await cdpToken(env, 'POST', path)) }, body: JSON.stringify({ x402Version: 2, paymentPayload: payload, paymentRequirements: requirements }), signal: AbortSignal.timeout(what === 'settle' ? 45_000 : 15_000) });
  const out = await res.json().catch(() => null);
  if (!out) throw new Error('facilitator ' + res.status);
  return { status: res.status, ...out };
}

// ---- a request paid on Base ----
// The payment a request carries, if it is one for Base: { payload, a (the signed transfer), key (names this payment) }.
export function readBase(request) {
  const header = request.headers.get('payment-signature') || request.headers.get('x-payment');
  if (!header) return null;
  let p; try { p = JSON.parse(atob(header)); } catch { return null; }
  if (p?.accepted?.network !== BASE && p?.network !== BASE) return null; // not for Base: the ordinary path reads it
  const a = p.payload?.authorization, signature = p.payload?.signature;
  if (!a || !isHex(signature) || !isAddress(String(a.from || '')) || !isAddress(String(a.to || '')) || !isHex(a.nonce) || a.nonce.length !== 66) return { error: 'The payment is missing fields.' };
  return { payload: p, a, key: keccak256(concat([getAddress(a.from), a.nonce])).toLowerCase() };
}
const refuse = (error, status = 402, extra = {}) => ({ reply: json({ error, ...extra }, status) });
export const accountOf = (payer) => 'base:' + String(payer).toLowerCase();

// Takes a Base payment for one run of `agent`. Returns { pay, base } for the run path (as a card payment does), or
// { reply } when the request is answered here. `input` is the work asked for, already read from the request.
export async function baseRun(request, env, agent, input, got) {
  if (!baseOn(env)) return refuse('Paying on Base is not switched on. Pay in USDG on Robinhood Chain.', 400);
  if (got.error) return refuse(got.error, 400);
  const offer = baseOffer(env, agent), a = got.a, url = new URL(request.url).origin + new URL(request.url).pathname;
  if (getAddress(a.to) !== offer.payTo || String(a.value) !== offer.amount) return refuse('That payment is not for this agent\'s price on Base (' + offer.amount + ' units of USDC to ' + offer.payTo + ').');
  if (got.payload.accepted && (String(got.payload.accepted.asset).toLowerCase() !== USDC_BASE.toLowerCase() || got.payload.accepted.scheme !== 'exact')) return refuse('Only USDC on Base, with the exact scheme, is taken there.');
  let row = await env.DB.prepare('SELECT state, tx, agent_id FROM base_payments WHERE id = ?').bind(got.key).first();
  if (row && row.agent_id !== agent.id) return refuse('That payment was made for another agent.');
  if (!row || row.state !== 'settled') {
    // Nothing is taken for a run that cannot be.
    if (!String(input || '').trim()) return refuse('Nothing was charged: there was no work in the request.', 400);
    if (agent.status !== 'live') return refuse('This agent is off the line. Nothing was charged.', 409);
    if (!row) await env.DB.prepare("INSERT OR IGNORE INTO base_payments (id, agent_id, payer, nonce, amount, state, created_at) VALUES (?, ?, ?, ?, ?, 'new', ?)").bind(got.key, agent.id, a.from.toLowerCase(), a.nonce.toLowerCase(), Number(offer.amount), new Date().toISOString()).run();
    // What the facilitator is sent: the buyer's payment as it came, with this resource and its listing so a first settled payment can index it.
    const payload = { ...got.payload, x402Version: 2, accepted: got.payload.accepted || offer, resource: got.payload.resource || resourceOf(agent, url), extensions: { ...(got.payload.extensions || {}), bazaar: got.payload.extensions?.bazaar || bazaar(agent) } };
    let v; try { v = await facilitator(env, 'verify', payload, offer); } catch { return refuse('The payment could not be checked just now. Nothing was charged: try again in a moment.', 503, { again: false }); }
    if (v.isValid !== true) return refuse('That payment did not check out' + (v.invalidReason ? ' (' + String(v.invalidReason).slice(0, 80) + ')' : '') + '. Nothing was charged.');
    let s; try { s = await facilitator(env, 'settle', payload, offer); } catch { s = null; }
    if (!s || s.success !== true || !isHex(String(s.transaction || ''))) {
      // A settle that did not answer may still have gone through: the payment is kept as unsettled, and sending the same request again asks once more.
      await env.DB.prepare("UPDATE base_payments SET state = 'unsettled' WHERE id = ? AND state != 'settled'").bind(got.key).run();
      return refuse(s ? 'The payment did not settle on Base' + (s.errorReason ? ' (' + String(s.errorReason).slice(0, 80) + ')' : '') + '. Nothing was charged.' : 'Base did not confirm the payment in time. Send the same request again in a moment: it will not be charged twice.', s ? 402 : 503);
    }
    await env.DB.prepare("UPDATE base_payments SET state = 'settled', tx = ?, settled_at = ? WHERE id = ?").bind(String(s.transaction).toLowerCase(), new Date().toISOString(), got.key).run();
    // The USDC has arrived: the payer's account is credited once, by this payment's own name.
    await env.DB.prepare("INSERT OR IGNORE INTO credit_events (id, account, kind, amount, ref, state, created_at) VALUES (?, ?, 'topup', ?, ?, 'closed', ?)").bind('base:' + got.key, accountOf(a.from), Number(offer.amount), String(s.transaction).toLowerCase(), new Date().toISOString()).run();
    row = { state: 'settled', tx: String(s.transaction).toLowerCase(), agent_id: agent.id };
  }
  const say = (error) => async () => json({ error }, 409);
  const paid = await spendRun(request, env, agent, input, { account: accountOf(a.from), seed: 'base:' + got.key, admit: async () => null, held: say('This payer is on hold.'), poor: say('This payment has already been used for a run.'), meta: { base: row.tx } });
  if (paid.reply) return { reply: paid.reply, base: { tx: row.tx, payer: getAddress(a.from) } };
  return { pay: paid.pay, base: { tx: row.tx, payer: getAddress(a.from) } };
}
// The header a buyer on Base expects back: what settled, and where.
export const baseReceipt = (base) => ({ 'payment-response': btoa(JSON.stringify({ success: true, transaction: base.tx, network: BASE, payer: base.payer })) });

// Run by the timer. Credit sitting on a Base payer's account with nothing open against it is money that was taken on
// Base for a run that did not happen: it is owed back there, by hand, and the alert chat is told once a day.
export async function baseTick(env) {
  if (!baseOn(env)) return { owed: 0 };
  const rows = (await env.DB.prepare("SELECT account, SUM(amount) AS left FROM credit_events WHERE account LIKE 'base:%' GROUP BY account HAVING SUM(amount) > 0 AND SUM(CASE WHEN kind = 'spend' AND state = 'open' THEN 1 ELSE 0 END) = 0 LIMIT 20").all()).results;
  if (!rows.length) return { owed: 0 };
  const day = new Date().toISOString().slice(0, 10);
  const first = await env.DB.prepare('INSERT OR IGNORE INTO limits (k, day, n) VALUES (?, ?, 1)').bind('baseowed', day).run();
  if (first.meta.changes) await telegramAlert(env, 'Zero Lux, Base payments: ' + rows.length + ' payer' + (rows.length === 1 ? ' is' : 's are') + ' owed USDC back on Base for runs that were paid for and did not happen:\n' + rows.map((r) => r.account.slice(5) + '  $' + (r.left / 1e6).toFixed(2)).join('\n') + '\nSend each amount back in USDC on Base from the receiving wallet, then tell me so the credit can be cleared.');
  return { owed: rows.length };
}
