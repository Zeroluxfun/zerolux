// The page for one prepared transaction (/t/<id>): what it does, checked for the connected wallet, then signed there.
// Zero Lux builds the calls (src/act.js); this page decodes them itself (txlib.js, from sdk/tx-check.js) and offers
// nothing to sign when they differ from the card. Every transaction is sent by the customer's own wallet.
// A limit order (src/limit.js) is written here the same way; Zero Lux fills it later, at the customer's price or better.
import { checkCalls } from '/txlib.js';

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (v != null && v !== false) n.setAttribute(k, v); } for (const k of kids) if (k != null && k !== '') n.append(k); return n; };
const fact = (k, v) => [el('dt', { text: k }), el('dd', {}, v)];
const SCAN = 'https://robinhoodchain.blockscout.com';
const link = (kind, v, text) => el('a', { class: 'u', href: SCAN + '/' + kind + '/' + v, target: '_blank', rel: 'noopener', text: text || v.slice(0, 8) + '…' + v.slice(-6) });
const num = (s, sig = 6) => { const n = Number(s); return !Number.isFinite(n) ? String(s) : n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(Number(n.toPrecision(sig))); };
const tidy = (s) => String(s).replace(/\d+\.\d{7,}/g, (m) => num(m)); // long amounts, to six figures, for reading only
const tok = (t) => el('span', {}, t.symbol + (t.native ? '' : ' '), t.native ? '' : link('token', t.address, '(' + t.address.slice(0, 6) + '…' + t.address.slice(-4) + ')'), t.known ? '' : el('b', { class: 'err', text: ' not on Zero Lux\'s list' }));
const eth = () => window.ethereum;
const err = (t) => { $('#tx-err').textContent = t || ''; };
const explain = (e) => (e?.code === 4001 ? 'You declined it in your wallet.' : String(e?.message || e || 'That did not go through.').replace(/\s+/g, ' ').slice(0, 220));
const id = location.pathname.split('/').pop();
let card = null, built = null, from = null, round = 0;
const CHAIN = '0x1237'; // Robinhood Chain, 4663: this page's own figure, not the card's

async function load() {
  const r = await fetch('/api/tx/' + id), d = await r.json().catch(() => ({}));
  if (!r.ok) { $('#tx-title').textContent = 'No transaction here'; $('#tx-sub').textContent = d.error || 'This link does not lead to a transaction.'; return; }
  card = d;
  if (d.kind === 'order') return loadOrder(d);
  $('#tx-title').textContent = d.kind === 'swap' ? (d.from_token.symbol === 'USDG' && !d.to_token.native ? 'Buy ' + d.to_token.symbol : 'Swap ' + d.from_token.symbol + ' for ' + d.to_token.symbol) : 'Send ' + d.token.symbol;
  $('#tx-facts').replaceChildren(...(d.kind === 'swap'
    ? [...fact('You pay', el('span', {}, num(d.amount) + ' ', tok(d.from_token))), ...fact('You get', el('span', {}, tok(d.to_token), ', the amount checked for your wallet below')), ...fact('Through', el('span', {}, 'Uniswap on Robinhood Chain · ', link('address', d.router, 'its router'))), ...fact('Price may move', 'at most ' + d.slippage + '%, or it does not go through')]
    : [...fact('You send', el('span', {}, num(d.amount) + ' ', tok(d.token))), ...fact('To', el('span', {}, el('code', { text: d.to }), ' ', link('address', d.to, 'look it up')))]),
    ...fact('Expires', new Date(d.expires_at).toLocaleString()));
  if (d.warnings?.length) { $('#tx-warn').hidden = false; $('#tx-warn').replaceChildren(...d.warnings.map((w) => el('p', { class: 'err', text: w.text }))); }
  $('#tx-from').replaceChildren('Prepared by ', d.agent?.name ? el('a', { class: 'u', href: '/a/' + d.agent.id, text: d.agent.name }) : 'an agent', d.run ? el('span', {}, ' during ', el('a', { class: 'u', href: '/r/' + d.run, text: 'this run' }), '.') : '.', ' It was prepared from your request. Zero Lux does not vouch for what an agent advises.');
  $('#tx-body').hidden = false;
  if (d.expired) { $('#tx-sub').textContent = 'This transaction has expired. Ask the agent again for a fresh one.'; $('#tx-connect').hidden = true; }
}

