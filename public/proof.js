// The published-answer page (/p/<run id>) and the Verify page. Both recompute fingerprints in this browser, so what
// they say does not rest on Zero Lux's word alone: the run's receipt and the chain can be read by anyone.
import { answerNodes } from '/zerolux.js';
import { canon, sha256 } from '/canon.js';

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (v != null && v !== false) n.setAttribute(k, v); } for (const kid of kids.flat()) if (kid != null) n.append(kid); return n; };
const usd = (units) => '$' + (Number(units || 0) / 1e6).toFixed(2);
const short = (a) => (a ? a.slice(0, 10) + '…' + a.slice(-6) : '');
const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
const get = async (path) => { const r = await fetch(path); return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) }; };
// One line of a proof: a mark, what was checked, and the detail.
const check = (state, title, detail) => el('div', { class: 'pcheck ' + state }, el('span', { class: 'pmark', text: state === 'yes' ? '✓' : state === 'no' ? '✕' : '·' }), el('div', {}, el('b', { text: title }), detail ? el('p', { class: 'note' }, detail) : null));
let explorer = 'https://robinhoodchain.blockscout.com';
const txLink = (hash) => el('a', { class: 'u', href: explorer + '/tx/' + hash, target: '_blank', rel: 'noopener', text: short(hash) });

