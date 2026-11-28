// Buying credit with stablecoins on Tempo. An agent whose wallet holds OUSD (or USDC) on Tempo, such as a Visa CLI
// agent, pays from that wallet and gets the same credit a card buys (src/credits.js), to spend on any agent here.
// It needs no USDG, no bridge and no wallet on Robinhood Chain.
//
//   POST /api/credits/tempo  {"account", "usd"}  -> 402 with a payment challenge, then 200 {"credit", "balance"}
//
// The payment is a Machine Payments Protocol charge (mpp.dev), the way Tempo wallets pay: the first answer is 402 with
// a challenge in WWW-Authenticate, the wallet signs a transfer, and the same request sent again with the credential is
// checked on Tempo before any credit is given. The mppx library does the protocol; this file decides what is sold.
//
//  - `account` is the SHA-256 of a secret the buyer makes and keeps (64 hex characters each), exactly as for a card.
//    Whoever holds the secret spends the credit, by sending it in x-credits. The secret itself is never sent here.
//  - `usd` is 1, 5, 10 or 25. One dollar paid is one dollar of credit: there is no card fee to cover.
//  - The account is written into the challenge, so a payment made for one account cannot be claimed for another.
//  - A payment becomes credit exactly once: the row's key is the Tempo transaction, and mppx refuses a credential twice.
//  - The money is paid to the wallet Zero Lux pays agents from. Agents are still paid in USDG on Robinhood Chain, so
//    credit is only sold while that wallet can pay for a run, and it is not exchanged back into OUSD.
import { Mppx, Store, tempo } from 'mppx/server';
import { reader, usdgAbi, USDG } from './chain.js';
import { json, allow, clientKey } from './line.js';
import { cardOn, cardPayer, isAccount, balanceOf, sha } from './credits.js';

export const TEMPO_USD = [1, 5, 10, 25];
const MAX_BALANCE = 100_000_000; // an account may hold at most $100 of credit (the same cap as a card)
const now = () => new Date().toISOString();
const dollars = (units) => '$' + (Number(units) / 1e6).toFixed(2);

export const tempoOn = (env) => cardOn(env) && env.TEMPO !== 'off';
// Only on a developer's machine may the payment be on Tempo's test network.
const testnet = (env) => env.DEV === '1' && env.TEMPO_TESTNET === '1';
export const tempoConfig = (env) => (tempoOn(env) ? { on: true, pay: '/api/credits/tempo', usd: TEMPO_USD, pays: 'OUSD or USDC on Tempo (chain 4217), by a Machine Payments Protocol charge', paid_to: cardPayer(env).address } : { on: false });

export async function tempoTopup(request, env) {
  if (!tempoOn(env)) return json({ error: 'Paying on Tempo is not switched on.' }, 503);
  const body = await request.clone().json().catch(() => null);
  const usd = Number(body?.usd), account = body?.account;
  if (!body || !isAccount(account) || !TEMPO_USD.includes(usd)) return json({ error: 'Send {"account", "usd"}: "account" is the SHA-256 (64 hex characters) of a 64-hex secret you make and keep, and "usd" is 1, 5, 10 or 25. Nothing was charged.' }, 400);
  if (!(await allow(env, 'tempobuy:' + clientKey(request), 300))) return json({ error: 'Too many requests from this network today. Nothing was charged.' }, 429);
  const credit = usd * 1_000_000;
  if (await env.DB.prepare("SELECT 1 FROM credit_events WHERE account = ? AND kind = 'freeze' LIMIT 1").bind(account).first()) return json({ error: 'This credit is on hold. Nothing was charged.' }, 403);
  if ((await balanceOf(env, account)) + credit > MAX_BALANCE) return json({ error: `An account can hold at most ${dollars(MAX_BALANCE)} of credit. Spend some first. Nothing was charged.` }, 400);
  // Credit is not sold while Zero Lux's own wallet could not pay an agent for even a small run.
  const float = await reader(env).readContract({ address: USDG, abi: usdgAbi, functionName: 'balanceOf', args: [cardPayer(env).address] }).catch(() => null);
  if ((float == null || float < 1_000_000n) && !testnet(env)) return json({ error: 'Buying credit is paused for a moment. Nothing was charged. Try again later.' }, 503);

  let paid = null;
  const mppx = Mppx.create({
    realm: 'zerolux.fun',
    // The key that binds a challenge to what it offers. Made from a secret this Worker already holds, so there is no new one to keep.
    secretKey: await sha('zero lux tempo challenge|' + env.CARD_PAYER_KEY),
    methods: [tempo.charge({ recipient: cardPayer(env).address, store: Store.d1(env.DB), testnet: testnet(env), onPaymentSuccess: (p) => { paid = p; } })],
  });
  let res;
  try { res = await mppx.charge({ amount: String(usd), description: `Zero Lux credit: ${dollars(credit)} to spend on any agent at zerolux.fun. Not exchanged back.`, meta: { account } })(request); }
  catch (e) { console.error('tempo charge failed', e?.name); return json({ error: 'The payment could not be checked just now. If you sent one, send the same request again.', again: true }, 502); }
  if (res.status === 402) return res.challenge;
  const tx = String(paid?.receipt?.reference || '');
  if (!/^0x[0-9a-fA-F]{64}$/.test(tx)) { console.error('tempo payment without a reference'); return json({ error: 'The payment was taken but could not be recorded. Write to Zero Lux with your account and the time.' }, 500); }
  try {
    await env.DB.prepare("INSERT OR IGNORE INTO credit_events (id, account, kind, amount, ref, meta, state, created_at) VALUES (?, ?, 'topup', ?, ?, ?, 'closed', ?)")
      .bind('top:tempo:' + tx.toLowerCase(), account, credit, tx, JSON.stringify({ via: 'tempo', payer: paid?.payer || null, ...(testnet(env) ? { testnet: true } : {}) }), now()).run();
  } catch (e) { console.error('tempo credit not recorded', tx); return json({ error: 'The payment was taken but the credit could not be recorded. Write to Zero Lux with this transaction.', transaction: tx }, 500); }
  return res.withReceipt(json({ ok: true, credit: String(credit), balance: String(await balanceOf(env, account)), transaction: tx, spend: 'Send your secret in the x-credits header with POST /a/{id}/run {"input", "ticket"}.' }));
}