const life = (d) => (d.fills > 1 ? 'Up to ' + d.fills + ' times, ' + d.interval / 3600 + ' hours apart' : 'Once');
function loadOrder(d) {
  const buy = d.side === 'buy', s = d.token.symbol;
  $('#tx-title').textContent = (buy ? 'Buy ' : 'Sell ') + s + ' at $' + num(d.price) + (buy ? ' or lower' : ' or higher');
  $('#tx-sub').textContent = 'A limit order. Nothing is placed until you sign it in your own wallet. After that Zero Lux fills it by itself when the market reaches your price.';
  $('#tx-facts').replaceChildren(
    ...fact('Each fill pays', el('span', {}, num(d.amount) + ' ', tok(d.from_token))), ...fact('Each fill gets', el('span', {}, 'at least ' + num(d.min_out) + ' ', tok(d.to_token))),
    ...fact('Your price', '$' + num(d.price) + ' for one ' + s + ', or better. Never worse.'), ...fact('Fills', life(d)), ...fact('Good for', d.days + (d.days === 1 ? ' day' : ' days') + ' after you sign'),
    ...fact('Until it fills', el('span', {}, 'Your money stays in your own wallet · ', link('address', d.orders, 'the orders contract'))), ...fact('Link expires', new Date(d.expires_at).toLocaleString()));
  $('#tx-from').replaceChildren(...(d.agent?.id ? ['Prepared by ', el('a', { class: 'u', href: '/a/' + d.agent.id, text: d.agent.name || 'an agent' }), d.run ? el('span', {}, ' during ', el('a', { class: 'u', href: '/r/' + d.run, text: 'this run' }), '.') : '.', ' It was prepared from your request. Zero Lux does not vouch for what an agent advises.'] : ['Written on the orders page, not by an agent.']));
  $('#tx-how').replaceChildren(el('p', { class: 'lbl', text: 'How this works' }),
    el('p', { class: 'note', text: 'You let the orders contract take what the order pays, and you write the order. Both are yours to sign, and your money stays in your wallet. When the token\'s Uniswap pool reaches your price, Zero Lux fills the order: it trades for you through that pool and what it buys lands in your wallet.' }),
    el('p', { class: 'note', text: 'The contract holds every fill to your price. It cannot return less than the figure shown here, cannot pay anyone but you, and cannot take more than the order says, whoever sends the fill. This page works that figure out from your price itself, keeps its own list of the tokens, and will not offer the order if anything differs.' }),
    el('p', { class: 'note' }, 'Your price is the only trigger: there are no stop orders. You can end an order at any time, or take the approval back in your wallet. ', el('a', { class: 'u', href: '/orders', text: 'Your orders' }), ' · ', el('a', { class: 'u', href: '/docs#limit', text: 'The limits, plainly' })));
  $('#tx-step').textContent = 'Connect the wallet the order trades from. It is checked on the chain, as your wallet, before you can sign.';
  $('#tx-body').hidden = false;
  if (d.expired) { $('#tx-sub').textContent = 'This link has expired. Write the order again for a fresh one.'; $('#tx-connect').hidden = true; }
}

async function connect() {
  if (!eth()) throw new Error('No wallet found in this browser. Open this page in a browser with a wallet such as MetaMask or Rabby.');
  const [account] = await eth().request({ method: 'eth_requestAccounts' });
  if ((await eth().request({ method: 'eth_chainId' })) !== CHAIN) {
    try { await eth().request({ method: 'wallet_switchEthereumChain', params: [{ chainId: CHAIN }] }); }
    catch { throw new Error('Switch your wallet to Robinhood Chain (chain id 4663) and try again.'); }
  }
  return account;
}

