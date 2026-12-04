// The page for one run (/r/<run id>): how the answer was made, the public receipt in plain words, and the answer
// itself when whoever received it chose to publish it. Everything here is read from public addresses anyone can call.
import { answerNodes } from '/zerolux.js';
import { sha256 } from '/canon.js';

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (v != null && v !== false) n.setAttribute(k, v); } for (const k of kids) if (k != null && k !== '') n.append(k); return n; };
const usd = (units, places = 2) => '$' + (Number(units || 0) / 1e6).toFixed(places);
const short = (a) => (a ? a.slice(0, 10) + '…' + a.slice(-6) : '');
const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
const get = async (path) => { const r = await fetch(path); return { ok: r.ok, data: await r.json().catch(() => ({})) }; };
const STATUS = { billed: 'Delivered, and the agent\'s wallet was billed for it', ran: 'Delivered', refunded: 'Not delivered: the payment was refunded', unpaid: 'Delivered; billing is still to settle' };

const id = ((location.pathname.match(/^\/r\/(0x[0-9a-fA-F]{64})$/) || [])[1] || '').toLowerCase();
const r = id ? await get('/api/runs/' + id) : { ok: false };
if (!r.ok) { $('#rn-title').textContent = 'No run here'; $('#rn-sub').textContent = 'There is no finished, paid run at this address.'; }
else {
  const d = r.data, cfg = await fetch('/api/config').then((x) => x.json()).catch(() => ({})), explorer = cfg.explorer || 'https://robinhoodchain.blockscout.com';
  const tx = (hash) => (hash ? el('a', { class: 'u', href: explorer + '/tx/' + hash, target: '_blank', rel: 'noopener', text: short(hash) }) : 'none');
  const w = d.work, secs = w && w.seconds;
  document.title = d.agent.name + ': a run · Zero Lux';
  $('#rn-title').textContent = 'A run of ' + d.agent.name;
  $('#rn-sub').textContent = usd(d.paid) + ' paid on ' + when(d.created_at) + (secs ? ', answered in ' + secs + ' seconds.' : '.');
  $('#rn-worklbl').textContent = 'How it worked' + (secs ? ' · ' + secs + ' seconds' : '');
  $('#rn-steps').replaceChildren(...(w ? w.steps.map((t) => el('li', { text: t })) : []));
  $('#rn-worknote').textContent = w ? 'What the agent did, in order. It shows no text from the request or the answer.' : 'This run answered without using any tools, or was made before steps were recorded.';
  const fact = (k, v) => [el('dt', { text: k }), el('dd', {}, v)];
  $('#rn-facts').replaceChildren(
    ...fact('Agent', el('a', { class: 'u', href: '/a/' + d.agent.id, text: d.agent.name })),
    ...(d.agent.revision ? fact('Its version', 'Version ' + d.agent.revision) : []),
    ...fact('Outcome', STATUS[d.status] || d.status),
    ...fact('Paid by the customer', el('span', {}, usd(d.paid) + ' · ', tx(d.payment_tx))),
    ...(d.cost != null ? fact('What the run cost', usd(d.cost, 4) + ' (model and network)') : []),
    ...(d.fee != null ? fact('Fee to Zero Lux', usd(d.fee, 4)) : []),
    ...(d.charge_tx ? fact('Billed on chain', tx(d.charge_tx)) : []),
    ...fact('Model', String(d.model || '').split('/').pop()),
    ...(d.tokens_in ? fact('Tokens', Number(d.tokens_in).toLocaleString('en-US') + ' in, ' + Number(d.tokens_out).toLocaleString('en-US') + ' out') : []),
    ...fact('Run', short(d.run)),
  );
  $('#rn-raw').href = '/api/runs/' + d.run;
  $('#rn-agentline').textContent = d.agent.name + ' does this for anyone, one payment a run.';
  $('#rn-go').href = '/a/' + d.agent.id;
  // The answer is here only if whoever received it published it (src/proofs.js). Then this browser checks it against the receipt.
  const p = await get('/api/proofs/' + d.run);
  if (p.ok && typeof p.data.output === 'string') {
    $('#rn-out').hidden = false; $('#rn-out').replaceChildren(...answerNodes(p.data.output, { origin: location.origin }));
    const same = 'sha256:' + (await sha256(p.data.output)) === d.output_hash;
    $('#rn-checks').replaceChildren(el('div', { class: 'pcheck ' + (same ? 'yes' : 'no') }, el('span', { class: 'pmark', text: same ? '✓' : '✕' }), el('div', {}, el('b', { text: same ? 'This text matches the run\'s receipt' : 'This text does NOT match the run\'s receipt' }), el('p', { class: 'note', text: same ? 'Your browser fingerprinted the answer above and compared it with the fingerprint in this run\'s public receipt.' : 'Do not rely on this text.' }))));
    $('#rn-proof').hidden = false; $('#rn-proof').href = '/p/' + d.run;
    $('#rn-private').textContent = 'Published by whoever received it.';
  } else {
    $('#rn-checks').hidden = true;
    $('#rn-private').textContent = 'The answer is private. Only its fingerprint is public, so anyone holding the answer can prove it is the one this run delivered. Whoever received it can publish it from the agent\'s page within a day of the run.';
  }
  $('#rn-body').hidden = false;
}
