// The limit orders page (/orders): write an order, see the ones a wallet has written, and end them.
// Writing one makes a link like any prepared transaction (/t/<id>), where it is checked and signed. Ending one is a
// call this page builds itself (txlib.js) and the wallet sends: nothing about it is taken from the server.
import { cancelCall, cancelAllCall } from '/txlib.js';

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (v != null && v !== false) n.setAttribute(k, v); } for (const k of kids) if (k != null && k !== '') n.append(k); return n; };
const SCAN = 'https://robinhoodchain.blockscout.com';
const link = (kind, v, text) => el('a', { class: 'u', href: SCAN + '/' + kind + '/' + v, target: '_blank', rel: 'noopener', text: text || v.slice(0, 8) + '…' + v.slice(-6) });
const num = (s, sig = 6) => { const n = Number(s); return !Number.isFinite(n) ? String(s) : n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(Number(n.toPrecision(sig))); };
const eth = () => window.ethereum;
const explain = (e) => (e?.code === 4001 ? 'You declined it in your wallet.' : String(e?.message || e || 'That did not go through.').replace(/\s+/g, ' ').slice(0, 220));
const STATE = { open: 'Open', filled: 'Filled', cancelled: 'Ended', lapsed: 'Lapsed', small: 'Not taken on', outside: 'Not taken on', over: 'Not taken on' };
let cfg = null, wallet = null;

function form() {
  const buy = $('#lo-side').value === 'buy', sym = $('#lo-token').value, many = Number($('#lo-times').value) > 1;
  $('#lo-amount').placeholder = buy ? 'USDG each fill pays' : sym + ' each fill sells';
  $('#lo-every').hidden = !many;
  const most = many ? cfg.max_days_repeating : cfg.max_days, was = Number($('#lo-days').value) || 30;
  $('#lo-days').replaceChildren(...[1, 3, 7, 14, 30, 60, 90].filter((d) => d <= most).map((d) => el('option', { value: d, text: 'Good for ' + d + (d === 1 ? ' day' : ' days') })));
  $('#lo-days').value = String([1, 3, 7, 14, 30, 60, 90].filter((d) => d <= most && d <= was).pop() || 1);
  $('#lo-say').textContent = (buy ? 'It buys ' + sym + ' when its price is at your price or lower.' : 'It sells ' + sym + ' when its price is at your price or higher.') + (many ? ' Each fill pays the amount above. An order that fills more than once lasts at most ' + cfg.max_days_repeating + ' days.' : '');
}