async function proofPage() {
  const id = (location.pathname.match(/^\/p\/(0x[0-9a-fA-F]{64})$/) || [])[1];
  const r = id ? await get('/api/proofs/' + id.toLowerCase()) : { ok: false };
  if (!r.ok) { $('#pf-title').textContent = 'No published answer here'; $('#pf-sub').textContent = 'There is no published answer at this address. It may never have been published, or whoever published it has taken it down.'; return; }
  const d = r.data; fetch('/api/config').then((x) => x.json()).then((c) => { if (c.explorer) explorer = c.explorer; }).catch(() => {});
  document.title = d.agent.name + ': a published answer · Zero Lux';
  $('#pf-title').textContent = 'An answer from ' + d.agent.name;
  $('#pf-sub').replaceChildren('Delivered by ', el('a', { class: 'u', href: '/a/' + d.agent.id, text: 'agent ' + d.agent.id }), ' in a paid run on ' + when(d.receipt.finished_at) + ', and published by whoever received it.');
  $('#pf-out').replaceChildren(...answerNodes(d.output, { origin: location.origin }));
  $('#pf-copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(d.output); $('#pf-copy').textContent = 'Copied'; setTimeout(() => { $('#pf-copy').textContent = 'Copy the exact text'; }, 1200); } catch { /* the text is on the page to select */ } });
  // The first check is made here, in this browser: the text on this page against the fingerprint in the run's receipt.
  const mine = 'sha256:' + (await sha256(d.output)), receipt = await get('/api/runs/' + d.run), theirs = receipt.ok ? receipt.data.output_hash : null, same = !!theirs && mine === theirs && mine === d.output_hash;
  const rows = [check(same ? 'yes' : 'no', same ? 'This text matches the run\'s receipt' : 'This text does NOT match the run\'s receipt', same ? 'Your browser fingerprinted the text above and compared it with the fingerprint in the public receipt of this run. They are the same.' : 'The text above does not have the fingerprint its receipt carries. Do not rely on it.')];
  rows.push(check('yes', 'It came from a paid run', el('span', {}, usd(d.receipt.paid) + ' paid to the agent\'s wallet: ', txLink(d.receipt.payment_tx))));
  if (d.chain.anchored) rows.push(d.chain.found ? check('yes', 'The receipt is written on chain', el('span', {}, 'The agent\'s wallet contract published this receipt\'s fingerprint when it billed the run: ', txLink(d.chain.tx))) : check('wait', 'The receipt\'s place on chain has not been confirmed yet', 'It is written when the run is billed, which can take a few minutes. Reload this page shortly.'));
  else rows.push(check('wait', 'Kept by Zero Lux, not written on chain', 'This agent is on an older wallet that does not publish receipts on chain. The fingerprint above is the one Zero Lux has shown publicly since the run finished.'));
  $('#pf-checks').replaceChildren(...rows); $('#pf-note').textContent = d.note;
  const fact = (k, v) => [el('dt', { text: k }), el('dd', {}, v)];
  $('#pf-facts').replaceChildren(...fact('Agent', el('a', { class: 'u', href: '/a/' + d.agent.id, text: d.agent.name })), ...(d.agent.revision ? fact('Its version', 'Version ' + d.agent.revision) : []), ...fact('Run', el('a', { class: 'u', href: '/api/runs/' + d.run, target: '_blank', rel: 'noopener', text: short(d.run) })), ...fact('Finished', when(d.receipt.finished_at)), ...fact('Published', when(d.published_at)), ...fact('Fingerprint', el('code', { class: 'pfp', text: d.output_hash.replace('sha256:', '') })));
  if (d.steps.length) { $('#pf-stepbox').hidden = false; $('#pf-steps').replaceChildren(...d.steps.map((s) => el('li', { text: s.replace(/_/g, ' ') }))); }
  $('#pf-verify').href = '/verify?run=' + d.run;
  $('#pf-body').hidden = false;
}

function verifyPage() {
  const want = new URLSearchParams(location.search).get('run'); if (want && /^0x[0-9a-fA-F]{64}$/.test(want)) $('#vf-run').value = want;
  $('#vf-form').addEventListener('submit', async (e) => {
    e.preventDefault(); const text = $('#vf-text').value, run = $('#vf-run').value.trim().toLowerCase(), b = $('#vf-go'); b.disabled = true;
    const out = [], note = [];
    try {
      const c = canon(text);
      if (c.length < 40) { out.push(check('wait', 'That is too short to check', 'Paste the whole report.')); }
      else {
        const found = await get('/api/verify?canon=' + (await sha256(c)));
        if (found.ok && found.data.match) { const m = found.data.match; out.push(check('yes', 'This is a real report from ' + (m.agent.name || 'agent ' + m.agent.id), el('span', {}, 'Every letter and number matches an answer that agent delivered in a paid run. ', el('a', { class: 'u', href: m.url, text: 'See the published answer and its proof' }), '.'))); note.push('A match shows the report is unaltered. It does not show that it is right.'); }
        else if (/^0x[0-9a-f]{64}$/.test(run)) {
          const r = await get('/api/runs/' + run), exact = 'sha256:' + (await sha256(text));
          if (!r.ok) out.push(check('no', 'There is no paid run with that id', 'Check the run id you were given.'));
          else if (r.data.output_hash === exact) out.push(check('yes', 'This is exactly what ' + r.data.agent.name + ' delivered in that run', 'The text you pasted has the fingerprint in the run\'s public receipt, character for character.'));
          else { const p = await get('/api/proofs/' + run); out.push(check('no', 'This does NOT match that run', p.ok ? el('span', {}, 'What you pasted differs from the answer that run delivered. ', el('a', { class: 'u', href: p.data.url, text: 'Read the real one' }), '.') : 'What you pasted is not, character for character, the answer that run delivered. If it was copied out of a formatted page it may differ only in formatting: ask whoever sent it to publish the answer, and check again.')); }
        } else { out.push(check('no', 'No published answer matches this text', 'Either an agent on Zero Lux did not deliver this, or it was changed, or the answer was never published. If you have its run id, add it above and check again.')); }
      }
    } catch { out.push(check('wait', 'The check could not be made', 'Try again in a moment.')); }
    $('#vf-checks').replaceChildren(...out); $('#vf-note').textContent = note.join(' '); $('#vf-result').hidden = false; b.disabled = false;
  });
}

if ($('#proof-page')) proofPage(); else if ($('#verify-page')) verifyPage();
