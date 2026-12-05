// Buying credit with USDG from a wallet on Robinhood Chain. Credit pays for the things nobody is present to sign for:
// standing orders and watches (src/subs.js), long jobs (src/jobs.js). Until now it could only be bought by card
// (src/credits.js) or on Tempo (src/tempo.js), which left the people who hold USDG unable to switch those on.
//
//   POST /api/credits/usdg  {"account", "usd"}                                -> what to sign: {pay_to, value, sign}
//   POST /api/credits/usdg  {"account", "usd", "authorization", "signature"}  -> {credit, balance, transaction}
//
//  - `account` is the SHA-256 of a secret the buyer keeps, exactly as for a card. `usd` is 1, 5, 10 or 25, and one
//    dollar of USDG is one dollar of credit.
//  - The buyer signs a USDG transfer (EIP-3009 TransferWithAuthorization) of exactly that amount to the wallet Zero
//    Lux pays agents from. It can go nowhere else and be for no other amount, whoever sends it.
//  - Zero Lux sends it to the chain and gives the credit only when the transfer is mined. The first account to present
//    a signed transfer owns it, and it becomes credit exactly once.
//  - If the chain does not answer, nothing is credited and the same request can be sent again: a transfer that did
//    land is found by its own record on the chain (the coin's AuthorizationUsed log and the Transfer beside it).
//  - Credit is not exchanged back into USDG.
import { keccak256, concat, isAddress, isHex, getAddress, verifyTypedData, parseSignature, parseAbiItem, decodeEventLog } from 'viem';
import { json, allow, clientKey } from './line.js';
import { cardPayer, isAccount, balanceOf, reserveCovers } from './credits.js';
import { reader, signer, USDG, USDG_DOMAIN, usdgAbi } from './chain.js';

export const USDG_USD = [1, 5, 10, 25];
const MAX_BALANCE = 100_000_000; // an account may hold at most $100 of credit, as with a card
const FIELDS = [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }];
const now = () => new Date().toISOString();
const USED = parseAbiItem('event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)');

// Did this exact transfer land? The coin logs AuthorizationUsed for the nonce; the same transaction must carry the Transfer.
async function landed(env, from, nonce, to, value) {
  const c = reader(env), latest = await c.getBlockNumber();
  const logs = await c.getLogs({ address: USDG, event: USED, args: { authorizer: from, nonce }, fromBlock: latest > 40_000n ? latest - 40_000n : 0n, toBlock: 'latest' });
  if (!logs.length) return null;
  const r = await c.getTransactionReceipt({ hash: logs[0].transactionHash });
  const moved = r.logs.some((l) => { try { const e = decodeEventLog({ abi: usdgAbi, data: l.data, topics: l.topics }); return l.address.toLowerCase() === USDG.toLowerCase() && e.eventName === 'Transfer' && getAddress(e.args.from) === from && getAddress(e.args.to) === to && e.args.value === value; } catch { return false; } });
  return moved ? logs[0].transactionHash : null;
}