async function write() {
  $('#lo-err').textContent = ''; $('#lo-go').disabled = true;
  try {
    const body = { side: $('#lo-side').value, token: $('#lo-token').value, amount: $('#lo-amount').value.trim(), price: $('#lo-price').value.trim(), times: Number($('#lo-times').value), days: Number($('#lo-days').value) };
    if (body.times > 1) body.every_hours = Number($('#lo-every').value);
    if (!(Number(body.amount) > 0) || !(Number(body.price) > 0)) throw new Error('Give the amount and your price.');
    const r = await fetch('/api/limit-orders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), d = await r.json().catch(() => ({}));
    if (!r.ok || !d.id) throw new Error(d.error || 'It could not be prepared just now. Try again in a moment.');
    location.href = '/t/' + d.id;
  } catch (x) { $('#lo-err').textContent = explain(x); }
  $('#lo-go').disabled = false;
}

const row = (o) => {
  const buy = o.side === 'buy', done = o.fills - o.fills_left;
  const head = (buy ? 'Buy ' : 'Sell ') + o.symbol + ' at $' + num(o.price) + (buy ? ' or lower' : ' or higher');
  const what = num(o.pays.amount) + ' ' + o.pays.symbol + ' a fill, for at least ' + num(o.gets.at_least) + ' ' + o.gets.symbol + (o.fills > 1 ? ' · filled ' + done + ' of ' + o.fills + ', ' + o.every_hours + ' hours apart' : '');
  const when = o.state === 'open' ? 'Good until ' + new Date(o.expires_at).toLocaleString() : STATE[o.state] || o.state;
  const mine = wallet && wallet.toLowerCase() === o.owner.toLowerCase();
  return el('div', { class: 'stack', style: 'gap:6px;padding:14px 0;border-top:1px solid rgba(128,128,128,.25)' },
    el('div', { class: 'row', style: 'gap:10px;justify-content:space-between;flex-wrap:wrap' }, el('b', { text: head }), el('span', { class: 'lbl', text: '#' + o.id + ' · ' + (STATE[o.state] || o.state) })),
    el('p', { class: 'note', text: what }), el('p', { class: 'note', text: when }),
    o.note && !['filled', 'cancelled', 'lapsed'].includes(o.state) ? el('p', { class: 'note', text: o.note }) : null,
    o.state === 'filled' && !o.filled.length ? el('p', { class: 'note' }, 'Filled. ', link('address', o.owner, 'See the wallet\'s history')) : null,
    ...o.filled.map((f) => el('p', { class: 'note' }, 'Filled at $' + num(f.price) + ': paid ' + num(f.paid) + ' ' + o.pays.symbol + ', got ' + num(f.received) + ' ' + o.gets.symbol + ' · ', link('tx', f.tx, 'view'))),
    !['filled', 'cancelled', 'lapsed'].includes(o.state) && mine ? el('div', { class: 'row' }, el('button', { class: 'pill quiet sm', type: 'button', 'data-end': o.id, text: 'End this order' })) : null);
};

async function list() {
  $('#lo-lerr').textContent = '';
  const r = await fetch('/api/limit-orders?wallet=' + wallet), d = await r.json().catch(() => ({}));
  if (!r.ok) { $('#lo-lerr').textContent = d.error || 'The orders could not be read just now.'; return; }
  $('#lo-step').textContent = d.orders.length ? 'Orders written by ' + wallet.slice(0, 6) + '…' + wallet.slice(-4) + '.' : 'No orders written by ' + wallet.slice(0, 6) + '…' + wallet.slice(-4) + ' yet.';
  $('#lo-list').replaceChildren(...d.orders.map(row));
  $('#lo-all').hidden = !eth(); // offered whatever this list says: the chain, not this list, holds the orders
}

async function connect() {
  if (!eth()) throw new Error('No wallet found in this browser. Open this page in a browser with a wallet such as MetaMask or Rabby.');
  const [account] = await eth().request({ method: 'eth_requestAccounts' });
  if ((await eth().request({ method: 'eth_chainId' })) !== '0x1237') {
    try { await eth().request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1237' }] }); }
    catch { throw new Error('Switch your wallet to Robinhood Chain (chain id 4663) and try again.'); }
  }
  return account;
}
const wait = async (hash) => { for (let i = 0; i < 90; i++) { const r = await eth().request({ method: 'eth_getTransactionReceipt', params: [hash] }).catch(() => null); if (r) return r.status === '0x1'; await new Promise((s) => setTimeout(s, 2000)); } return null; };

// End one order, or all of them. The contract takes it from the wallet that wrote them and from nobody else.
async function end(call, button) {
  $('#lo-lerr').textContent = ''; button.disabled = true;
  try {
    const from = await connect();
    if (from.toLowerCase() !== wallet.toLowerCase()) { wallet = from; await list(); throw new Error('Your wallet is on a different account than the one shown. The list now shows that account.'); }
    const hash = await eth().request({ method: 'eth_sendTransaction', params: [{ from, to: call.to, data: call.data, value: '0x0' }] });
    $('#lo-step').replaceChildren('Sent, waiting for the chain… ', link('tx', hash, 'view'));
    if ((await wait(hash)) === false) throw new Error('That failed on the chain. Nothing changed.');
    // Zero Lux sees an ended order on its next look, within a minute; the chain has already stopped it.
    $('#lo-step').replaceChildren('Ended on the chain. This list catches up within a few minutes. ', link('tx', hash, 'view'));
    setTimeout(() => list().catch(() => {}), 65_000);
  } catch (x) { $('#lo-lerr').textContent = explain(x); }
  button.disabled = false;
}

async function start() {
  const r = await fetch('/api/config'), d = await r.json().catch(() => ({}));
  cfg = d.limit_orders;
  if (!cfg) { $('#lo-err').textContent = 'Limit orders are not switched on.'; $('#lo-go').disabled = true; $('#lo-connect').disabled = true; return; }
  $('#lo-token').replaceChildren(...cfg.stocks.map((s) => el('option', { value: s, text: s })));
  $('#lo-token').value = cfg.stocks.includes('TSLA') ? 'TSLA' : cfg.stocks[0];
  $('#lo-contract').href = SCAN + '/address/' + cfg.contract; $('#lo-contract').target = '_blank'; $('#lo-contract').rel = 'noopener';
  form();
  const asked = new URLSearchParams(location.search).get('wallet');
  if (asked && /^0x[0-9a-fA-F]{40}$/.test(asked)) { wallet = asked; $('#lo-connect').textContent = 'Connect to end an order'; await list(); }
  else { const [a] = (await eth()?.request({ method: 'eth_accounts' }).catch(() => [])) || []; if (a) { wallet = a; await list(); } }
}

for (const id of ['#lo-side', '#lo-token', '#lo-times']) $(id).addEventListener('change', form);
$('#lo-go').addEventListener('click', write);
$('#lo-connect').addEventListener('click', async () => { $('#lo-lerr').textContent = ''; try { wallet = await connect(); $('#lo-connect').textContent = 'Refresh'; await list(); } catch (x) { $('#lo-lerr').textContent = explain(x); } });
$('#lo-all').addEventListener('click', (e) => end(cancelAllCall(), e.currentTarget));
$('#lo-list').addEventListener('click', (e) => { const b = e.target.closest('[data-end]'); if (b) end(cancelCall(b.getAttribute('data-end')), b); });
eth()?.on?.('accountsChanged', (a) => { if (a?.[0]) { wallet = a[0]; list().catch(() => {}); } });
start().catch(() => { $('#lo-err').textContent = 'This page did not load. Try again in a moment.'; });