async function check() {
  err(''); $('#tx-sign').hidden = true; $('#tx-calls').hidden = true; $('#tx-check').hidden = true;
  $('#tx-step').textContent = 'Running it on the chain as your wallet…';
  // Nothing can be signed until this check has passed: what was checked before is dropped, and only the latest check counts.
  built = null; const mine = ++round;
  const r = await fetch('/api/tx/' + id + '/build', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from }) });
  const got = await r.json().catch(() => ({}));
  if (mine !== round) return;
  if (!r.ok || !got.ok) { const built = got; $('#tx-step').textContent = 'Checked for ' + from.slice(0, 6) + '…' + from.slice(-4) + '.'; err(built.error || 'It could not be checked just now. Try again in a moment.'); return; }
  const v = checkCalls(card, got, from);
  if (!v.ok) { $('#tx-step').textContent = 'This page will not offer it.'; err('What would be signed does not match what is shown: ' + v.problems.join(' ')); return; }
  built = got;
  const e = built.effects;
  if (e.kind === 'order') {
    $('#tx-check').replaceChildren(...fact('Each fill pays', tidy(v.shows.pay)), ...fact('At the least', tidy(v.shows.min)), ...fact('Market now', 'about $' + num(e.market) + (e.reached ? ', so it would fill soon after you sign' : ', so it waits for your price')),
      ...fact('Lapses', new Date(v.shows.until * 1000).toLocaleString()), ...(v.shows.approve ? fact('Approval', tidy(v.shows.approve) + (Number(e.approval?.others) > 0 ? ', for this order and your other open orders' : ', for this order')) : []), ...fact('Network fee', 'about ' + num(built.gas_eth, 3) + ' ETH'));
    $('#tx-check').hidden = false;
    // Each step in this page's own words, from what it read in the transaction, not from the server's description.
    const says = [...(built.calls.length > 1 ? ['Let the orders contract take up to ' + tidy(v.shows.approve) + ' from this wallet, only to fill your orders'] : []), 'Write the order: ' + $('#tx-title').textContent.toLowerCase().replace(/^(buy|sell) (\w+)/, (m, a, b) => a + ' ' + b.toUpperCase()) + ', ' + tidy(v.shows.pay) + ' a fill, ' + life(card).toLowerCase()];
    built.calls.forEach((c, i) => { c.what = says[i]; });
    $('#tx-calls').replaceChildren(...built.calls.map((c, i) => el('li', { id: 'tx-c' + i, text: c.what })));
    $('#tx-calls').hidden = false;
    $('#tx-step').textContent = 'Checked on the chain as ' + from.slice(0, 6) + '…' + from.slice(-4) + ' just now. ' + (built.calls.length > 1 ? 'Your wallet will ask you twice: first to let the orders contract take what the order pays, then to write the order.' : 'Your wallet will ask you once.');
    $('#tx-sign').textContent = built.calls.length > 1 ? 'Sign both' : 'Sign';
    $('#tx-sign').hidden = false;
    return;
  }
  $('#tx-check').replaceChildren(...(e.kind === 'swap'
    ? [...fact('You pay', v.shows.pay), ...fact('You get about', num(e.get.expected) + ' ' + e.get.symbol), ...fact('At the least', tidy(v.shows.min)), ...fact('Route', e.route + ' (' + e.fees.join(', ') + ' pool fee)')]
    : [...fact('You send', v.shows.pay), ...fact('To', v.shows.to)]),
    ...fact('Network fee', 'about ' + num(built.gas_eth, 3) + ' ETH'));
  $('#tx-check').hidden = false;
  $('#tx-calls').replaceChildren(...built.calls.map((c, i) => el('li', { id: 'tx-c' + i, text: tidy(c.what) })));
  $('#tx-calls').hidden = false;
  $('#tx-step').textContent = 'Checked on the chain as ' + from.slice(0, 6) + '…' + from.slice(-4) + ' just now. ' + (built.calls.length > 1 ? 'Your wallet will ask you twice: first to let Uniswap take exactly what you pay, then for the swap.' : 'Your wallet will ask you once.');
  $('#tx-sign').textContent = built.calls.length > 1 ? 'Sign both' : 'Sign';
  $('#tx-sign').hidden = false;
}

const wait = async (hash) => {
  for (let i = 0; i < 90; i++) {
    const r = await eth().request({ method: 'eth_getTransactionReceipt', params: [hash] }).catch(() => null);
    if (r) return r.status === '0x1';
    await new Promise((s) => setTimeout(s, 2000));
  }
  return null;
};

async function sign() {
  if (!built) return;
  err(''); $('#tx-sign').disabled = true;
  let landed = true;
  try {
    for (const [i, c] of built.calls.entries()) {
      const li = $('#tx-c' + i);
      const what = tidy(c.what); li.textContent = what + ': confirm in your wallet…';
      const hash = await eth().request({ method: 'eth_sendTransaction', params: [{ from, to: c.to, data: c.data, value: '0x' + BigInt(c.value).toString(16) }] });
      li.replaceChildren(what + ': sent, waiting for the chain… ', link('tx', hash, 'view'));
      const ok = await wait(hash);
      if (ok === false) { li.replaceChildren(what + ': it failed on the chain. ', link('tx', hash, 'view')); throw new Error('That transaction failed on the chain, so nothing after it was sent. Nothing was lost except its network fee.'); }
      if (!ok) landed = false;
      li.replaceChildren(what + (ok ? ': done. ' : ': sent, not yet confirmed. '), link('tx', hash, 'view'));
    }
    if (card.kind === 'order') {
      await fetch('/api/limit-orders/sync', { method: 'POST' }).catch(() => null); // so it is on the list at once
      $('#tx-step').replaceChildren(landed ? 'Written. ' : 'Sent, but the chain has not confirmed it yet. Once it does: ', 'Zero Lux fills it when the market reaches your price, and you can end it at any time. ', el('a', { class: 'u', href: '/orders?wallet=' + from, text: 'See your orders' }), '.');
    } else $('#tx-step').textContent = 'Done. It is in your wallet\'s history and on the chain.';
    $('#tx-sign').hidden = true;
  } catch (x) { err(explain(x)); }
  $('#tx-sign').disabled = false;
}

$('#tx-connect').addEventListener('click', async () => { err(''); $('#tx-connect').disabled = true; try { from = await connect(); $('#tx-connect').textContent = 'Check again'; await check(); } catch (x) { err(explain(x)); } $('#tx-connect').disabled = false; });
$('#tx-sign').addEventListener('click', sign);
eth()?.on?.('accountsChanged', (a) => { if (from && a?.[0] && a[0].toLowerCase() !== from.toLowerCase()) { from = a[0]; check().catch((x) => err(explain(x))); } });
load().catch(() => { $('#tx-title').textContent = 'This page did not load'; $('#tx-sub').textContent = 'Try again in a moment.'; });