export async function usdgTopup(request, env) {
  if (!env.CARD_PAYER_KEY) return json({ error: 'Buying credit with USDG is not switched on.' }, 503);
  const body = await request.json().catch(() => null), usd = Number(body?.usd), account = body?.account;
  if (!body || !isAccount(account) || !USDG_USD.includes(usd)) return json({ error: 'Send {"account", "usd"}: "account" is the SHA-256 (64 hex characters) of a 64-hex secret you make and keep, and "usd" is 1, 5, 10 or 25. Nothing was charged.' }, 400);
  const to = getAddress(cardPayer(env).address), value = BigInt(usd) * 1_000_000n;
  // The first step: what to sign.
  if (!body.authorization) return json({ pay_to: to, value: value.toString(), sign: { domain: USDG_DOMAIN, types: { TransferWithAuthorization: FIELDS }, primaryType: 'TransferWithAuthorization', message: { to, value: value.toString(), validAfter: '0' } }, note: 'Add "from", "validBefore" (at most 15 minutes ahead) and a random 32-byte "nonce", sign it, and send it back as "authorization" with "signature".' });
  if (!(await allow(env, 'usdgbuy:' + clientKey(request), 60))) return json({ error: 'Too many requests from this network today. Nothing was charged.' }, 429);
  const a = body.authorization, signature = String(body.signature || ''), t = Math.floor(Date.now() / 1000);
  if (!a || !isHex(signature) || !isAddress(String(a.from || '')) || !isHex(a.nonce) || a.nonce.length !== 66) return json({ error: 'The payment is missing fields. Nothing was charged.' }, 400);
  let from, before, after;
  try { from = getAddress(a.from); before = BigInt(a.validBefore); after = BigInt(a.validAfter ?? 0); } catch { return json({ error: 'The payment is not in the right form. Nothing was charged.' }, 400); }
  if (getAddress(String(a.to || to)) !== to || BigInt(a.value ?? 0) !== value) return json({ error: `That payment is not ${usd} dollars of USDG to ${to}. Nothing was charged.` }, 400);
  const message = { from, to, value, validAfter: after, validBefore: before, nonce: a.nonce };
  let good = false; try { good = await verifyTypedData({ address: from, domain: USDG_DOMAIN, types: { TransferWithAuthorization: FIELDS }, primaryType: 'TransferWithAuthorization', message, signature }); } catch {}
  if (!good) return json({ error: 'That signature is not from the paying wallet. Nothing was charged.' }, 400);
  const key = keccak256(concat([from, a.nonce])).toLowerCase(), id = 'top:usdg:' + key;
  const done = async (tx) => {
    await env.DB.prepare("INSERT OR IGNORE INTO credit_events (id, account, kind, amount, ref, meta, state, created_at) VALUES (?, ?, 'topup', ?, ?, ?, 'closed', ?)").bind(id, account, Number(value), tx, JSON.stringify({ via: 'usdg', payer: from }), now()).run();
    await env.DB.prepare("UPDATE usdg_topups SET state = 'done', tx = ? WHERE id = ?").bind(tx, key).run();
    return json({ ok: true, credit: value.toString(), balance: String(await balanceOf(env, account)), transaction: tx });
  };
  // The first account to present this signed transfer owns it.
  await env.DB.prepare("INSERT OR IGNORE INTO usdg_topups (id, account, payer, amount, state, created_at) VALUES (?, ?, ?, ?, 'new', ?)").bind(key, account, from.toLowerCase(), Number(value), now()).run();
  const row = await env.DB.prepare('SELECT account, state, tx FROM usdg_topups WHERE id = ?').bind(key).first();
  if (!row || row.account !== account) return json({ error: 'That payment was presented for another account. Nothing was charged to you.' }, 409);
  if (row.state === 'done') return json({ ok: true, credit: value.toString(), balance: String(await balanceOf(env, account)), transaction: row.tx });
  if (await env.DB.prepare("SELECT 1 FROM credit_events WHERE account = ? AND kind = 'freeze' LIMIT 1").bind(account).first()) return json({ error: 'This credit is on hold. Nothing was charged.' }, 403);
  if ((await balanceOf(env, account)) + Number(value) > MAX_BALANCE) return json({ error: 'An account can hold at most $100.00 of credit. Spend some first. Nothing was charged.' }, 400);
  // Sent before? Then the chain says whether it landed, and nothing is sent twice.
  if (row.state === 'sent') {
    const tx = await landed(env, from, a.nonce, to, value).catch(() => undefined);
    if (tx) return done(tx);
    if (tx === undefined) return json({ error: 'The chain is not answering. Nothing more was charged: send the same request again in a moment.', again: true }, 503);
    if (before <= BigInt(t)) return json({ error: 'That payment ran out of time before it landed. Nothing was charged: sign a new one.' }, 400);
  }
  if (before <= BigInt(t) + 20n || before > BigInt(t) + 960n || after > BigInt(t)) return json({ error: 'The payment must be valid now and for at most 15 minutes. Nothing was charged: sign a new one.' }, 400);
  // The wallet that pays agents must already cover all unspent credit; this purchase brings its own cover with it.
  if (!(await reserveCovers(env, 0))) return json({ error: 'Buying credit is paused for a moment. Nothing was charged.' }, 503);
  const sig = parseSignature(signature);
  await env.DB.prepare("UPDATE usdg_topups SET state = 'sent' WHERE id = ?").bind(key).run();
  const sent = await signer(env).send({ to: USDG, abi: 'usdg', functionName: 'transferWithAuthorization', args: [from, to, value, after, before, a.nonce, Number(sig.v ?? (sig.yParity ? 28 : 27)), sig.r, sig.s] }).catch(() => ({ ok: false, stage: 'send' }));
  if (sent.ok && sent.hash) return done(sent.hash);
  if (sent.stage === 'revert' && !sent.hash) {
    // Refused before it was sent: the wallet does not hold the USDG, or this transfer was already used or cancelled.
    const tx = await landed(env, from, a.nonce, to, value).catch(() => null);
    if (tx) return done(tx);
    await env.DB.prepare("UPDATE usdg_topups SET state = 'new' WHERE id = ? AND state = 'sent'").bind(key).run();
    return json({ error: 'The chain refused that payment: the wallet may not hold enough USDG. Nothing was charged.' }, 402);
  }
  return json({ error: 'The chain did not confirm the payment in time. Send the same request again in a moment: it will not be charged twice.', again: true }, 503);
}
