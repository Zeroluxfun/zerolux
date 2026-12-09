// Zero Lux product pages: the line (create), the floor, and one agent.
// No libraries. Chain writes go through the visitor's own wallet.
const $ = (s, el = document) => el.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (v != null && v !== false) n.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) n.append(kid);
  return n;
};
const usd = (units, dp) => {
  const u = Number(units || 0), n = u / 1e6;
  const d = dp ?? (u % 10_000 === 0 ? 2 : 4); // whole cents show as cents
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
};
const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');
const api = async (path, body, headers = {}, more = {}) => {
  const res = await fetch(path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined, ...more });
  let data = {}; try { data = await res.json(); } catch {}
  return { status: res.status, ok: res.ok, data };
};
let CFG; const config = async () => (CFG ||= (await api('/api/config')).data);

// glass highlight follows the pointer
addEventListener('pointermove', (e) => {
  const g = e.target.closest?.('.glass'); if (!g) return;
  const r = g.getBoundingClientRect();
  g.style.setProperty('--gx', ((e.clientX - r.left) / r.width) * 100 + '%'); g.style.setProperty('--gy', ((e.clientY - r.top) / r.height) * 100 + '%');
}, { passive: true });

// ---- wallet ----
const eth = () => window.ethereum;
const word = (hex) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const uintWord = (n) => BigInt(n).toString(16).padStart(64, '0');
async function connect() {
  if (!eth()) throw new Error('No wallet found in this browser. Open this page in a browser with a wallet such as MetaMask or Rabby.');
  const [account] = await eth().request({ method: 'eth_requestAccounts' });
  const cfg = await config(); const want = '0x' + cfg.chainId.toString(16);
  if ((await eth().request({ method: 'eth_chainId' })) !== want) {
    try { await eth().request({ method: 'wallet_switchEthereumChain', params: [{ chainId: want }] }); }
    catch { throw new Error('Switch your wallet to Robinhood Chain (chain id 4663) and try again.'); }
  }
  return account;
}
// Whose signature counts as the owner's: for an agent behind a guard (/guard), the guard's ordinary key.
const ownerKey = (A) => String((A.guard && A.guard.controller) || A.owner).toLowerCase();
const sendTx = (from, to, data) => eth().request({ method: 'eth_sendTransaction', params: [{ from, to, data }] });
// Signing in with a wallet (src/signin.js): the wallet's own credit code, the same on any device. Credit this browser
// already holds under another code is moved to it, except credit bought by card, which stays with its own code.
async function walletSignIn() {
  const from = await connect();
  const first = await api('/api/credits/signin', { prepare: true, address: from });
  if (!first.ok) throw new Error(first.data.error || 'Signing in is not available just now.');
  const asHex = '0x' + [...new TextEncoder().encode(first.data.message)].map((v) => v.toString(16).padStart(2, '0')).join('');
  const signature = await eth().request({ method: 'personal_sign', params: [asHex, from] });
  const r = await api('/api/credits/signin', { address: from, time: first.data.time, signature });
  if (!r.ok) throw new Error(r.data.error || 'That did not go through.');
  let old = null, note = ''; try { old = localStorage.getItem('zl-credit'); } catch {}
  if (old && /^[0-9a-f]{64}$/.test(old) && old !== r.data.code) {
    const m = await api('/api/credits/move', { to: r.data.code }, { 'x-credits': old });
    if (m.ok) { if (Number(m.data.moved) > 0 || m.data.orders) note = 'Moved $' + (Number(m.data.moved) / 1e6).toFixed(2) + ' of credit' + (m.data.orders ? ' and ' + m.data.orders + ' standing order' + (m.data.orders === 1 ? '' : 's') : '') + ' from this browser to your wallet.'; }
    else if (m.data.card) return { ...r.data, kept: true, note: m.data.error };
    else throw new Error(m.data.error || 'This browser\'s credit could not be moved. Try again.');
  }
  try { localStorage.setItem('zl-credit', r.data.code); localStorage.setItem('zl-wallet', from); } catch { throw new Error('This browser will not keep your sign-in. Turn off private browsing and try again.'); }
  return { ...r.data, note };
}
const explain = (e) => (e?.code === 4001 ? 'You declined it in your wallet.' : e?.message || 'Something went wrong.');

// An agent's answer as page content, drawn by the code library's renderer (bold, lists, code, links, and any picture
// the agent made). Nothing in an answer is ever parsed as HTML.
const ZL = import('/zerolux.js');
const answer = async (text) => (await ZL).answerNodes(text, { origin: location.origin });
const rate = async (data) => (await ZL).rateNodes(data, { origin: location.origin });
// A request names its files by a line each at its end. Shown to a person, those lines become a count.
const MARKS = /\[attached file zl:[0-9a-f]{32}\]/g;
const shownAsk = (s) => { const n = (String(s).match(MARKS) || []).length; return String(s).replace(MARKS, '').trim() + (n ? `\n(${n} attached ${n === 1 ? 'file' : 'files'})` : ''); };
// Ways to keep an answer: as a Markdown file, or through the browser's print window, which can save a PDF.
const keepRow = (text, box) => el('div', { class: 'row keep' },
  el('a', { class: 'note', href: 'data:text/markdown;charset=utf-8,' + encodeURIComponent(String(text ?? '')), download: 'zerolux-answer.md', text: 'Download the answer' }),
  el('button', { class: 'linkish note', type: 'button', text: 'Print or save as PDF', onclick: () => {
    const done = () => { document.body.classList.remove('printing'); box.classList.remove('print-me'); removeEventListener('afterprint', done); };
    document.body.classList.add('printing'); box.classList.add('print-me'); addEventListener('afterprint', done); print();
  } }));
const stars = (r) => (r && r.count ? `★ ${Number(r.average).toFixed(1)} (${r.count})` : '');

// ---- the line ----
async function pageCreate() {
  const stations = [...document.querySelectorAll('.station')], belt = $('.belt');
  const err = $('#err'), go = $('#go'), job = $('#job');
  let timer, draft, picked = new Set(), model = 'fast';
  const run = (on) => {
    clearInterval(timer); belt.classList.toggle('run', on);
    if (!on) return;
    let i = 0; stations.forEach((s) => (s.className = 'station'));
    stations[0].classList.add('on');
    timer = setInterval(() => { if (i < stations.length - 1) { stations[i].className = 'station done'; stations[++i].classList.add('on'); } }, 850);
  };
  document.querySelectorAll('[data-job]').forEach((b) => b.addEventListener('click', () => { job.value = b.dataset.job; job.focus(); }));
  // A job typed on the home page arrives in the address; put it on the line straight away.
  const sent = new URLSearchParams(location.search).get('job');
  if (sent && sent.trim()) { job.value = sent.trim().slice(0, 1200); history.replaceState(null, '', '/create'); setTimeout(() => $('#line').requestSubmit(), 0); }
  $('#line').addEventListener('submit', async (e) => {
    e.preventDefault(); err.textContent = ''; go.disabled = true; $('#result').hidden = true; run(true);
    const r = await api('/api/line', { job: job.value });
    run(false); go.disabled = false;
    if (!r.ok) { stations.forEach((s) => (s.className = 'station')); err.textContent = r.data.error || 'The line jammed. Try again.'; return; }
    stations.forEach((s) => (s.className = 'station done'));
    show(r.data);
  });
  // A draft on the page: from the line, from a template, or from another agent. Everything on it can be changed before launch.
  const show = (data) => {
    draft = data; const s = draft.spec;
    $('#s-name').value = s.name; $('#s-tag').textContent = s.tagline; $('#s-instr').value = s.instructions;
    const F = draft.from, fr = $('#s-from'); fr.hidden = !F;
    if (F?.template) fr.replaceChildren(`Started from the ${F.name} template. Change the name, the instructions, the model, the tools or the price before you launch.`);
    else if (F?.agent != null) fr.replaceChildren('Started from ', el('a', { href: '/a/' + F.agent, text: F.name || 'agent ' + F.agent }), '. Yours gets its own wallet and its own record. Give it its own name, and change anything else you like.');
    $('#s-chips').replaceChildren(el('span', { class: 'chip', text: 'Wallet with spend limits' }));
    // The model: the line's suggestion is selected, and the builder can choose any other before launch. A stronger one costs more a run.
    model = s.model;
    const perM = (m) => m.rate ? '$' + m.rate[0] + ' in, $' + m.rate[1] + ' out per million tokens' : '';
    $('#s-models').replaceChildren(...Object.entries(draft.models).map(([k, m]) => {
      const b = el('button', { type: 'button', class: 'mpick' + (k === model ? ' on' : ''), role: 'radio', 'aria-checked': String(k === model), title: perM(m) },
        el('b', { text: m.name || m.label }), el('span', { text: (m.maker || '') + (k === s.model ? ' · suggested' : '') }), el('i', { text: 'from ' + usd(m.minPrice) }));
      b.addEventListener('click', () => { model = k; for (const o of $('#s-models').children) { o.classList.toggle('on', o === b); o.setAttribute('aria-checked', String(o === b)); } fit(); });
      return b;
    }));
    // The tools: the line's pick is switched on, and the builder can switch any of them on or off before launch.
    picked = new Set(s.tools);
    const floor = () => Math.max(draft.models[model].minPrice, ...[...picked].map((t) => draft.tool_floor?.[t] || 0));
    const fit = () => { const min = floor() / 1e6; $('#price').min = min.toFixed(2); $('#price').max = ((draft.max_price || 2_000_000) / 1e6).toFixed(2); if (!(Number($('#price').value) >= min)) $('#price').value = min.toFixed(2); $('#s-toolnote').textContent = [...picked].some((t) => draft.tool_floor?.[t]) ? 'Searches and pictures cost money each time they are used, so the lowest price with these tools is ' + usd(floor()) + ' a call.' : '';
      const m = draft.models[model]; $('#s-modelnote').textContent = 'Each run is charged what ' + (m.name || m.label) + ' costs for the words it reads and writes (' + perM(m) + '), so the lowest price on this model is ' + usd(m.minPrice) + ' a call. You can change the model later from the agent\'s page.'; };
    $('#s-tools').replaceChildren(...Object.entries(draft.tools).map(([t, text]) => {
      const b = el('button', { type: 'button', class: 'chip pick' + (picked.has(t) ? ' on' : ''), text, 'aria-pressed': String(picked.has(t)) });
      b.addEventListener('click', () => { picked.has(t) ? picked.delete(t) : picked.add(t); b.classList.toggle('on', picked.has(t)); b.setAttribute('aria-pressed', String(picked.has(t))); fit(); });
      return b;
    }));
    $('#price').value = (s.price / 1e6).toFixed(2); fit();
    // Paid tools from the shelf: any that are listed can be switched on before launch. The agent pays each call out of a run's budget.
    shelf().then((list) => {
      if (!list.length) return;
      const note = () => { const on = list.filter((t) => shelfPicked.has(t.id)); $('#s-paidnote').textContent = on.length ? 'Each call to ' + on.map((t) => t.name + ' costs ' + usd(t.price)).join(', and to ') + ', paid out of the run it is used in. Set a price that covers the calls a job needs.' : ''; };
      $('#s-paid').replaceChildren(...list.map((t) => {
        const b = el('button', { type: 'button', class: 'chip pick' + (shelfPicked.has(t.id) ? ' on' : ''), text: t.name + ' · ' + usd(t.price) + ' a call', title: t.description, 'aria-pressed': String(shelfPicked.has(t.id)) });
        b.addEventListener('click', () => { shelfPicked.has(t.id) ? shelfPicked.delete(t.id) : shelfPicked.add(t.id); b.classList.toggle('on', shelfPicked.has(t.id)); b.setAttribute('aria-pressed', String(shelfPicked.has(t.id))); note(); });
        return b;
      }));
      $('#s-paidbox').hidden = false; note();
    });
    $('#result').hidden = false; $('#result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  // The tool shelf, read once. A tool named in the address (/create?tool=id) starts switched on.
  const shelfPicked = new Set(); let shelfList;
  const shelf = () => (shelfList ||= api('/api/shelf').then((r) => (r.ok ? r.data.tools || [] : [])).catch(() => []));
  { const want = new URLSearchParams(location.search).get('tool'); if (want && /^[0-9a-f]{16}$/.test(want)) { shelfPicked.add(want); shelf().then((list) => { const t = list.find((x) => x.id === want); if (t) job.placeholder = 'Describe the job. Your agent will have the "' + t.name + '" tool: ' + t.description; else shelfPicked.delete(want); }); } }
  // Starting from a template or from another agent: no model is asked, so the draft is there at once.
  const terr = $('#terr');
  const start = async (body, b) => {
    err.textContent = ''; if (terr) terr.textContent = ''; if (b) b.disabled = true;
    const r = await api('/api/drafts', body);
    if (b) b.disabled = false;
    if (!r.ok) { const say = r.data.error || 'That did not work. Try again.'; if (b && terr) terr.textContent = say; else err.textContent = say; return; }
    show(r.data);
  };
  const BEST = { order: 'Best as a standing order', job: 'Best as a long job', files: 'Works on attached files', run: 'One run, one answer' };
  if ($('#tpl')) api('/api/templates').then((r) => {
    if (!r.ok || !r.data.templates?.length) return;
    $('#tpl').replaceChildren(...r.data.templates.map((t) => el('article', { class: 'glass pad tcard' },
      el('h3', { text: t.name }), el('p', { class: 'note', text: t.tagline }),
      el('div', { class: 'chips' }, el('span', { class: 'chip hot', text: usd(t.price) + ' a call' }), el('span', { class: 'chip', text: t.model_name }), el('span', { class: 'chip', text: BEST[t.best] || BEST.run })),
      el('button', { class: 'pill quiet sm', type: 'button', text: 'Use this template', 'data-template': t.key, onclick: (e) => start({ template: t.key }, e.currentTarget) }))));
    $('#shelf').hidden = false;
  }).catch(() => {});
  const q = new URLSearchParams(location.search);
  if (q.get('template') || q.get('from')) { const body = q.get('template') ? { template: q.get('template') } : { agent: q.get('from') }; history.replaceState(null, '', '/create'); start(body); }
  // The fee this agent will carry: the standard rate, or a lower one if the owner's wallet has enough $LUX locked for long enough.
  let feeFor = '';
  const fee = async () => {
    const a = $('#owner').value.trim(), box = $('#s-fee'); if (!box) return;
    if (!/^0x[0-9a-fA-F]{40}$/.test(a)) { feeFor = ''; box.textContent = ''; return; }
    if (a === feeFor) return; feeFor = a;
    const r = await api('/api/lock/' + a); if (a !== feeFor || !r.ok) return;
    const L = r.data, pct = (b) => b / 100 + '%', low = L.tiers[0];
    const C = await config(), pf = C.price_fee, on = pf && Date.now() >= Date.parse(pf.from);
    const share = on ? ` It will also pay Zero Lux ${pct((L.discounted ? L.fee_bps : L.standard_bps) / 2)} of the price of each run it delivers. ` : '';
    box.replaceChildren(L.discounted ? `This wallet has ${Number(L.counted_lux).toLocaleString('en-US', { maximumFractionDigits: 0 })} $LUX locked, so this agent's fee will be ${pct(L.fee_bps)} instead of ${pct(L.standard_bps)}, for the life of the agent. ` : `This agent's fee will be ${pct(L.standard_bps)}. Lock ${Number(low.lux).toLocaleString('en-US')} $LUX for ${L.minDays} days or more first and it is built at ${pct(low.feeBps)}. `, share, el('a', { href: '/lock', text: L.discounted ? 'Your lock' : 'Lock $LUX' }));
  };
  $('#owner').addEventListener('input', fee);
  // What Zero Lux takes of the price, said before anything is built.
  config().then((C) => { const pf = C.price_fee, box = $('#s-take'); if (!pf || !box) return; const day = new Date(pf.from).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }), on = Date.now() >= Date.parse(pf.from);
    box.replaceChildren(on ? `Zero Lux takes ${pf.bps / 100}% of the price of each run this agent delivers (less if your wallet has $LUX locked), on top of the run's cost and the fee on that cost. A run that is refunded pays none of it. ` : `An agent built before ${day} pays only the run's cost and the fee on that cost, for its whole life. Agents built from ${day} also pay Zero Lux ${pf.bps / 100}% of the price of each run they deliver. `, el('a', { href: '/docs#price-fee', text: 'How fees work' })); }).catch(() => {});
  $('#usewallet').addEventListener('click', async () => {
    try { $('#owner').value = await connect(); $('#err2').textContent = ''; fee(); } catch (e) { $('#err2').textContent = explain(e); }
  });
  $('#launch').addEventListener('submit', async (e) => {
    e.preventDefault(); const b = $('#put'), e2 = $('#err2'); e2.textContent = ''; b.disabled = true;
    // A changed name or changed instructions make a new draft first, and the new wording is checked on the way.
    const nm = $('#s-name').value.trim(), ins = $('#s-instr').value.trim();
    if (nm !== draft.spec.name || ins !== draft.spec.instructions) {
      b.textContent = 'Checking your changes…';
      const d = await api('/api/drafts', { draft: draft.draft, name: nm, instructions: ins });
      if (!d.ok) { b.disabled = false; b.textContent = 'Put it on the line'; e2.textContent = d.data.error || 'Your changes could not be checked. Try again.'; return; }
      draft = { ...draft, draft: d.data.draft, spec: d.data.spec };
    }
    b.textContent = 'Putting it on chain…';
    const r = await api('/api/agents', { draft: draft.draft, owner: $('#owner').value.trim(), price_usd: Number($('#price').value), tools: [...picked], model, learn: $('#c-learn') ? $('#c-learn').checked : true, ...(shelfPicked.size ? { shelf: [...shelfPicked] } : {}) });
    if (!r.ok) { b.disabled = false; b.textContent = 'Put it on the line'; e2.textContent = r.data.error || 'That did not work. Try again.'; return; }
    location.href = '/a/' + r.data.id + '?new=1';
  });
}

// ---- the floor ----
async function pageFloor() {
  const box = $('#units');
  const draw = async () => {
    const r = await api('/api/agents'); if (!r.ok) { box.replaceChildren(el('div', { class: 'empty glass', text: 'The floor is not answering. Try again in a moment.' })); return; }
    const { agents, totals } = r.data;
    $('#t-agents').textContent = totals.agents; $('#t-runs').textContent = totals.runs.toLocaleString('en-US'); $('#t-income').textContent = usd(totals.income, 2); $('#t-profit').textContent = usd(totals.profit, 2);
    if (!agents.length) { box.replaceChildren(el('div', { class: 'empty glass' }, el('p', { text: 'Nothing on the line yet.' }), el('p', {}, el('a', { class: 'pill', href: '/create', text: 'Build the first agent' })))); return; }
    agents.sort((a, b) => Number(BigInt(b.stats?.profit || 0) - BigInt(a.stats?.profit || 0)) || b.runs - a.runs || b.id - a.id);
    const top = Math.max(1, ...agents.map((a) => Number(a.stats?.profit || 0)));
    box.replaceChildren(...agents.map((a, i) => {
      const heat = Number(a.stats?.profit || 0) / top; // 0 cold .. 1 white-hot
      const glow = heat > .75 ? '#FFB000' : heat > .4 ? '#FF4B1F' : heat > .1 ? '#C2185B' : '#5B1A9E';
      const card = el('a', { class: 'unit glass', href: '/a/' + a.id },
        el('div', { class: 'row', style: 'justify-content:space-between' }, el('span', { class: 'rank', text: '#' + (i + 1) + ' · agent ' + a.id }), el('span', { class: 'chip' + (a.status === 'live' ? ' hot' : ''), text: a.status === 'live' ? usd(a.price) + ' a call' : 'Off the line' })),
        el('h3', { text: a.name }), el('p', { text: a.tagline || '' }),
        a.rating?.count || a.free_sample ? el('div', { class: 'row', style: 'gap:6px' }, a.rating?.count ? el('span', { class: 'chip hot', text: stars(a.rating) }) : null, a.free_sample ? el('span', { class: 'chip', text: 'Free sample' }) : null) : null,
        el('div', { class: 'money' }, el('div', {}, el('span', { text: 'Earned' }), el('b', { text: usd(a.stats?.income) })), el('div', {}, el('span', { text: 'Profit' }), el('b', { class: 'heat', text: usd(a.stats?.profit) })), el('div', {}, el('span', { text: 'Runs' }), el('b', { text: String(a.runs) }))),
        a.stats?.lien ? el('span', { class: 'chip', text: (a.stats.lien.bps / 100) + '% of profit pledged' }) : null);
      card.style.setProperty('--heat', String(.22 + heat * .7)); card.style.setProperty('--glow', glow);
      return card;
    }));
  };
  await draw(); setInterval(() => { if (!document.hidden) draw(); }, 60_000);
}

// ---- one agent ----
async function pageAgent() {
  const id = location.pathname.split('/')[2];
  // The owner's unsaved skills (src/skills.js): rows of name, when to use it, and what it says.
  let eSkills = [], skillsTouched = false;
  const drawSkills = () => {
    const box = $('#e-skills'); if (!box) return;
    box.replaceChildren(...eSkills.map((k, i) => {
      const set = (f) => (e) => { k[f] = e.target.value; skillsTouched = true; };
      return el('div', { class: 'glass pad stack' },
        el('label', {}, el('span', { text: 'Name' }), el('input', { type: 'text', maxlength: '40', value: k.name || '', placeholder: 'earnings-brief', autocomplete: 'off', spellcheck: 'false', oninput: set('name') })),
        el('label', {}, el('span', { text: 'When to use it, in a sentence' }), el('input', { type: 'text', maxlength: '300', value: k.description || '', placeholder: 'Use when the customer sends an earnings call or asks for a brief of one.', oninput: set('description') })),
        el('label', {}, el('span', { text: 'What it says' }), (() => { const t = el('textarea', { maxlength: '8000', style: 'min-height:160px', placeholder: 'The steps, the checks and the format, as you would brief a new hire.', oninput: set('body') }); t.value = k.body || ''; return t; })()),
        el('div', { class: 'row' }, el('button', { type: 'button', class: 'pill quiet sm', text: 'Remove this skill', onclick: () => { eSkills.splice(i, 1); skillsTouched = true; drawSkills(); } })));
    }));
    const add = $('#e-addskill'); if (add) add.hidden = eSkills.length >= 6;
  };
  $('#e-addskill')?.addEventListener('click', () => { eSkills.push({ name: '', description: '', body: '' }); skillsTouched = true; drawSkills(); });
  // The owner's library (src/library.js): documents the agent has, and ones just sent that the next save will add.
  let eLib = [], libTouched = false, LB = { max_docs: 12, doc_chars: 1_000_000, total_chars: 4_000_000 };
  const lnum = (n) => Number(n).toLocaleString('en-US');
  const pagesOf = (chars) => { const n = Math.max(1, Math.round(Number(chars) / 3000)); return 'about ' + lnum(n) + (n === 1 ? ' page' : ' pages'); };
  const drawLib = () => {
    const box = $('#e-library'); if (!box) return;
    box.replaceChildren(...eLib.map((d, i) => el('div', { class: 'row', style: 'justify-content:space-between;align-items:center;gap:12px' },
      el('span', { class: 'note', text: d.name + ' · ' + pagesOf(d.chars) + (d.key ? ' · added when you save' : '') }),
      el('button', { type: 'button', class: 'pill quiet sm', text: 'Remove', onclick: () => { eLib.splice(i, 1); libTouched = eDirty = true; drawLib(); } }))));
    const add = $('#e-addlib'); if (add) add.disabled = eLib.length >= LB.max_docs;
  };
  $('#e-addlib')?.addEventListener('click', () => $('#e-libpick').click());
  $('#e-libpick')?.addEventListener('change', async () => {
    const picked = [...$('#e-libpick').files], note = $('#e-libnote'), was = note.textContent, b = $('#e-addlib'); $('#e-libpick').value = '';
    let said = '';
    for (const file of picked) {
      if (eLib.length >= LB.max_docs) { said = 'A library holds at most ' + LB.max_docs + ' documents.'; break; }
      b.disabled = true; note.textContent = 'Reading ' + file.name + '…';
      try {
        const got = await (await import('/attach.js')).readFile(file, { limit: LB.doc_chars + 1 });
        if (got.kind !== 'text') throw new Error('A library takes documents, not pictures or recordings.');
        if (got.text.trim().length > LB.doc_chars) throw new Error(file.name + ' has more than ' + lnum(LB.doc_chars) + ' characters of text. Split it in two.');
        note.textContent = 'Sending ' + file.name + '…';
        const res = await fetch('/api/library', { method: 'POST', body: got.text, headers: { 'content-type': 'text/plain; charset=utf-8', 'x-file-name': encodeURIComponent((file.name || 'document').slice(0, 80)) } }).catch(() => null);
        const data = res ? await res.json().catch(() => ({})) : {};
        if (!res || !res.ok) throw new Error(data.error || 'The document could not be sent. Check your connection and try again.');
        if (eLib.some((d) => d.sha256 === data.sha256)) throw new Error(data.name + ' is already in the library.');
        eLib.push({ key: data.key, name: data.name, sha256: data.sha256, chars: data.chars, passages: data.passages }); libTouched = eDirty = true;
      } catch (x) { said = (x && x.message) || 'That file could not be read.'; }
    }
    note.textContent = was; drawLib();
    const e = $('#eerr'); if (e) { e.className = said ? 'err' : 'ok'; e.textContent = said || (libTouched ? 'Press Save changes to add the new documents to the agent.' : ''); }
  });
  const cfg = await config();
  if (cfg.library) LB = cfg.library;
  const tx = (h) => el('a', { href: cfg.explorer + '/tx/' + h, target: '_blank', rel: 'noopener', text: short(h) });
  const addr = (a) => el('a', { href: cfg.explorer + '/address/' + a, target: '_blank', rel: 'noopener', text: a });
  let A;
  // The owner's unsaved profile changes. pPhoto: undefined keeps the picture, null removes it, text is a new one (base64 JPEG).
  let pPhoto, pDirty = false, ownerAsked = false;
  const botFace = () => window.zlAvatar(A.id);
  const psay = (t, cls = 'err') => { const e = $('#perr'); e.className = cls; e.textContent = t; };
  // The owner's unsaved changes to what the agent does: the model and tools picked, and whether anything was touched.
  let eModel, eTools = new Set(), eDirty = false;
  // Its connections to outside tool servers, as rows of the form: a name, an address, the fingerprint of a saved key
  // (`key`) or a key just typed (`secret`), and the tools found when it was last saved. cDirty: a row was touched.
  let eConns = [], cDirty = false;
  const MAX_CONNS = 3;
  function drawConns() {
    const box = $('#e-conns'); if (!box) return;
    box.replaceChildren(...eConns.map((c, i) => {
      const field = (label, props, set) => { const inp = el('input', props); inp.addEventListener('input', () => { set(inp.value); eDirty = cDirty = true; }); return el('label', {}, el('span', { text: label }), inp); };
      return el('div', { class: 'stack', style: 'gap:8px;padding:12px;border:1px solid var(--line);border-radius:14px' },
        field('Name', { type: 'text', maxlength: '30', placeholder: 'Orders', value: c.name, autocomplete: 'off' }, (v) => { c.name = v; }),
        // A saved key only ever goes to the address it was saved for, so a new address needs the key again.
        field('Address', { type: 'text', maxlength: '300', placeholder: 'https://…/mcp', value: c.url, autocomplete: 'off', spellcheck: 'false' }, (v) => { c.url = v; if (c.key) { c.key = null; c.tools = []; } }),
        field('Key', { type: 'password', maxlength: '500', placeholder: c.key ? 'A key is saved. Leave blank to keep it' : 'Only if the server needs one', value: c.secret || '', autocomplete: 'off' }, (v) => { c.secret = v; }),
        c.tools?.length ? el('p', { class: 'note', text: c.tools.length + (c.tools.length === 1 ? ' tool: ' : ' tools: ') + c.tools.map((t) => t.name).join(', ') }) : null,
        el('div', { class: 'row' }, el('button', { type: 'button', class: 'pill quiet sm', text: 'Remove', onclick: () => { eConns.splice(i, 1); eDirty = cDirty = true; drawConns(); } })));
    }));
    $('#e-addconn').hidden = eConns.length >= MAX_CONNS;
  }
  // Its paid tools (endpoints that charge per call over x402), as rows of the form. xDirty: a row was touched.
  let ePaid = [], xDirty = false;
  const MAX_PAID = 4;
  function drawPaid() {
    const box = $('#e-paid'); if (!box) return;
    $('#e-paidbox').hidden = !(A.version >= 3);
    box.replaceChildren(...ePaid.map((t, i) => {
      // Anything that changes what the endpoint is asked drops the price and payee found when it was last saved, so it is asked again.
      const field = (label, props, set) => { const inp = el('input', props); inp.addEventListener('input', () => { set(inp.value); t.price = null; t.pay_to = null; eDirty = xDirty = true; }); return el('label', {}, el('span', { text: label }), inp); };
      const method = el('select', {}, ...['GET', 'POST'].map((m) => { const o = el('option', { value: m, text: m }); if (m === t.method) o.selected = true; return o; }));
      method.addEventListener('change', () => { t.method = method.value; t.price = null; t.pay_to = null; eDirty = xDirty = true; });
      return el('div', { class: 'stack', style: 'gap:8px;padding:12px;border:1px solid var(--line);border-radius:14px' },
        field('Name', { type: 'text', maxlength: '30', placeholder: 'backtest', value: t.name, autocomplete: 'off', spellcheck: 'false' }, (v) => { t.name = v; }),
        field('What it does', { type: 'text', maxlength: '300', placeholder: 'Backtests a trading strategy on a stock and returns the results.', value: t.description }, (v) => { t.description = v; }),
        field('Address', { type: 'text', maxlength: '300', placeholder: 'https://…', value: t.url, autocomplete: 'off', spellcheck: 'false' }, (v) => { t.url = v; }),
        el('label', {}, el('span', { text: 'Method' }), method),
        field('An example call, as JSON (optional)', { type: 'text', maxlength: '600', placeholder: '{"symbol": "AAPL", "days": 90}', value: t.example, autocomplete: 'off', spellcheck: 'false' }, (v) => { t.example = v; }),
        field('Most one call may cost, in dollars', { type: 'number', step: '0.001', min: '0.001', max: '1', placeholder: '0.03', value: t.max_usd }, (v) => { t.max_usd = v; }),
        t.price ? el('p', { class: 'note', text: 'When saved it asked ' + usd(t.price) + ' a call, paid to ' + short(t.pay_to) + '.' }) : null,
        el('div', { class: 'row' }, el('button', { type: 'button', class: 'pill quiet sm', text: 'Remove', onclick: () => { ePaid.splice(i, 1); eDirty = xDirty = true; drawPaid(); } })));
    }));
    $('#e-addpaid').hidden = ePaid.length >= MAX_PAID;
  }
  const esay = (t, cls = 'err') => { const e = $('#eerr'); e.className = cls; e.textContent = t; };
  const eFit = () => { $('#e-min').textContent = 'The lowest price with this model and these tools is ' + usd(Math.max(cfg.models[eModel]?.minPrice || 0, ...[...eTools].map((t) => cfg.tool_floor?.[t] || 0))) + ' a call.'; };
  function drawRevise() {
    if (!$('#revise') || eDirty) return;
    eSkills = (A.skills || []).map((k) => ({ ...k })); skillsTouched = false; drawSkills();
    eLib = (A.library || []).map((d) => ({ ...d })); libTouched = false; drawLib();
    if ($('#e-learn')) $('#e-learn').checked = !!A.learns;
    $('#e-name').value = A.name; $('#e-hint').value = A.input_hint || ''; $('#e-instr').value = A.instructions; $('#e-price').value = (Number(A.price) / 1e6).toFixed(2); $('#e-price').max = A.version >= 3 ? '10' : '2';
    eModel = A.model_key; eTools = new Set(A.tools);
    eConns = (A.connections || []).map((c) => ({ name: c.name, url: c.url, key: c.key, secret: '', tools: c.tools })); cDirty = false; drawConns();
    ePaid = (A.paid_tools || []).map((t) => ({ name: t.name, description: t.description, url: t.url, method: t.method, example: t.example ? JSON.stringify(t.example) : '', max_usd: String(Number(t.max) / 1e6), price: t.price, pay_to: t.pay_to })); xDirty = false; drawPaid();
    $('#e-models').replaceChildren(...Object.entries(cfg.models).map(([k, m]) => {
      const b = el('button', { type: 'button', class: 'mpick' + (k === eModel ? ' on' : ''), role: 'radio', 'aria-checked': String(k === eModel) },
        el('b', { text: m.name || m.label }), el('span', { text: m.maker || '' }), el('i', { text: 'from ' + usd(m.minPrice) }));
      b.addEventListener('click', () => { eModel = k; eDirty = true; for (const o of $('#e-models').children) { o.classList.toggle('on', o === b); o.setAttribute('aria-checked', String(o === b)); } eFit(); });
      return b;
    }));
    $('#e-tools').replaceChildren(...Object.entries(cfg.tools).map(([t, text]) => {
      const b = el('button', { type: 'button', class: 'chip pick' + (eTools.has(t) ? ' on' : ''), text, 'aria-pressed': String(eTools.has(t)) });
      b.addEventListener('click', () => { eTools.has(t) ? eTools.delete(t) : eTools.add(t); eDirty = true; b.classList.toggle('on', eTools.has(t)); b.setAttribute('aria-pressed', String(eTools.has(t))); eFit(); });
      return b;
    }));
    eFit();
  }
  // Featuring: anyone may burn $LUX to put this agent at the top of the market. What it costs comes from /api/config.
  const L = cfg.lux, fbox = $('#feature');
  const lux = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
  const BURN = 'zl-burn-' + id; // a burn that was sent and not yet recorded is kept in this browser, so it is never lost or sent twice
  const pending = () => { try { return JSON.parse(localStorage.getItem(BURN) || 'null'); } catch { return null; } };
  const setPending = (v) => { try { v ? localStorage.setItem(BURN, JSON.stringify(v)) : localStorage.removeItem(BURN); } catch {} };
  let armed = 0, burning = false;
  const drawFeature = () => {
    if (!fbox) return;
    fbox.hidden = !L; if (!L) return;
    const on = !!A.featured_until && Date.parse(A.featured_until) > Date.now();
    $('#f-what').textContent = `Burn ${lux(L.featureAmount)} $LUX to put this agent at the top of the market for ${L.featureDays} ${L.featureDays === 1 ? 'day' : 'days'}.`;
    $('#f-status').textContent = on ? 'Featured until ' + new Date(A.featured_until).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC' : 'Not featured';
    $('#f-burned').textContent = lux(A.lux_burned || 0) + ' $LUX';
    if (burning) return;
    const b = $('#f-go'), held = pending();
    b.textContent = held ? 'Finish featuring' : armed ? `Confirm: burn ${lux(L.featureAmount)} $LUX` : `Burn ${lux(L.featureAmount)} $LUX`;
    b.disabled = !held && (A.status !== 'live' || !L.open); $('#f-no').hidden = !armed || !!held;
    $('#f-closed').hidden = !!L.open; $('#f-paste').hidden = !L.open;
  };
  // `fresh` skips the browser's short-lived copy, for straight after the owner saved something.
  const load = async (fresh) => {
    const r = await api('/api/agents/' + id, null, {}, fresh === true ? { cache: 'reload' } : {});
    if (!r.ok) { $('main').replaceChildren(el('div', { class: 'empty glass', text: 'No agent with that number.' })); return false; }
    A = r.data.agent; const s = A.stats || {};
    document.title = A.name + ' · Zero Lux';
    $('#name').textContent = A.name; $('#tag').textContent = A.tagline || A.job;
    $('#chips').replaceChildren(el('span', { class: 'chip hot', text: usd(A.price) + ' a call in USDG' }), el('span', { class: 'chip', text: A.model + ' model' }), ...(A.harness ? [el('span', { class: 'chip', text: 'New harness' })] : []), ...((A.library || []).length ? [el('span', { class: 'chip', text: 'Answers from ' + (A.library.length === 1 ? 'its owner\'s document' : A.library.length + ' of its owner\'s documents') })] : []), ...(A.guard ? [el('a', { class: 'chip', href: '/guard/' + A.guard.address, text: 'Quantum-safe owner' })] : []), ...(A.learns ? [el('span', { class: 'chip', text: (A.own_skills || []).length ? 'Has written ' + A.own_skills.length + (A.own_skills.length === 1 ? ' skill' : ' skills') + ' for itself' : 'Learns from its runs' })] : []), ...(A.test_score && A.test_score.checked ? [el('span', { class: 'chip', text: 'Passes ' + A.test_score.passed + ' of ' + A.test_score.of + ' of its tests' })] : []), ...(A.fee_discount ? [el('span', { class: 'chip', text: 'Fee ' + A.fee_bps / 100 + '% · built with $LUX locked' })] : []), ...(A.price_fee_bps ? [el('span', { class: 'chip', text: A.price_fee_bps / 100 + '% of price to Zero Lux' })] : []), ...A.tools.map((t) => el('span', { class: 'chip', text: cfg.tools[t] })), ...(A.identity ? [el('span', { class: 'chip', text: 'ERC-8004 #' + A.identity })] : []), ...(A.connections || []).map((c) => el('span', { class: 'chip', text: 'Own tools: ' + c.name + ' · ' + c.tools.length })), ...(A.revision > 1 ? [el('span', { class: 'chip', text: 'Version ' + A.revision })] : []), ...(A.status !== 'live' ? [el('span', { class: 'chip', text: 'Off the line' })] : []));
    if (A.rating?.count) $('#chips').prepend(el('span', { class: 'chip hot', text: stars(A.rating) + (A.rating.count === 1 ? ' review' : ' reviews') }));
    if (A.free_sample) $('#chips').append(el('span', { class: 'chip', text: 'Free sample' }));
    if (A.verified_only) $('#chips').append(el('span', { class: 'chip hot', text: 'Verified agents only' }));
    if ($('#vo-note')) $('#vo-note').hidden = !A.verified_only;
    if ($('#voform') && !$('#voform').dataset.touched) $('#vo-on').checked = !!A.verified_only;
    const RV = r.data.reviews || [];
    if ($('#reviews')) { $('#reviews').hidden = !RV.length; $('#rv-list').replaceChildren(...RV.map((x) => el('div', { class: 'rv' }, el('div', { class: 'row', style: 'gap:10px' }, el('b', { class: 'rv-s', text: '★'.repeat(x.stars) + '☆'.repeat(5 - x.stars) }), el('span', { class: 'note', text: x.created_at.slice(0, 10) }), el('a', { class: 'note', href: '/r/' + x.run, target: '_blank', rel: 'noopener', text: 'Receipt' })), x.text ? el('p', { text: x.text }) : null))); }
    if ($('#sm-state')) { const S = A.sample; $('#sm-state').textContent = S?.on ? `On: ${S.used_today} of ${S.per_day} used today.` + (S.funded ? '' : ' Paused: the credit that pays for samples does not cover a run. Add credit by card, then save again.') : 'Off.'; if (!$('#sampleform').dataset.touched) { $('#sm-on').checked = !!S?.on; if (S) $('#sm-day').value = S.per_day; } }
    $('#l-income').textContent = usd(s.income); $('#l-cost').textContent = usd(s.charged); $('#l-profit').textContent = usd(s.profit); $('#l-runs').textContent = A.runs;
    const who = A.customers; if (who) $('#l-who').textContent = who.payers ? `${who.outside_payers} outside ${who.outside_payers === 1 ? 'customer has' : 'customers have'} paid ${usd(who.from_outside)}${who.top_outside_share != null ? `, the largest of them ${who.top_outside_share}% of that` : ''}. ${usd(who.from_insiders)} came from the owner, a pledge holder or Zero Lux's own test wallet.` : 'No one has paid this agent yet.';
    // A version 3 wallet counts outside income itself, on chain, net of refunds: show the contract's own figures.
    if (A.version >= 3 && s.externalIncome != null) $('#l-who').textContent = BigInt(s.externalIncome) + BigInt(s.insiderIncome) > 0n ? `On chain, this wallet counts ${usd(s.externalIncome)} from ${s.payerCount} outside ${s.payerCount === 1 ? 'customer' : 'customers'}${BigInt(s.externalIncome) > 0n ? `, the largest of them ${Math.round((Number(s.topPayerPaid) / Number(s.externalIncome)) * 100)}% of that` : ''}, and ${usd(s.insiderIncome)} from its owner, a pledge holder or their other wallets. ${usd(s.totalRefunded)} has been refunded to customers.` : `No one has paid this agent yet.${BigInt(s.totalRefunded || 0) > 0n ? ` ${usd(s.totalRefunded)} has been refunded to customers.` : ''}`;
    $('#wallet').replaceChildren(addr(A.wallet)); $('#owner').replaceChildren(addr(A.owner), el('br'), el('a', { href: '/s/' + A.owner.toLowerCase(), text: 'Everything this builder sells' }));
    $('#input').placeholder = A.input_hint || 'What should it work on?'; $('#pay').textContent = 'Pay ' + usd(A.price) + ' and run'; $('#pay').disabled = A.status !== 'live';
    $('#instr').textContent = A.instructions;
    // What it has learned: lessons it wrote for itself after its own runs, when its owner has learning on.
    const learnt = A.lessons || [];
    // Answers its buyers chose to publish (src/proofs.js).
    if ($('#proofsbox')) api('/api/proofs?agent=' + id).then((p) => { const list = (p.ok && p.data.proofs) || []; $('#proofsbox').hidden = !list.length; $('#proofs-list').replaceChildren(...list.map((x) => el('a', { class: 'trow', href: x.url }, el('span', { class: 'lbl', text: new Date(x.published_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) }), el('p', { text: x.head + (x.head.length >= 120 ? '…' : '') })))); }).catch(() => {});
    // Its own tests (src/tests.js): what its owner says a good answer must contain, and how it last did on each.
    const T = A.tests || [], sc = A.test_score;
    if ($('#testsbox')) {
      $('#testsbox').hidden = !T.length;
      if (T.length) {
        $('#tests-sum').textContent = sc.checked ? `Passes ${sc.passed} of ${sc.of} of the tests its owner set. Each verdict comes from a real paid run on the version that is live now.` : `Its owner has set ${sc.of} ${sc.of === 1 ? 'test' : 'tests'}. None has been run on the version that is live now.`;
        $('#tests-list').replaceChildren(...T.map((t) => {
          const r = t.result, state = !r ? ['Not run yet', 'none'] : !r.current ? [(r.pass ? 'Passed' : 'Failed') + ' on an earlier version', 'old'] : r.pass ? ['Passed', 'pass'] : ['Failed', 'fail'];
          const go = el('button', { class: 'pill quiet sm', type: 'button', text: 'Run this test · ' + usd(A.price) }); go.addEventListener('click', () => window.zlRunTest(t));
          return el('div', { class: 'trow' },
            el('div', { class: 'row', style: 'gap:10px;justify-content:space-between' }, el('span', { class: 'lbl', text: 'Test ' + t.n }), el('span', { class: 'tv ' + state[1], text: state[0] })),
            el('p', { text: t.ask.length > 260 ? t.ask.slice(0, 260) + '…' : t.ask }),
            el('p', { class: 'note', text: 'A good answer must contain: ' + t.expect }),
            r ? el('p', { class: 'note' }, r.why ? r.why + ' ' : '', el('a', { class: 'u', href: '/r/' + r.run, target: '_blank', rel: 'noopener', text: 'The run it came from' })) : '',
            el('div', { class: 'row' }, go));
        }));
      }
    }
    // Its owner can take any one of them away, with a signed message. Anyone may press; only the owner's signature counts.
    const forget = async (l, row, b, kind = 'lessons') => {
      b.disabled = true;
      try {
        const from = await connect();
        if (from.toLowerCase() !== ownerKey(A)) throw new Error('Only the wallet that owns this agent (' + short(A.owner) + ') can remove ' + (kind === 'lessons' ? 'a lesson' : 'a skill') + '.');
        const path = '/api/agents/' + id + '/' + kind + '/' + l.id + '/forget', first = await api(path, { prepare: true });
        if (!first.ok) throw new Error(first.data.error || 'That did not go through. Try again.');
        const asHex = '0x' + [...new TextEncoder().encode(first.data.message)].map((v) => v.toString(16).padStart(2, '0')).join('');
        const signature = await eth().request({ method: 'personal_sign', params: [asHex, from] });
        const r = await api(path, { time: first.data.time, signature });
        if (!r.ok) throw new Error(r.data.error || 'That did not go through. Try again.');
        row.remove();
      } catch (x) { b.disabled = false; b.textContent = 'Remove'; row.querySelector('.lerr')?.remove(); row.append(el('span', { class: 'err lerr', text: ' ' + explain(x) })); }
    };
    const lessonRow = (l) => { const b = el('button', { class: 'lforget', type: 'button', text: 'Remove', title: 'The owner can remove a lesson' }), row = el('p', { class: 'note lesson' }, '· ' + l.text + ' ', l.id ? b : ''); b.addEventListener('click', () => forget(l, row, b)); return row; };
    $('#lessons-view')?.replaceChildren(...(A.learns ? [el('p', { class: 'lbl', text: 'Lessons it wrote for itself from its own runs' }), ...(learnt.length ? learnt.map(lessonRow) : [el('p', { class: 'note', text: 'None yet. It writes one when a run teaches it something.' })])] : []));
    // The harness, for its owner: what this agent could still switch on, in one signed change (the same one the edit form makes).
    if ($('#upbox') && A.upgrade && A.status !== 'retired') {
      const U = A.upgrade, parts = [U.browse ? 'open pages in a real browser and look at them, for charts and pages a plain read cannot see' : '', U.code ? 'write programs that use its own tools, so a job with many lookups is done in one step' : '', U.learn ? 'learn from its runs: keep lessons, and write itself skills it reuses' : ''].filter(Boolean);
      $('#up-what').textContent = 'This agent can do more. Upgrading lets it ' + parts.join(', and ') + '.';
      $('#up-cost').textContent = 'What it costs, from each run\'s own budget: ' + [U.browse ? 'a twentieth of a cent for each page opened in the browser, and a little more when it looks at one' : '', U.code ? 'about a fifth of a cent for each program it runs' : '', U.learn ? 'one look back after a run' + (U.smart ? ', which on this model is a few cents and comes out of your profit on that run' : ', a fraction of a cent on this model') : ''].filter(Boolean).join('; ') + '. Lessons and skills are public on this page, and you can remove any of them. To change it back, use Edit below.';
      const mineToo = () => { try { eth()?.request({ method: 'eth_accounts' }).then((got) => { if ((got || []).some((w) => String(w).toLowerCase() === ownerKey(A)) || location.hash === '#upgrade') $('#upbox').hidden = false; }).catch(() => {}); } catch {} if (location.hash === '#upgrade') $('#upbox').hidden = false; };
      mineToo();
      $('#up-go').onclick = async () => {
        const b = $('#up-go'), say = (t, cls = 'err') => { $('#up-err').className = cls; $('#up-err').textContent = t; };
        b.disabled = true;
        try {
          const from = await connect();
          if (from.toLowerCase() !== ownerKey(A)) throw new Error('Connect the wallet that owns this agent (' + short(A.owner) + ').');
          const more = [...(U.browse ? ['browse'] : []), ...(U.code ? ['run_code'] : [])], want = { ...(more.length ? { tools: [...A.tools, ...more] } : {}), ...(U.learn ? { learn: true } : {}) }, path = '/api/agents/' + id + '/spec';
          const first = await api(path, { prepare: true, ...want });
          if (!first.ok) throw new Error(first.data.error || 'That did not go through. Try again.');
          const asHex = '0x' + [...new TextEncoder().encode(first.data.message)].map((v) => v.toString(16).padStart(2, '0')).join('');
          const signature = await eth().request({ method: 'personal_sign', params: [asHex, from] });
          const r = await api(path, { ...want, revision: first.data.revision, time: first.data.time, signature });
          if (!r.ok) throw new Error(r.data.error || 'That did not go through. Try again.');
          say('Upgraded. This agent now runs on the new harness.', 'ok'); b.remove(); setTimeout(() => location.reload(), 1500);
        } catch (x) { b.disabled = false; say(explain(x)); }
      };
    }
    // Skills it wrote for itself (src/ownskills.js): whole methods kept from its own runs, each open to read.
    const wrote = A.own_skills || [];
    const ownRow = (k) => {
      const b = el('button', { class: 'lforget', type: 'button', text: 'Remove', title: 'The owner can remove a skill' });
      const row = el('details', {}, el('summary', { class: 'note', text: k.name + ': ' + k.description }),
        el('p', { class: 'note', style: 'margin-top:8px' }, 'Opened ' + k.uses + (k.uses === 1 ? ' time' : ' times') + (k.version > 1 ? ' · improved ' + (k.version - 1) + (k.version === 2 ? ' time' : ' times') : '') + ' · ', k.run ? el('a', { class: 'u', href: '/r/' + k.run, target: '_blank', rel: 'noopener', text: 'the run it came from' }) : '', ' ', b),
        el('pre', { style: 'margin-top:8px;max-height:260px;overflow:auto', text: k.body || '' }));
      b.addEventListener('click', () => forget(k, row, b, 'own-skills')); return row;
    };
    $('#own-view')?.replaceChildren(...(A.learns ? [el('p', { class: 'lbl', text: 'Skills it wrote for itself from its own runs' }), ...(wrote.length ? wrote.map(ownRow) : [el('p', { class: 'note', text: 'None yet. It writes one after a job that took real work, and improves it when it uses it again.' })])] : []));
    // Its skills: what each is for, and what it says when opened.
    $('#skills-view').replaceChildren(...((A.skills || []).length ? [el('p', { class: 'lbl', text: 'Skills it opens when a job calls for them' }), ...A.skills.map((k) => el('details', {}, el('summary', { class: 'note', text: k.name + ': ' + k.description }), el('pre', { style: 'margin-top:8px;max-height:260px;overflow:auto', text: k.body || '' })))] : []));
    // Its library: the documents it answers from. Their text is not shown here.
    $('#library-view')?.replaceChildren(...((A.library || []).length ? [el('p', { class: 'lbl', text: 'Documents it answers from' }), ...A.library.map((d) => el('p', { class: 'note', title: 'SHA-256 of its text: ' + d.sha256, text: d.name + ' · ' + pagesOf(d.chars) }))] : []));
    if ($('#copy-go')) { $('#copy-go').hidden = $('#copy-note').hidden = !A.copyable; $('#copy-go').href = '/create?from=' + id; }
    if ($('#copyform') && !$('#copyform').dataset.touched) $('#cp-on').checked = A.copy_allowed !== false;
    // Its owner can change what it does. Say which version this is, and link every version it has had.
    const rv = $('#rev'); if (rv) rv.replaceChildren(A.revision > 1 ? `Version ${A.revision}${A.revised_at ? ', saved ' + new Date(A.revised_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC' : ''} by its owner. ` : 'Version 1: as it was built. Its owner can change it, and each change is a new version. ', el('a', { href: A.revisions, target: '_blank', rel: 'noopener', text: 'Every version' }));
    // Selling it elsewhere: the button as a visitor to another site would see it, the code to paste, and the same from JavaScript.
    const tagCode = `<script src="https://zerolux.fun/embed.js" data-agent="${A.id}"></` + 'script>';
    if ($('#embed')) {
      $('#embed').textContent = tagCode;
      $('#jsuse').textContent = `import { run, fromProvider } from 'https://zerolux.fun/zerolux.js';\n\nconst { output } = await run(${A.id}, 'your request', {\n  signer: fromProvider(window.ethereum),\n});`;
      const live = $('#embed-live'); if (!live.dataset.on && window.ZeroLux) { live.dataset.on = '1'; window.ZeroLux.mount(live, { agent: A.id }); }
      $('#embed-copy').onclick = async () => { try { await navigator.clipboard.writeText(tagCode); $('#embed-copy').textContent = 'Copied'; } catch { $('#embed-copy').textContent = 'Select the code and copy it'; } setTimeout(() => { $('#embed-copy').textContent = 'Copy the code'; }, 2000); };
    }
    $('#curl').textContent = `curl -X POST https://zerolux.fun/a/${A.id}/run \\\n  -H 'content-type: application/json' \\\n  -d '{"input": "..."}'\n# answers 402 with the USDG payment to sign; see https://zerolux.fun/skill.md`;
    const lien = s.lien, lb = $('#lien');
    lb.replaceChildren(lien
      ? el('p', {}, `${lien.bps / 100}% of this agent's profit is pledged to `, addr(lien.payee), `. Paid so far ${usd(lien.paid)}${lien.cap !== '0' ? ' of ' + usd(lien.cap) : ', with no cap'}; ${usd(lien.unpaid)} waiting to be sent. `, el('button', { class: 'pill quiet sm', id: 'settle', text: 'Send it now' }))
      : el('p', { class: 'note', text: 'No share of this agent\'s profit is pledged. Its owner keeps all of it.' }));
    $('#settle')?.addEventListener('click', () => act('settleLien', ''));
    $('#recent').replaceChildren(...(r.data.recent.length ? r.data.recent.map((x) => el('tr', {}, el('td', { text: x.created_at.slice(0, 16).replace('T', ' ') }), el('td', { class: 'mono', text: short(x.payer) }), el('td', { text: usd(x.paid) }), el('td', { text: x.cost == null ? '' : usd(Math.round(x.cost * (1 + cfg.markupBps / 1e4))) }), el('td', {}, tx(x.pay_tx)), el('td', {}, el('a', { href: '/r/' + x.id, text: 'open', target: '_blank', rel: 'noopener' })))) : [el('tr', {}, el('td', { colspan: '6', class: 'note', text: 'No paid runs yet.' }))]));
    $('#o-avail').textContent = usd(s.withdrawable); $('#o-held').textContent = lien ? usd(BigInt(s.balance || 0) - BigInt(s.withdrawable || 0)) : usd(0);
    $('#pause').textContent = s.paused ? 'Resume runs' : 'Pause runs'; $('#pause').dataset.next = s.paused ? '0' : '1';
    $('#lienform').hidden = !!lien; $('#endlien').hidden = !lien;
    // Version 2 and 3 wallets can be named in the identity registry as the wallet this agent is paid at.
    const nm = $('#nameit'); if (nm) { nm.hidden = !(A.version >= 2 && A.identity && !s.named); $('#named').hidden = !s.named; }
    drawHire(); drawFeature(); drawProfile(); drawRevise();
    return true;
  };
  // Version 3: which other agents this one may hire during a run. The list lives on the wallet contract and only its owner can change it.
  const listed = () => A.can_hire_agents || [];
  const drawHire = () => {
    // What a customer should know before paying: this agent may pay other agents out of the job. Names are set as text, never as markup.
    let t = $('#hire-terms'); if (!t && $('#hire')) { t = el('p', { class: 'note', id: 'hire-terms' }); $('#hire').append(t); }
    if (t) { t.hidden = !listed().length; t.textContent = listed().length ? 'During a run this agent may pay up to half of the job\'s budget to ' + listed().map((x) => `agent ${x.agent_id} "${x.name}"`).join(', ') + '. Money paid to a hired agent that delivered is not refunded, even if the job itself fails.' : ''; }
    // The same for outside tool servers its owner connected: a customer is told before paying where parts of a request may go.
    let ct = $('#conn-terms'); if (!ct && $('#hire')) { ct = el('p', { class: 'note', id: 'conn-terms' }); $('#hire').append(ct); }
    const cs = A.connections || [];
    if (ct) { ct.hidden = !cs.length; ct.textContent = cs.length ? 'During a run this agent may send parts of your request to outside tool servers its owner connected: ' + cs.map((c) => `${c.name} (${c.host}: ${c.tools.map((t) => t.name).join(', ')})`).join('; ') + '. Zero Lux does not run them.' : ''; }
    // And for paid tools: where parts of a request may go, and that the run pays them out of its own budget.
    let pt = $('#paid-terms'); if (!pt && $('#hire')) { pt = el('p', { class: 'note', id: 'paid-terms' }); $('#hire').append(pt); }
    const ps = A.version >= 3 ? A.paid_tools || [] : [];
    if (pt) { pt.hidden = !ps.length; pt.textContent = ps.length ? 'During a run this agent may send parts of your request to paid tools its owner chose, and pay them out of the run\'s budget: ' + ps.map((t) => `${t.name} (${t.host}, up to ${usd(t.max)} a call)`).join('; ') + '. You pay the price shown and nothing more. Zero Lux does not run them.' : ''; }
    const l = $('#ch-list'); if (!l) return;
    l.replaceChildren(...(listed().length ? listed().map((x) => el('span', { style: 'display:block', text: `Agent ${x.agent_id} "${x.name}" · ${usd(x.price)} a call · wallet ${x.wallet}` })) : ['This agent cannot hire any other unit yet.']));
  };
  if (!(await load())) return;
  if (A.version >= 3 && $('#oerr')) {
    $('#oerr').before(el('form', { class: 'stack', id: 'canhire' },
      el('p', { class: 'lbl', text: 'Units this one can hire during a run' }), el('p', { class: 'note', id: 'ch-list' }),
      el('label', {}, el('span', { text: 'Unit number' }), el('input', { id: 'ch-id', type: 'number', min: '0', step: '1', autocomplete: 'off' })),
      el('p', { class: 'note', text: 'Up to two hires a run, out of at most half of the run\'s budget. Customers are shown this list before they pay, so an agent you add starts being hired about 15 minutes later.' }), el('p', { class: 'note', id: 'ch-check' }),
      el('button', { class: 'pill quiet sm', id: 'ch-add', text: 'Allow it to hire this agent' }), el('button', { class: 'pill quiet sm', id: 'ch-del', type: 'button', text: 'Stop it hiring this agent' })));
    drawHire();
    // Two presses: the first shows exactly which agent this is and what allowing it means, the second sends it from the owner's wallet.
    let ready = null;
    const reset = () => { ready = null; $('#ch-check').textContent = ''; $('#ch-add').textContent = 'Allow it to hire this agent'; $('#ch-del').textContent = 'Stop it hiring this agent'; };
    $('#ch-id').addEventListener('input', reset);
    const setHire = async (allowed) => {
      try {
        const n = $('#ch-id').value.trim(); if (!/^\d{1,9}$/.test(n)) throw new Error('Enter an agent number.');
        if (Number(n) === A.id) throw new Error('An agent cannot hire itself.');
        if (ready && ready.n === n && ready.allowed === allowed) { const w = ready.wallet; reset(); return act('setPayable', word(w) + uintWord(allowed ? 1 : 0)); }
        const r = await api('/api/agents/' + n); if (!r.ok) throw new Error('No agent with that number.');
        const T = r.data.agent;
        if (allowed && !(T.version >= 3 && T.version === A.version)) throw new Error('An agent can only hire agents on its own wallet version (' + A.version + ').');
        reset(); ready = { n, allowed, wallet: T.wallet };
        $('#ch-check').textContent = `Agent ${T.id} "${T.name}" · ${usd(T.price)} a call · wallet ${T.wallet}. ` + (allowed ? 'If you allow this, your agent will be able to pay that agent out of customers\' jobs, up to half of a job\'s budget, and that money is not refunded to the customer when that agent delivers. Press again to confirm.' : 'Your agent will no longer be able to pay that agent. Press again to confirm.');
        $(allowed ? '#ch-add' : '#ch-del').textContent = 'Confirm';
        oerr('');
      } catch (x) { oerr(explain(x)); }
    };
    $('#canhire').addEventListener('submit', (e) => { e.preventDefault(); setHire(true); });
    $('#ch-del').addEventListener('click', () => setHire(false));
  }
  if (new URLSearchParams(location.search).has('new')) $('#fresh').hidden = false;

  // hire it
  const say = (t, cls = 'err') => { const e = $('#runerr'); e.className = cls; e.textContent = t; };
  // A signed payment is kept in this tab until its run has a final answer, so a reload cannot lose a paid run.
  const KEEP = 'zl-ticket-' + id;
  const keep = (v) => { try { v ? sessionStorage.setItem(KEEP, JSON.stringify(v)) : sessionStorage.removeItem(KEEP); } catch {} };
  const kept = () => { try { return JSON.parse(sessionStorage.getItem(KEEP) || 'null'); } catch { return null; } };
  // Follow-ups: the answer on screen can be replied to. The code that came with it is kept in this tab, and the next
  // request to this agent carries it, so the agent is shown the earlier exchange before the new request.
  const FKEY = 'zl-follow-' + id;
  const thread = () => { try { const t = JSON.parse(sessionStorage.getItem(FKEY) || 'null'); return t && Date.parse(t.until) > Date.now() ? t : null; } catch { return null; } };
  // A test run (src/tests.js): the next request is one of the agent's own tests, sent word for word. It is never a reply.
  let pendingTest = null;
  const followBody = () => { if (pendingTest) return { test: pendingTest }; const t = thread(); return t ? { after: t.after, follow: t.follow } : {}; };
  const payText = () => 'Pay ' + usd(A.price) + (pendingTest ? ' and run test ' + pendingTest : thread() ? ' and reply' : ' and run');
  const drawFollow = () => { const t = pendingTest ? null : thread(); if ($('#followbar')) $('#followbar').hidden = !t; $('#input').placeholder = t ? 'Reply to the answer: ask for a change, or for the next thing.' : (A.input_hint || 'What should it work on?'); if (!$('#pay').disabled) $('#pay').textContent = payText(); };
  // After an answer: remember that it can be replied to, and clear the box for the reply.
  // How the answer was made (src/trail.js): the steps the agent took, under its answer.
  const drawWork = (d) => {
    const box = $('#worked'); if (!box) return;
    const w = d && d.work; box.hidden = !w;
    if (w) box.replaceChildren(el('p', { class: 'lbl', text: 'How it worked' + (w.seconds ? ' · ' + w.seconds + ' seconds' : '') }), el('ol', {}, ...w.steps.map((t) => el('li', { text: t }))), d.run ? el('a', { class: 'u note', href: '/r/' + d.run, target: '_blank', rel: 'noopener', text: 'This run\'s page: how it worked and its receipt' }) : '');
  };
  const setThread = (d) => { drawWork(d); try { d && d.follow ? sessionStorage.setItem(FKEY, JSON.stringify({ after: d.run, follow: d.follow.token, until: d.follow.until })) : sessionStorage.removeItem(FKEY); } catch {} if (d && d.follow) $('#input').value = ''; if (d && pendingTest) { pendingTest = null; if (d.test) $('#receipt').append(' · Test ' + d.test.n + (d.test.pass ? ' passed' : ' failed') + (d.test.why ? ': ' + d.test.why : '')); else $('#receipt').append(' · The answer could not be graded this time. Run the test again.'); } drawFollow(); };
  // Pressing "Run this test" puts the test's request in the box; the pay button then sends it as that test.
  window.zlRunTest = (t) => { pendingTest = t.n; $('#input').value = t.ask; drawFollow(); $('#hire').scrollIntoView({ behavior: 'smooth', block: 'center' }); say('Test ' + t.n + ' is ready. It is an ordinary paid run: press the pay button to run it.', 'ok'); };
  $('#input').addEventListener('input', () => { if (pendingTest && !$('#input').value.trim()) { pendingTest = null; drawFollow(); say(''); } });
  if ($('#follow-new')) $('#follow-new').addEventListener('click', () => { setThread(null); $('#input').focus(); });
  // Publishing the answer on screen as a public proof page (src/proofs.js). The follow-up code is the right to do it.
  if ($('#publish-go')) $('#publish-go').addEventListener('click', async () => {
    const t = thread(), b = $('#publish-go'), err = $('#publish-err'); if (!t) return; b.disabled = true; err.textContent = '';
    const r = await api('/api/runs/' + t.after + '/publish', { token: t.follow });
    if (r.ok) { const a = $('#publish-link'); a.href = r.data.url; a.textContent = 'Open the public page'; a.target = '_blank'; a.hidden = false; b.textContent = 'Published'; }
    else { err.textContent = r.data.error || 'That did not go through. Try again.'; b.disabled = false; }
  });
  // While a run is in flight, its steps are shown as they happen (GET /api/runs/progress), in the box the finished trail takes over.
  const watch = (ticket) => {
    let a; try { a = JSON.parse(atob(ticket)).payload.authorization; } catch { return () => {}; }
    const box = $('#worked'); if (!box) return () => {};
    let on = true;
    const draw = (p) => { if (!on) return; box.hidden = false; box.classList.add('live'); box.replaceChildren(el('p', { class: 'lbl', text: 'Working' + (p.seconds ? ' · ' + p.seconds + ' seconds' : '') }), el('ol', {}, ...p.steps.map((t) => el('li', { text: t })), el('li', { class: 'now', text: p.now + '…' }))); };
    draw({ steps: [], now: 'Sending your request', seconds: 0 });
    (async () => { while (on) { await new Promise((s) => setTimeout(s, 1500)); if (!on) break; try { const r = await fetch('/api/runs/progress?from=' + a.from + '&nonce=' + a.nonce); if (r.ok) { const p = await r.json(); if (p.state === 'working' || p.state === 'waiting') draw(p); } } catch {} } })();
    return () => { on = false; box.classList.remove('live'); };
  };
  async function collect(ticket, input, f = {}) {
    let r; const stop = watch(ticket);
    try {
    for (let tries = 0; tries < 60; tries++) { // each try waits on the run for up to 85 seconds, so this outlasts the longest heavy run
      r = await api(`/a/${id}/run`, { input, ...f }, { 'x-payment': ticket });
      if (r.ok || !r.data.again) break;
      await new Promise((s) => setTimeout(s, 5000));
    }
    } finally { stop(); if (!r || !r.ok) { const box = $('#worked'); if (box) box.hidden = true; } }
    // What happens to a payment nobody collects depends on the wallet version: a version 3 wallet sends it back, older ones keep it.
    if (r.data.again) throw new Error('This is taking longer than it should. Your payment is safe: press the button again to pick the run up, within 15 minutes.' + (A.version >= 3 ? ' After that it is returned to your wallet, less what the attempts cost and the network charge' + (A.can_hire_agents?.length ? ', and less anything it paid an agent it hired.' : '.') : ''));
    // The ticket is only let go on a result or an answer that says this payment is finished.
    if (!r.ok && !r.data.final) throw new Error((r.data.error || 'Something went wrong.') + ' Your payment is kept: press the button again to pick the run up.');
    keep(null);
    if (!r.ok) throw new Error(r.data.error || 'The run failed.');
    $('#out').hidden = false; $('#out').replaceChildren(...(await answer(r.data.output)), keepRow(r.data.output, $('#out')));
    $('#rate').replaceChildren(...(await rate(r.data)));
    $('#receipt').replaceChildren('Paid ' + usd(r.data.paid) + ' · ', tx(r.data.tx)); say(''); setThread(r.data);
    setTimeout(load, 9000);
  }
  drawFollow();
  const waiting = kept();
  if (waiting && Date.now() - waiting.at < 40 * 60_000) { $('#input').value = waiting.input.replace(MARKS, '').trim(); $('#pay').textContent = 'Pick up your paid run'; say('You have a paid run waiting from a moment ago.', 'ok'); } else keep(null);
  // ---- files: read in this browser, sent as text or a small picture, and named in the request by a line each ----
  const files = [];
  const withFiles = (text) => (text ? text.slice(0, 11_800) + files.map((f) => '\n[attached file zl:' + f.id + ']').join('') : text);
  const FL = (await config()).files;
  if ($('#filebox') && FL) {
    const room = Number(A.file_chars || 0), num = (n) => n.toLocaleString('en-US');
    $('#filebox').hidden = false;
    const drawFiles = () => {
      $('#file-list').replaceChildren(...files.map((f) => el('span', { class: 'chip' }, f.name + (f.note ? ' · ' + f.note : '') + (f.kind === 'text' ? ' · ' + num(f.chars) + ' characters' : ''), el('button', { class: 'chipx', type: 'button', 'aria-label': 'Remove ' + f.name, text: '×', onclick: () => { files.splice(files.indexOf(f), 1); drawFiles(); } }))));
      const used = files.reduce((n, f) => n + (f.kind === 'image' ? FL.picture_counts_as : f.chars), 0);
      $('#file-note').textContent = !files.length ? `Up to ${FL.max} files: PDF, Word, Excel, text, CSV, pictures or recordings. A file is read in your browser; only its text, or a scaled-down picture, is sent, and it is deleted after ${FL.keep_days} days.` + (FL.audio ? ` A recording is sent to be written out by a speech model, and only that text is kept. It costs about $${FL.audio.usd_per_hour.toFixed(2)} an hour of sound, taken from the run that reads it.` : '')
        : used > room ? `These come to about ${num(used)} characters. One run of this agent reads about the first ${num(room)}, so the end will be left out.`
          : `One run of this agent reads up to about ${num(room)} characters of files. These fit.`;
      $('#file-add').disabled = files.length >= FL.max;
    };
    $('#file-add').addEventListener('click', () => $('#file-pick').click());
    $('#file-pick').addEventListener('change', async () => {
      const picked = [...$('#file-pick').files]; $('#file-pick').value = '';
      const wrong = []; // what went wrong with each file that could not be attached, said together at the end
      for (const file of picked) {
        if (files.length >= FL.max) { wrong.push(`A request carries at most ${FL.max} files.`); break; }
        $('#file-add').disabled = true; $('#file-note').textContent = 'Reading ' + file.name + '…';
        const said = (i, n) => { $('#file-note').textContent = !n ? 'Opening ' + file.name + '…' : n === 1 ? 'Listening to ' + file.name + '…' : `Listening to ${file.name}: part ${i} of ${n}…`; };
        try { const f = await (await import('/attach.js')).attach(file, { said }); files.push(f); if (f.cut) wrong.push('Only the first part of ' + f.name + ' was kept: it is very long.'); } catch (x) { wrong.push((picked.length > 1 ? file.name + ': ' : '') + ((x && x.message) || 'That file could not be read.')); }
      }
      say(wrong.join(' '), wrong.length ? undefined : 'ok');
      drawFiles();
    });
    drawFiles();
  }
  $('#hire').addEventListener('submit', async (e) => {
    e.preventDefault(); const b = $('#pay'), input = withFiles($('#input').value.trim()); if (!input) return;
    b.disabled = true; say('');
    try {
      const held = kept();
      if (held && Date.now() - held.at < 40 * 60_000) { b.replaceChildren(el('span', { class: 'spin' }), ' Working…'); await collect(held.ticket, held.input, held.f || {}); b.disabled = false; b.textContent = payText(); return; }
      const f = followBody();
      const need = await api(`/a/${id}/run`, { input, ...f });
      if (need.status !== 402) throw new Error(need.data.error || 'This agent is not taking runs right now.');
      const from = await connect(); const sign = need.data.sign;
      const nonce = '0x' + [...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, '0')).join('');
      const message = { from, ...sign.message, validBefore: String(Math.floor(Date.now() / 1000) + 600), nonce };
      b.textContent = 'Confirm in your wallet…';
      const signature = await eth().request({ method: 'eth_signTypedData_v4', params: [from, JSON.stringify({ domain: sign.domain, primaryType: sign.primaryType, message, types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], ...sign.types } })] });
      b.replaceChildren(el('span', { class: 'spin' }), ' Working…');
      // One signed payment buys one run. If we are told "again", the same payment is sent again; it is never charged twice.
      const ticket = btoa(JSON.stringify({ x402Version: 1, scheme: 'exact', network: 'eip155:' + cfg.chainId, payload: { authorization: message, signature } }));
      keep({ ticket, input, f, at: Date.now() });
      await collect(ticket, input, f);
    } catch (e2) { say(explain(e2)); }
    b.disabled = false; b.textContent = payText();
  });

  // ---- one free run, where the owner offers it: the owner's credit pays, the visitor needs nothing ----
  if ($('#samplebox') && A.free_sample) {
    const KEEPS = 'zl-sample-' + id, sb = $('#sample');
    $('#samplebox').hidden = false;
    sb.addEventListener('click', async () => {
      const input = withFiles($('#input').value.trim()); if (!input) { $('#input').focus(); say('Write what the agent should work on first.'); return; }
      sb.disabled = true; say(''); sb.replaceChildren(el('span', { class: 'spin' }), ' Working…');
      let w = null; try { w = JSON.parse(sessionStorage.getItem(KEEPS) || 'null'); } catch {}
      if (!w) { w = { ticket: [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join(''), input }; try { sessionStorage.setItem(KEEPS, JSON.stringify(w)); } catch {} }
      try {
        const r = await (await ZL).sample(id, w.input, { origin: location.origin, ticket: w.ticket });
        try { sessionStorage.removeItem(KEEPS); } catch {}
        $('#out').hidden = false; $('#out').replaceChildren(...(await answer(r.output)), keepRow(r.output, $('#out'))); $('#rate').replaceChildren();
        $('#receipt').replaceChildren('Free sample, paid for by this agent\'s owner · ', tx(r.tx)); say(''); setThread(r);
        $('#samplebox').hidden = true; setTimeout(load, 9000);
      } catch (x) {
        if (x?.final !== false) { try { sessionStorage.removeItem(KEEPS); } catch {} }
        say(explain(x)); if (x?.sample) $('#samplebox').hidden = true;
      }
      sb.disabled = false; sb.textContent = 'Try it once free';
    });
  }

  // ---- the owner takes work only from verified agents, or from anyone, with a signed message ----
  if ($('#voform')) {
    const vsay = (t, cls = 'err') => { const e = $('#voerr'); e.className = cls; e.textContent = t; };
    $('#voform').addEventListener('input', () => { $('#voform').dataset.touched = '1'; });
    $('#voform').addEventListener('submit', async (e) => {
      e.preventDefault(); const b = $('#vo-save'); b.disabled = true; vsay('');
      try {
        const from = await connect();
        if (from.toLowerCase() !== ownerKey(A)) throw new Error('Connect the wallet that owns this agent (' + short(A.owner) + ').');
        const path = '/api/agents/' + id + '/verified', want = { required: $('#vo-on').checked };
        const first = await api(path, { prepare: true, ...want });
        if (!first.ok) throw new Error(first.data.error || 'That did not go through. Try again.');
        const asHex = '0x' + [...new TextEncoder().encode(first.data.message)].map((v) => v.toString(16).padStart(2, '0')).join('');
        b.replaceChildren(el('span', { class: 'spin' }), ' Sign in your wallet…');
        const signature = await eth().request({ method: 'personal_sign', params: [asHex, from] });
        const r = await api(path, { ...want, time: first.data.time, signature });
        if (!r.ok) throw new Error(r.data.error || 'That did not go through. Try again.');
        delete $('#voform').dataset.touched; await load(true);
        vsay(r.data.required ? 'Saved. This agent now takes work only from verified agents.' : 'Saved. Anyone can hire this agent.', 'ok');
      } catch (x) { vsay(explain(x)); }
      b.disabled = false; b.textContent = 'Save';
    });
  }

  // ---- the owner lets, or stops, others starting a new agent from this one, with a signed message ----
  if ($('#copyform')) {
    const csay = (t, cls = 'err') => { const e = $('#cperr'); e.className = cls; e.textContent = t; };
    $('#copyform').addEventListener('input', () => { $('#copyform').dataset.touched = '1'; });
    $('#copyform').addEventListener('submit', async (e) => {
      e.preventDefault(); const b = $('#cp-save'); b.disabled = true; csay('');
      try {
        const from = await connect();
        if (from.toLowerCase() !== ownerKey(A)) throw new Error('Connect the wallet that owns this agent (' + short(A.owner) + ').');
        const path = '/api/agents/' + id + '/copying', want = { allow: $('#cp-on').checked };
        const first = await api(path, { prepare: true, ...want });
        if (!first.ok) throw new Error(first.data.error || 'That did not go through. Try again.');
        const asHex = '0x' + [...new TextEncoder().encode(first.data.message)].map((v) => v.toString(16).padStart(2, '0')).join('');
        b.replaceChildren(el('span', { class: 'spin' }), ' Sign in your wallet…');
        const signature = await eth().request({ method: 'personal_sign', params: [asHex, from] });
        const r = await api(path, { ...want, time: first.data.time, signature });
        if (!r.ok) throw new Error(r.data.error || 'That did not go through. Try again.');
        delete $('#copyform').dataset.touched; await load(true);
        csay(r.data.allow ? 'Saved. Others can start a new agent from this one.' : 'Saved. The button is gone and new agents cannot be started from this one.', 'ok');
      } catch (x) { csay(explain(x)); }
      b.disabled = false; b.textContent = 'Save';
    });
  }

  // ---- the owner writes the agent's tests, saved with a signed message ----
  if ($('#testsform')) {
    const terr = (t, cls = 'err') => { const e = $('#tferr'); e.className = cls; e.textContent = t; };
    const rowFor = (t = { ask: '', expect: '' }) => {
      const ask = el('textarea', { rows: '2', maxlength: '2000', placeholder: 'The request, exactly as a customer would send it' }), expect = el('input', { type: 'text', maxlength: '400', placeholder: 'What a good answer must contain' });
      ask.value = t.ask; expect.value = t.expect;
      const del = el('button', { class: 'lforget', type: 'button', text: 'Remove this test' }), row = el('div', { class: 'tfrow stack' }, ask, expect, el('div', {}, del));
      del.addEventListener('click', () => { row.remove(); $('#tf-add').hidden = false; });
      return row;
    };
    const fillTests = () => { $('#tf-rows').replaceChildren(...(A.tests || []).map(rowFor)); $('#tf-add').hidden = $('#tf-rows').children.length >= 5; };
    fillTests();
    $('#tf-add').addEventListener('click', () => { if ($('#tf-rows').children.length < 5) $('#tf-rows').append(rowFor()); $('#tf-add').hidden = $('#tf-rows').children.length >= 5; });
    $('#testsform').addEventListener('submit', async (e) => {
      e.preventDefault(); const b = $('#tf-save'); b.disabled = true; terr('');
      try {
        const from = await connect();
        if (from.toLowerCase() !== ownerKey(A)) throw new Error('Connect the wallet that owns this agent (' + short(A.owner) + ').');
        const tests = [...$('#tf-rows').children].map((r) => ({ ask: r.querySelector('textarea').value, expect: r.querySelector('input').value })).filter((t) => t.ask.trim() || t.expect.trim());
        const path = '/api/agents/' + id + '/tests', first = await api(path, { prepare: true, tests });
        if (!first.ok) throw new Error(first.data.error || 'That did not go through. Try again.');
        const asHex = '0x' + [...new TextEncoder().encode(first.data.message)].map((v) => v.toString(16).padStart(2, '0')).join('');
        b.replaceChildren(el('span', { class: 'spin' }), ' Sign in your wallet…');
        const signature = await eth().request({ method: 'personal_sign', params: [asHex, from] });
        const r = await api(path, { tests: first.data.tests, time: first.data.time, signature });
        if (!r.ok) throw new Error(r.data.error || 'That did not go through. Try again.');
        await load(true); fillTests();
        terr(r.data.tests ? 'Saved. Run each test from the list on this page to get its verdict.' : 'Saved. This agent has no tests now.', 'ok');
      } catch (x) { terr(explain(x)); }
      b.disabled = false; b.textContent = 'Save tests';
    });
  }

  // ---- the owner switches the free sample on or off, with a signed message ----
  if ($('#sampleform')) {
    const ssay = (t, cls = 'err') => { const e = $('#smerr'); e.className = cls; e.textContent = t; };
    $('#sampleform').addEventListener('input', () => { $('#sampleform').dataset.touched = '1'; });
    $('#sampleform').addEventListener('submit', async (e) => {
      e.preventDefault(); const b = $('#sm-save'); b.disabled = true; ssay('');
      try {
        const from = await connect();
        if (from.toLowerCase() !== ownerKey(A)) throw new Error('Connect the wallet that owns this agent (' + short(A.owner) + ').');
        const want = { on: $('#sm-on').checked, per_day: Number($('#sm-day').value) };
        let code = null; try { code = localStorage.getItem('zl-credit'); } catch {}
        if (want.on && !/^[0-9a-f]{64}$/.test(code || '')) throw new Error('Samples are paid from your Zero Lux credit. Buy credit by card first (Pay by card, above), then save again.');
        const path = '/api/agents/' + id + '/sample', head = want.on ? { 'x-credits': code } : {};
        const first = await api(path, { prepare: true, ...want }, head);
        if (!first.ok) throw new Error(first.data.error || 'That did not go through. Try again.');
        const asHex = '0x' + [...new TextEncoder().encode(first.data.message)].map((v) => v.toString(16).padStart(2, '0')).join('');
        b.replaceChildren(el('span', { class: 'spin' }), ' Sign in your wallet…');
        const signature = await eth().request({ method: 'personal_sign', params: [asHex, from] });
        const r = await api(path, { ...want, time: first.data.time, signature }, head);
        if (!r.ok) throw new Error(r.data.error || 'That did not go through. Try again.');
        delete $('#sampleform').dataset.touched; await load(true);
        ssay(r.data.on ? 'Saved. Visitors can now try this agent once for free.' : 'Saved. The free sample is off.', 'ok');
      } catch (x) { ssay(explain(x)); }
      b.disabled = false; b.textContent = 'Save free sample';
    });
  }

  // ---- pay by card: credit bought through Stripe's checkout and kept under a code this browser holds ----
  if ($('#cardbox')) (async () => {
    const cfg = await config(); if (!cfg.card?.on) return;
    const LS = 'zl-credit', KEEPC = 'zl-cardrun-' + id, DRAFT = 'zl-carddraft-' + id;
    const rnd = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => x.toString(16).padStart(2, '0')).join('');
    const code = () => { try { const v = localStorage.getItem(LS); return /^[0-9a-f]{64}$/.test(v || '') ? v : null; } catch { return null; } };
    const setCode = (v) => { try { localStorage.setItem(LS, v); return true; } catch { return false; } };
    const account = async (v) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)))].map((x) => x.toString(16).padStart(2, '0')).join('');
    const ss = { get: (k) => { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch { return null; } }, set: (k, v) => { try { sessionStorage.setItem(k, JSON.stringify(v ?? null)); } catch {} } };
    let bal = 0, hold = false;
    const go = $('#card-go');
    const draw = () => {
      const enough = bal >= Number(A.price) && !hold, waiting = ss.get(KEEPC);
      $('#card-note').textContent = hold ? 'Your credit is on hold: a card payment that funded it was disputed.' : bal > 0 ? `You have ${usd(String(bal), 2)} of credit.` : 'No wallet? Pay by card: buy credit once, spend it on any agent.';
      go.textContent = waiting ? 'Pick up your paid run' : enough ? `Pay ${usd(A.price)} from credit` : bal > 0 ? 'Add more credit' : 'Pay by card';
      go.disabled = A.status !== 'live' || hold;
      $('#card-code').hidden = !code(); if (code()) $('#card-key').value = code();
    };
    // Credit bought from a wallet with USDG (src/topup.js): one signed transfer, sent to the chain by Zero Lux.
    $('#wc-go')?.addEventListener('click', async () => {
      const b = $('#wc-go'), note = (t, cls = 'note') => { $('#wc-note').className = cls; $('#wc-note').textContent = t; };
      b.disabled = true; note('');
      try {
        // Credit bought from a wallet goes to that wallet's own code, the same on any device; a code made at random only if signing in is off.
        if (!code()) { try { await walletSignIn(); } catch (x) { if (x?.code === 4001) throw x; if (!setCode(rnd(32))) throw new Error('This browser will not keep the credit code, so credit bought here would be lost. Turn off private browsing and try again.'); } }
        const from = await connect(), usdAmount = Number($('#wc-usd').value), acct = await account(code());
        const first = await api('/api/credits/usdg', { account: acct, usd: usdAmount });
        if (!first.ok) throw new Error(first.data.error || 'That did not go through. Try again.');
        const sign = first.data.sign, nonce = '0x' + rnd(32);
        const message = { from, ...sign.message, validBefore: String(Math.floor(Date.now() / 1000) + 600), nonce };
        note('Confirm ' + usd(first.data.value) + ' of USDG in your wallet…');
        const signature = await eth().request({ method: 'eth_signTypedData_v4', params: [from, JSON.stringify({ domain: sign.domain, primaryType: sign.primaryType, message, types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], ...sign.types } })] });
        note('Sending it to the chain…');
        let r;
        for (let i = 0; i < 6; i++) { r = await api('/api/credits/usdg', { account: acct, usd: usdAmount, authorization: message, signature }); if (r.ok || !r.data.again) break; await new Promise((s) => setTimeout(s, 5000)); }
        if (!r.ok) throw new Error(r.data.error || 'That did not go through. Try again.');
        note('Added ' + usd(r.data.credit) + ' of credit. Your credit code is below: keep it, it is what spends the credit.', 'ok'); await refresh();
      } catch (x) { note(explain(x), 'err'); }
      b.disabled = false;
    });
    try { const w = localStorage.getItem('zl-wallet'); if (w && $('#wc-signin')) $('#wc-signin').textContent = 'Signed in · ' + w.slice(0, 6) + '…' + w.slice(-4); } catch {}
    $('#wc-signin')?.addEventListener('click', async () => {
      const b = $('#wc-signin'), note = (t, cls) => { $('#wc-note').className = cls; $('#wc-note').textContent = t; };
      b.disabled = true;
      try { const r = await walletSignIn(); note(r.kept ? r.note : 'Signed in as ' + r.address.slice(0, 6) + '…' + r.address.slice(-4) + '. Your credit, standing orders and watches follow this wallet on any device.' + (r.note ? ' ' + r.note : ''), 'ok'); if (!r.kept) b.textContent = 'Signed in · ' + r.address.slice(0, 6) + '…' + r.address.slice(-4); await refresh(); }
      catch (x) { note(explain(x), 'err'); }
      b.disabled = false;
    });
    const refresh = async () => { const c = code(); if (c) { const r = await api('/api/credits', null, { 'x-credits': c }); if (r.ok) { bal = Number(r.data.balance); hold = !!r.data.on_hold; } } draw(); };
    $('#cardbox').hidden = false;
    // Talking to this agent in Telegram (src/chat.js): the link joins the chat that opens it to this browser's credit.
    if (cfg.deliver?.telegram) {
      $('#tg-row').hidden = false;
      $('#tg-go').addEventListener('click', async () => {
        const b = $('#tg-go'), note = $('#tg-note');
        if (!code() && !setCode(rnd(32))) { note.textContent = 'This browser will not keep the credit code, so there is no credit for the chat to spend. Turn off private browsing and try again.'; return; }
        b.disabled = true;
        const r = await api('/api/deliver', { telegram: 'link', agent: A.id }, { 'x-credits': code() });
        b.disabled = false;
        if (!r.ok || !r.data.link) { note.textContent = r.data.error || 'Telegram could not be opened just now. Try again in a moment.'; return; }
        note.replaceChildren(el('a', { href: r.data.link, target: '_blank', rel: 'noopener', text: 'Open Telegram and press Start' }), ` (the link is good for ${r.data.minutes} minutes). Each message you send there is one run, ${usd(A.price)} from your credit${bal >= Number(A.price) ? '' : ', so add credit above first'}. Send /stop there to disconnect. To share this agent in Telegram, send people t.me/${r.data.bot}?start=a${A.id}`);
        draw();
      });
    }
    $('#card-list').replaceChildren(...cfg.card.packs.map((p) => el('button', { class: 'pill quiet sm', type: 'button', 'data-pack': p.id, text: `${usd(p.credit, 2)} of credit for $${(p.charge_cents / 100).toFixed(2)}` })));
    // Back from Stripe: the checkout is confirmed with the server, which reads it from Stripe itself.
    const q = new URLSearchParams(location.search), came = q.get('card');
    if (came) {
      q.delete('card'); history.replaceState(null, '', location.pathname + (q.size ? '?' + q : ''));
      const d = ss.get(DRAFT); if (d && !$('#input').value) $('#input').value = d; ss.set(DRAFT, null);
      if (came.startsWith('cs_')) {
        say('Checking your card payment…', 'note');
        let r; for (let i = 0; i < 6; i++) { r = await api('/api/credits/confirm', { session: came }); if (r.ok || !r.data.again) break; await new Promise((s) => setTimeout(s, 2500)); }
        say(r.ok ? `Added ${usd(r.data.credit, 2)} of credit. Press the button to run this agent.` : (r.data.error || 'The card payment could not be confirmed.'), r.ok ? 'ok' : 'err');
      }
    }
    await refresh();
    async function runCard(ticket, input, f = {}) {
      let r;
      for (let tries = 0; tries < 60; tries++) {
        r = await api(`/a/${id}/run`, { input, ticket, ...f }, { 'x-credits': code() });
        if (r.ok || !r.data.again) break;
        await new Promise((s) => setTimeout(s, 5000));
      }
      if (r.data.again) throw new Error('This is taking longer than it should. Press the button again to pick the run up. If it never runs, the credit comes back.');
      ss.set(KEEPC, null);
      if (!r.ok) throw new Error(r.data.error || 'The run failed.');
      $('#out').hidden = false; $('#out').replaceChildren(...(await answer(r.data.output)), keepRow(r.data.output, $('#out')));
      $('#rate').replaceChildren(...(await rate(r.data)));
      $('#receipt').replaceChildren('Paid ' + usd(r.data.paid) + ' from credit · ', tx(r.data.tx)); say(''); setThread(r.data);
      setTimeout(load, 9000);
    }
    go.addEventListener('click', async () => {
      const waiting = ss.get(KEEPC), input = withFiles($('#input').value.trim());
      if (!waiting && !(bal >= Number(A.price))) { $('#card-packs').hidden = !$('#card-packs').hidden; return; }
      if (!waiting && !input) { $('#input').focus(); say('Write what the agent should work on first.'); return; }
      go.disabled = true; say(''); go.replaceChildren(el('span', { class: 'spin' }), ' Working…');
      try { const w = waiting || { ticket: rnd(16), input, f: followBody() }; ss.set(KEEPC, w); await runCard(w.ticket, w.input, w.f || {}); } catch (x) { say(explain(x)); }
      await refresh();
    });
    $('#card-list').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-pack]'); if (!b) return;
      if (!code() && !setCode(rnd(32))) { say('This browser will not keep the credit code, so credit bought here would be lost. Turn off private browsing and try again.'); return; }
      b.disabled = true; say('');
      ss.set(DRAFT, $('#input').value || null);
      const r = await api('/api/credits/checkout', { account: await account(code()), pack: b.dataset.pack, back: '/a/' + id });
      if (r.ok && r.data.url) { location.href = r.data.url; return; }
      b.disabled = false; say(r.data.error || 'The card checkout could not be opened.');
    });
    // ---- a standing order: this agent, run on a schedule or a price watch, paid from the same credit ----
    if ($('#orderbox') && cfg.orders) {
      $('#orderbox').hidden = false;
      $('#or-hour').replaceChildren(...Array.from({ length: 24 }, (_, h) => el('option', { value: String(h), text: 'at ' + new Date(2020, 0, 1, h).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), ...(h === 9 ? { selected: '' } : {}) })));
      const opt = (c) => el('option', { value: c, text: c.toUpperCase() });
      $('#or-coin').replaceChildren(...(cfg.orders.stocks?.length ? [el('optgroup', { label: 'Stock tokens on Robinhood Chain' }, ...cfg.orders.stocks.map(opt)), el('optgroup', { label: 'Coins' }, ...cfg.orders.coins.map(opt))] : cfg.orders.coins.map(opt)));
      // An agent that can prepare a transaction (src/act.js) turns a schedule or a price watch into an order: each time it fires, the trade arrives ready to sign.
      const acts = A.tools.includes('prepare_transaction');
      // An agent that can read a wallet (src/wallet.js) is told whose: an order runs from credit, so no wallet pays for it. A wallet already connected to this site is filled in without asking anything of it.
      const sees = A.tools.includes('read_wallet');
      if (sees) {
        $('#or-wallet').hidden = false;
        try { $('#or-wallet').value = localStorage.getItem('zl-wallet') || ''; } catch {}
        try { eth()?.request({ method: 'eth_accounts' }).then((got) => { if (got?.[0] && !$('#or-wallet').value) $('#or-wallet').value = got[0]; }).catch(() => {}); } catch {}
      }
      if (acts) $('#or-note').replaceChildren('Each time it fires, this agent prepares the trade in the box above and sends it to you ready to sign. Nothing moves until you sign it in your own wallet. Each run costs this agent\'s price from your credit; results go to ', el('a', { href: '/inbox', text: 'your inbox' }), '.');
      $('#or-unit').addEventListener('change', () => { $('#or-price').placeholder = $('#or-unit').value === 'pct' ? 'Percent, such as 5' : 'Price in US dollars'; });
      const shape = () => { const v = $('#or-every').value; $('#or-dow').hidden = v !== 'week'; $('#or-hour').hidden = v === 'hour' || v === 'watch'; $('#or-watch').hidden = v !== 'watch'; if ($('#or-changes-row')) $('#or-changes-row').style.display = v === 'watch' ? 'none' : 'flex'; $('#or-go').textContent = v === 'watch' ? 'Start watching' : 'Start'; };
      $('#or-every').addEventListener('change', shape); shape();
      $('#or-go').addEventListener('click', async () => {
        let input = withFiles($('#input').value.trim());
        const every = $('#or-every').value, b = $('#or-go'), mine = sees ? $('#or-wallet').value.trim() : '';
        if (!input) { $('#input').focus(); say('Write what the agent should work on each time.'); return; }
        if (mine && !/^0x[0-9a-fA-F]{40}$/.test(mine)) { $('#or-wallet').focus(); say('That is not a wallet address. It starts with 0x and has 42 characters.'); return; }
        if (mine) { try { localStorage.setItem('zl-wallet', mine); } catch {} if (!input.toLowerCase().includes(mine.toLowerCase())) input += '\n\nMy wallet on Robinhood Chain: ' + mine; }
        if (!code() || !(bal >= Number(A.price))) { $('#card-packs').hidden = false; say('A standing order is paid from credit. Add credit above, from your wallet or by card, then press Start again.'); return; }
        // The time is chosen in the visitor's own clock and sent as the matching hour (and weekday) in UTC.
        const t = new Date(); t.setHours(Number($('#or-hour').value), 0, 0, 0);
        if (every === 'week') { const want = Number($('#or-dow').value); for (let i = 0; i < 7 && t.getDay() !== want; i++) t.setDate(t.getDate() + 1); }
        const want = { agent: A.id, input, every, hour: t.getUTCHours(), dow: t.getUTCDay(), ...(every === 'watch' ? { watch: { coin: $('#or-coin').value, when: $('#or-when').value, [$('#or-unit').value === 'pct' ? 'pct' : 'price']: Number($('#or-price').value) } } : {}), ...($('#or-hook').value.trim() ? { webhook: $('#or-hook').value.trim() } : {}), ...($('#or-changes')?.checked && every !== 'watch' ? { changes: true } : {}) };
        b.disabled = true; say('');
        const r = await api('/api/subs', want, { 'x-credits': code() });
        b.disabled = false;
        if (!r.ok) { say(r.data.error || 'That did not go through. Try again.'); return; }
        const line = r.data.sub?.watch ? ' Your line is $' + r.data.sub.watch.price.toLocaleString('en-US') + '.' : '';
        say(every === 'watch' ? (acts ? 'Watching.' + line + ' When the price crosses it, this agent prepares the trade and sends it to you ready to sign.' : 'Watching.' + line + ' When the price crosses it, this agent runs and the result goes to your inbox.') : acts ? 'Started. The first one is on its way, ready to sign in your inbox.' : 'Started. The first run is on its way; results go to your inbox.', 'ok');
        $('#or-note').replaceChildren(el('a', { href: '/inbox', text: 'Open your inbox' }));
      });
    }
    // ---- a long job: this agent run in steps on one big piece of work, paid from the same credit ----
    if ($('#jobbox') && cfg.jobs) {
      $('#jobbox').hidden = false;
      $('#jb-steps').replaceChildren(...cfg.jobs.steps.map((n, i) => el('option', { value: String(n), text: `Up to ${n} runs, at most ${usd(n * Number(A.price))}`, ...(i === 1 ? { selected: '' } : {}) })));
      $('#jb-go').addEventListener('click', async () => {
        const base = $('#input').value.trim(), goal = withFiles(base), b = $('#jb-go');
        if (!goal) { $('#input').focus(); say('Write what the job is in the box above.'); return; }
        if (base.length > 2000) { say('The brief for a long job is at most 2,000 characters. Shorten it and press again.'); return; }
        if (!code() || !(bal >= Number(A.price))) { $('#card-packs').hidden = false; say('A long job is paid from credit. Buy credit by card first, then press Start the job again.'); return; }
        b.disabled = true; say('');
        const r = await api('/api/jobs', { agent: A.id, goal, max_steps: Number($('#jb-steps').value) }, { 'x-credits': code() });
        b.disabled = false;
        if (!r.ok) { say(r.data.error || 'That did not go through. Try again.'); return; }
        location.href = '/job?id=' + r.data.job.id;
      });
    }
    $('#card-copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(code()); $('#card-copy').textContent = 'Copied'; } catch { $('#card-key').select(); } });
    $('#card-use').addEventListener('click', async () => {
      const v = $('#card-other').value.trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(v)) { say('That is not a credit code.'); return; }
      if (bal > 0 && v !== code()) { say('This browser still holds credit under its own code. Copy that code somewhere safe before switching, then press again.'); bal = 0; return; }
      setCode(v); $('#card-other').value = ''; say('Using that code.', 'ok'); await refresh();
    });
  })();

  // feature it: one transfer of $LUX to the burn address from the visitor's own wallet (any wallet, not only the owner's),
  // then the transaction hash goes to the server, which checks the burn on chain and records it once.
  // The calldata carries one extra word after the transfer: this agent's number. The token ignores it; the server
  // reads it, so the burn can only ever be used for this agent.
  if (fbox && L) {
    const fsay = (t, cls = 'err') => { const e = $('#ferr'); e.className = cls; e.textContent = t; };
    const pause = (ms) => new Promise((s) => setTimeout(s, ms));
    const saved = ' Your burn is saved in this browser: press the button again to finish.';
    const mined = async (hash) => {
      for (let i = 0; i < 90; i++) { // about three minutes
        const r = await eth().request({ method: 'eth_getTransactionReceipt', params: [hash] }).catch(() => null);
        if (r) return r;
        await pause(2000);
      }
      return null;
    };
    const record = async (hash, since) => {
      // `kept` is true for the burn this browser is holding; a pasted hash never touches that one.
      const kept = () => pending()?.tx === hash, drop = () => { if (kept()) setPending(null); };
      const later = () => (kept() ? saved : ' Nothing was recorded: try again in a minute.');
      for (let tries = 0; tries < 10; tries++) {
        const r = await api('/api/agents/' + id + '/feature', { tx: hash });
        if (r.ok) {
          drop();
          A.featured_until = r.data.featured_until; A.lux_burned = String(Number(A.lux_burned || 0) + Number(r.data.burned));
          fsay(`Done. ${lux(r.data.burned)} $LUX burned. This agent is featured on the market until the time shown above.`, 'ok');
          setTimeout(load, 16_000); return;
        }
        if (r.data.again) { fsay('Waiting for the chain to confirm the burn…', 'note'); await pause(3000); continue; }
        // A final answer about this transaction lets it go; anything else (a busy server, a daily limit) keeps it for another try.
        const final = [400, 404, 409, 422].includes(r.status);
        if (final) { drop(); setTimeout(load, 16_000); }
        throw new Error((r.data.error || 'The burn could not be recorded.') + (final ? '' : later()));
      }
      if (kept() && Date.now() - since > 3_600_000) { drop(); throw new Error('That transaction did not confirm within an hour, so it was most likely dropped or replaced. Check your wallet: if the burn went through under another hash, paste that hash below.'); }
      throw new Error('The chain has not confirmed the burn yet.' + later());
    };
    const disarm = () => { armed = 0; if (!burning) { fsay(''); drawFeature(); } };
    $('#f-no').addEventListener('click', disarm);
    $('#f-go').addEventListener('click', async () => {
      if (burning) return;
      const b = $('#f-go'), held = pending();
      // Two presses: the first says exactly what will happen, the second sends it.
      if (!held && !armed) {
        const at = (armed = Date.now()); drawFeature();
        fsay(`This sends ${lux(L.featureAmount)} $LUX from your wallet to the burn address ${L.burnAddress}. A burn cannot be undone: nobody, Zero Lux included, can return the tokens. Press again to confirm.`, 'note');
        setTimeout(() => { if (armed === at) disarm(); }, 45_000);
        return;
      }
      armed = 0; burning = true; b.disabled = true; $('#f-no').hidden = true;
      try {
        let hash = held?.tx, since = held?.at || Date.now();
        if (!hash) {
          b.textContent = 'Connecting your wallet…'; fsay('');
          const from = await connect(), units = BigInt(L.featureAmount) * 10n ** 18n;
          const bal = await eth().request({ method: 'eth_call', params: [{ to: L.address, data: '0x70a08231' + word(from) }, 'latest'] }).catch(() => null);
          if (/^0x[0-9a-f]+$/i.test(bal || '') && BigInt(bal) < units) throw new Error(`This wallet holds ${lux(BigInt(bal) / 10n ** 18n)} $LUX. Featuring takes ${lux(L.featureAmount)}.`);
          b.textContent = 'Confirm in your wallet…';
          hash = await sendTx(from, L.address, '0xa9059cbb' + word(L.burnAddress) + uintWord(units) + uintWord(A.id)); // transfer(burn address, amount), then this agent's number
          if (!/^0x[0-9a-f]{64}$/i.test(hash || '')) throw new Error('Your wallet did not give back a transaction hash, so the burn could not be followed. Find the transaction in your wallet and paste its hash below.');
          setPending({ tx: hash, at: since });
          b.replaceChildren(el('span', { class: 'spin' }), ' Burning…'); fsay('Sent. Waiting for the chain to confirm the burn. Transaction ' + short(hash), 'note');
          const rc = await mined(hash);
          if (rc && rc.status !== '0x1') { setPending(null); throw new Error('The burn failed on chain, so no $LUX was burned. You can try again.'); }
        }
        b.replaceChildren(el('span', { class: 'spin' }), ' Recording…');
        await record(hash, since);
      } catch (e) { fsay(explain(e)); }
      burning = false; drawFeature();
    });
    // For a wallet that replaced the transaction (a speed-up) or never showed its hash: paste the hash of a burn made from this page.
    $('#f-paste').addEventListener('submit', async (e) => {
      e.preventDefault(); if (burning) return;
      const hash = $('#f-hash').value.trim();
      if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) { fsay('That is not a transaction hash. It is 0x followed by 64 characters.'); return; }
      const b = $('#f-go'); armed = 0; burning = true; b.disabled = true; $('#f-no').hidden = true; $('#f-send').disabled = true;
      b.replaceChildren(el('span', { class: 'spin' }), ' Recording…'); fsay('');
      try { await record(hash.toLowerCase(), Date.now()); $('#f-hash').value = ''; } catch (x) { fsay(explain(x)); }
      burning = false; $('#f-send').disabled = false; drawFeature();
    });
    if (pending()) fsay('You sent a burn from this browser that has not been recorded yet. Press the button to finish. Nothing is sent from your wallet again.', 'note');
  }

  // ---- profile: the owner's photo, tagline and links. Saved with a signed message, not a transaction. ----
  function drawProfile() {
    const f = $('#face'); f.src = A.photo || botFace(); f.hidden = false;
    const l = A.links || {}, pl = $('#plinks');
    pl.replaceChildren(...[l.x ? el('a', { href: 'https://x.com/' + l.x, target: '_blank', rel: 'noopener nofollow ugc', text: '@' + l.x }) : null,
      l.site && /^https:\/\//.test(l.site) ? el('a', { href: l.site, target: '_blank', rel: 'noopener nofollow ugc', text: l.site.replace(/^https:\/\/(www\.)?/, '').replace(/\/$/, '') }) : null].filter(Boolean));
    pl.hidden = !(l.x || l.site);
    if (!$('#profile')) return;
    if (!pDirty) { $('#p-tag').value = A.tagline && A.tagline !== A.built_tagline ? A.tagline : ''; $('#p-x').value = l.x ? '@' + l.x : ''; $('#p-site').value = l.site || ''; }
    $('#p-tag').placeholder = A.built_tagline || '';
    $('#p-prev').src = typeof pPhoto === 'string' ? 'data:image/jpeg;base64,' + pPhoto : pPhoto === null ? botFace() : A.photo || botFace();
    $('#p-clear').hidden = !(typeof pPhoto === 'string' || (pPhoto === undefined && A.photo));
    $('#face-edit').textContent = A.photo ? 'Change picture' : 'Add a picture';
    // A wallet already connected to this site that owns the agent gets the button beside the picture. Asking which accounts are connected opens no prompt.
    if (!ownerAsked && A.owner) {
      ownerAsked = true;
      try { eth()?.request({ method: 'eth_accounts' }).then((got) => { if ((got || []).some((w) => String(w).toLowerCase() === ownerKey(A))) $('#face-edit').hidden = false; }).catch(() => {}); } catch {}
    }
  }
  // Opens the owner's section at the profile form and the file chooser, from the button beside the picture or on the new-agent notice.
  const toPhoto = () => { const f = $('#profile'); f.closest('details').open = true; f.scrollIntoView({ behavior: 'smooth', block: 'center' }); $('#p-file').click(); };
  // The chosen file is drawn onto a 512 by 512 square (centre crop) and saved as a JPEG, so what is sent is small and carries none of the file's hidden details.
  const squared = (file) => new Promise((done, fail) => {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return fail(new Error('Choose a JPEG, PNG or WebP picture.'));
    if (file.size > 20_000_000) return fail(new Error('That file is too large. Choose one under 20 MB.'));
    const rd = new FileReader();
    rd.onerror = () => fail(new Error('That file could not be read.'));
    rd.onload = () => {
      const img = new Image();
      img.onerror = () => fail(new Error('That file is not a picture this browser can open.'));
      img.onload = () => {
        const side = Math.min(img.naturalWidth, img.naturalHeight); if (!side) return fail(new Error('That picture is empty.'));
        const c = document.createElement('canvas'); c.width = c.height = 512;
        const g = c.getContext('2d'); g.fillStyle = '#05021A'; g.fillRect(0, 0, 512, 512); g.imageSmoothingQuality = 'high';
        g.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 512, 512);
        for (const q of [.88, .8, .7, .55]) { const b64 = c.toDataURL('image/jpeg', q).split(',')[1] || ''; if (b64 && b64.length * 3 / 4 <= 290_000) return done(b64); }
        fail(new Error('That picture could not be made small enough. Try another.'));
      };
      img.src = rd.result;
    };
    rd.readAsDataURL(file);
  });
  if ($('#profile')) {
    for (const b of ['#face-edit', '#fresh-photo']) $(b).addEventListener('click', toPhoto);
    for (const i of ['#p-tag', '#p-x', '#p-site']) $(i).addEventListener('input', () => { pDirty = true; });
    $('#p-file').addEventListener('change', async (e) => {
      const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
      try { pPhoto = await squared(file); pDirty = true; psay('Not saved yet. Press Save profile.', 'note'); } catch (x) { psay(explain(x)); }
      drawProfile();
    });
    $('#p-clear').addEventListener('click', () => { pPhoto = typeof pPhoto === 'string' ? undefined : null; pDirty = true; psay(pPhoto === null ? 'Not saved yet. Press Save profile to take the photo down.' : '', 'note'); drawProfile(); });
    $('#profile').addEventListener('submit', async (e) => {
      e.preventDefault(); const b = $('#p-save'); if (b.disabled) return; b.disabled = true; psay('');
      try {
        const from = await connect();
        if (from.toLowerCase() !== ownerKey(A)) throw new Error('Connect the wallet that owns this agent (' + short(A.owner) + ').');
        const want = { tagline: $('#p-tag').value, x: $('#p-x').value, site: $('#p-site').value };
        let tag; // how the picture is named in the words to sign
        if (typeof pPhoto === 'string') {
          const bin = atob(pPhoto), bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          tag = 'sha256:' + [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((v) => v.toString(16).padStart(2, '0')).join('');
        } else if (pPhoto === null) tag = null;
        const path = '/api/agents/' + id + '/profile';
        const first = await api(path, { prepare: true, ...want, ...(tag !== undefined ? { photo: tag } : {}) });
        if (!first.ok) throw new Error(first.data.error || 'That did not go through. Try again.');
        const P = first.data, asHex = '0x' + [...new TextEncoder().encode(P.message)].map((v) => v.toString(16).padStart(2, '0')).join('');
        b.replaceChildren(el('span', { class: 'spin' }), ' Sign in your wallet…');
        const signature = await eth().request({ method: 'personal_sign', params: [asHex, from] });
        b.replaceChildren(el('span', { class: 'spin' }), ' Saving…');
        const r = await api(path, { tagline: P.tagline, x: P.x, site: P.site, time: P.time, signature, ...(pPhoto !== undefined ? { photo: pPhoto } : {}) });
        if (!r.ok) throw new Error(r.data.error || 'That did not go through. Try again.');
        A.photo = r.data.photo; A.links = r.data.links; A.tagline = r.data.tagline || A.built_tagline; pPhoto = undefined; pDirty = false;
        $('#tag').textContent = A.tagline || A.job;
        psay('Saved. The market shows it within a minute.', 'ok');
      } catch (x) { psay(explain(x)); }
      b.disabled = false; b.textContent = 'Save profile'; drawProfile();
    });
  }

  // ---- change what the agent does: a new version, saved with a signed message exactly as the profile is ----
  if ($('#revise')) {
    for (const i of ['#e-name', '#e-hint', '#e-instr', '#e-price']) $(i).addEventListener('input', () => { eDirty = true; });
    $('#e-addconn').addEventListener('click', () => { if (eConns.length < MAX_CONNS) { eConns.push({ name: '', url: '', key: null, secret: '', tools: [] }); eDirty = cDirty = true; drawConns(); } });
    $('#e-shelfgo').addEventListener('click', async () => {
      const r = await api('/api/shelf'), list = r.ok ? r.data.tools || [] : [];
      $('#e-shelf').replaceChildren(...(list.length ? list.map((t) => el('button', { type: 'button', class: 'chip pick', text: t.name + ' · ' + usd(t.price) + ' a call', title: t.description, onclick: () => {
        if (ePaid.length >= MAX_PAID || ePaid.some((x) => x.url === t.url && x.method === t.method)) return;
        ePaid.push({ name: t.name, description: t.description, url: t.url, method: t.method, example: t.example ? JSON.stringify(t.example) : '', max_usd: String(Number(t.price) / 1e6), price: null, pay_to: null }); eDirty = xDirty = true; drawPaid();
      } })) : [el('span', { class: 'note', text: 'Nothing is on the shelf yet.' })]));
    });
    $('#e-addpaid').addEventListener('click', () => { if (ePaid.length < MAX_PAID) { ePaid.push({ name: '', description: '', url: '', method: 'GET', example: '', max_usd: '', price: null, pay_to: null }); eDirty = xDirty = true; drawPaid(); } });
    $('#revise').addEventListener('submit', async (e) => {
      e.preventDefault(); const b = $('#e-save'); if (b.disabled) return; b.disabled = true; esay('');
      try {
        const from = await connect();
        if (from.toLowerCase() !== ownerKey(A)) throw new Error('Connect the wallet that owns this agent (' + short(A.owner) + ').');
        const want = { name: $('#e-name').value, input_hint: $('#e-hint').value, instructions: $('#e-instr').value, model: eModel, tools: [...eTools], price_usd: Number($('#e-price').value) };
        // Skills are sent only when one was touched. A box holding a whole SKILL.md is sent as it is and read on the other side.
        if ($('#e-learn')) want.learn = $('#e-learn').checked;
        if (skillsTouched) want.skills = eSkills.filter((k) => (k.name || k.description || k.body || '').trim()).map((k) => (!k.name.trim() && !k.description.trim() && k.body.trim().startsWith('---') ? { text: k.body } : { name: k.name, description: k.description, body: k.body }));
        // The library, likewise: a document the agent has is named by its fingerprint, a new one by the key its upload came back with.
        if (libTouched) want.library = eLib.map((d) => (d.key ? { key: d.key, name: d.name } : { sha256: d.sha256 }));
        // Connections are sent only when a row was touched; otherwise they stay exactly as they are. The first step asks
        // each server for its tools; the second sends back the list that came from it, so what is signed is what is saved.
        const rows = eConns.map((c) => ({ ...c }));
        if (cDirty) want.connections = rows.map((c) => ({ name: c.name, url: c.url.trim(), ...(c.secret ? { secret: c.secret } : c.key ? { key: c.key } : {}) }));
        // Paid tools, likewise: the first step asks each endpoint what it charges; the second sends back what came of it.
        if (xDirty) want.paid = ePaid.map((t) => ({ name: t.name.trim(), description: t.description, url: t.url.trim(), method: t.method, max_usd: Number(t.max_usd), ...(t.example.trim() ? { example: t.example.trim() } : {}), ...(t.price && t.pay_to ? { price: Number(t.price), pay_to: t.pay_to } : {}) }));
        const path = '/api/agents/' + id + '/spec';
        b.replaceChildren(el('span', { class: 'spin' }), ' Checking…');
        const first = await api(path, { prepare: true, ...want });
        if (!first.ok) throw new Error(first.data.error || 'That did not go through. Try again.');
        const P = first.data;
        // The price is held between the lowest this model and these tools can run for and the most an agent may charge.
        if (P.spec.price !== Math.round(want.price_usd * 1e6)) { $('#e-price').value = (P.spec.price / 1e6).toFixed(2); throw new Error('That price is outside what this model and these tools allow. The box now shows the nearest one, ' + usd(P.spec.price) + '. Press Save changes again.'); }
        const asHex = '0x' + [...new TextEncoder().encode(P.message)].map((v) => v.toString(16).padStart(2, '0')).join('');
        b.replaceChildren(el('span', { class: 'spin' }), ' Sign in your wallet…');
        const signature = await eth().request({ method: 'personal_sign', params: [asHex, from] });
        b.replaceChildren(el('span', { class: 'spin' }), ' Saving…');
        const r = await api(path, { ...want, ...(cDirty ? { connections: (P.spec.connections || []).map((c, i) => ({ ...c, ...(rows[i]?.secret ? { secret: rows[i].secret } : {}) })) } : {}), ...(xDirty ? { paid: P.spec.paid || [] } : {}), revision: P.revision, time: P.time, signature });
        if (!r.ok) throw new Error(r.data.error || 'That did not go through. Try again.');
        eDirty = cDirty = xDirty = false; libTouched = false; await load(true);
        esay('Saved as version ' + r.data.revision + '. New runs use it from now.' + (r.data.note ? ' ' + r.data.note : ''), 'ok');
      } catch (x) { esay(explain(x)); }
      b.disabled = false; b.textContent = 'Save changes';
    });
  }

  // owner controls: each builds one call to the wallet contract, sent from the owner's wallet
  const oerr = (t, cls = 'err') => { const e = $('#oerr'); e.className = cls; e.textContent = t; };
  async function act(fn, args) {
    try {
      if (A.guard && fn !== 'settleLien') throw new Error('This agent is behind a guard, so its owner cannot change the wallet directly. Withdrawals are queued on its guard page: zerolux.fun/guard/' + A.guard.address);
      const from = await connect();
      if (fn !== 'settleLien' && from.toLowerCase() !== ownerKey(A)) throw new Error('Connect the wallet that owns this agent (' + short(A.owner) + ').');
      const h = await sendTx(from, A.wallet, cfg.selectors[fn] + args);
      oerr('Sent. It shows here within a minute. Transaction ' + short(h), 'ok'); setTimeout(load, 65_000);
    } catch (e) { oerr(explain(e)); }
  }
  const units = (v) => { const n = Math.round(Number(v) * 1e6); if (!Number.isFinite(n) || n < 0) throw new Error('Enter an amount.'); return n; };
  const guard = (f) => (e) => { e.preventDefault(); try { f(); } catch (x) { oerr(explain(x)); } };
  $('#withdraw').addEventListener('submit', guard(() => { const to = $('#w-to').value.trim() || A.owner; if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error('That is not a wallet address.'); act('withdraw', word(cfg.usdg) + word(to) + uintWord(units($('#w-amt').value))); }));
  $('#pause').addEventListener('click', guard(() => act('setPaused', uintWord($('#pause').dataset.next))));
  $('#limits').addEventListener('submit', guard(() => act('setLimits', uintWord(units($('#lim-run').value)) + uintWord(units($('#lim-day').value)))));
  $('#lienform').addEventListener('submit', guard(() => {
    const to = $('#lien-to').value.trim(), pct = Number($('#lien-pct').value), cap = units($('#lien-cap').value || 0);
    if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error('That is not a wallet address.');
    if (!(pct > 0 && pct <= 100)) throw new Error('Enter a share between 0 and 100.');
    if (cap === 0 && !$('#lien-forever').checked) throw new Error('Enter the most this pledge will ever pay, or tick the box to pledge with no limit.');
    act('setLien', word(to) + uintWord(Math.round(pct * 100)) + uintWord(cap));
  }));
  $('#endlien').addEventListener('click', guard(() => act('endLien', '')));
  // Two steps in the owner's wallet: sign the statement, then send it to the registry.
  $('#nameit')?.addEventListener('click', async () => {
    try {
      const from = await connect();
      if (from.toLowerCase() !== ownerKey(A)) throw new Error('Connect the wallet that owns this agent (' + short(A.owner) + ').');
      const deadline = Math.floor(Date.now() / 1000) + 240;
      const sig = await eth().request({ method: 'eth_signTypedData_v4', params: [from, JSON.stringify({
        domain: { name: 'ERC8004IdentityRegistry', version: '1', chainId: cfg.chainId, verifyingContract: cfg.identity },
        primaryType: 'AgentWalletSet', message: { agentId: String(A.identity), newWallet: A.wallet, owner: from, deadline: String(deadline) },
        types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }],
          AgentWalletSet: [{ name: 'agentId', type: 'uint256' }, { name: 'newWallet', type: 'address' }, { name: 'owner', type: 'address' }, { name: 'deadline', type: 'uint256' }] },
      })] });
      // what the wallet contract checks: (agentId, deadline, the owner's signature), packed the standard way
      const blob = uintWord(A.identity) + uintWord(deadline) + uintWord(96) + uintWord(65) + sig.replace(/^0x/, '').padEnd(192, '0');
      const data = cfg.selectors.setAgentWallet + uintWord(A.identity) + word(A.wallet) + uintWord(deadline) + uintWord(128) + uintWord(blob.length / 2) + blob;
      const h = await sendTx(from, cfg.identity, data);
      oerr('Sent. The registry will show this wallet within a minute. Transaction ' + short(h), 'ok'); setTimeout(load, 65_000);
    } catch (e) { oerr(explain(e)); }
  });
}

// click a command to copy it
document.querySelectorAll('[data-copy]').forEach((pre) => {
  pre.style.cursor = 'copy'; pre.title = 'Click to copy';
  pre.addEventListener('click', async () => { const t = pre.textContent; try { await navigator.clipboard.writeText(t); pre.textContent = 'Copied'; setTimeout(() => (pre.textContent = t), 900); } catch {} });
});

// ---- lock $LUX ----
// A wallet locks $LUX in the lock contract (no owner, no early exit) and the agents it then builds get a lower fee rate.
// Everything here is sent from the visitor's own wallet: approve, lock, move the date later, withdraw once the date has come.
async function pageLock() {
  const cfg = await config(), K = cfg.lock, say = (t, cls = 'err') => { const e = $('#l-err'); e.textContent = t || ''; e.className = cls === 'err' ? 'err' : 'err ' + cls; };
  const n = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 }), pct = (bps) => bps / 100 + '%';
  const day = (iso) => new Date(iso).toLocaleDateString('en-US', { dateStyle: 'medium' });
  const UNIT = 10n ** 18n, pause = (ms) => new Promise((s) => setTimeout(s, ms));
  let me = null, S = null, busy = false;
  if (!K?.locker) { $('#l-note').textContent = 'Locking is not switched on yet.'; $('#lockform').hidden = true; return; }
  $('#k-days').textContent = K.minDays; const kl = $('#k-locker'); kl.textContent = K.locker; kl.href = cfg.explorer + '/address/' + K.locker;
  const tiers = () => $('#tiers').replaceChildren(...[{ lux: '0', feeBps: K.standardBps }, ...K.tiers].map((t) => el('div', { class: 'tier glass' + (S && S.fee_bps === t.feeBps ? ' mine' : '') },
    el('span', { class: 'lbl', text: t.lux === '0' ? 'Nothing locked' : n(t.lux) + ' $LUX locked' }), el('b', { class: t.lux === '0' ? '' : 'heat', text: pct(t.feeBps) + ' fee' }),
    el('span', { text: t.lux === '0' ? 'The standard rate on every run.' : 'On every run of each agent you build, for the life of the agent.' }))));
  tiers();
  const draw = () => {
    tiers(); if (!S) return;
    $('#l-bal').textContent = n(BigInt(S.balance) / UNIT); $('#l-locked').textContent = n(S.locked_lux);
    $('#l-until').textContent = S.unlock_at && S.locked !== '0' ? day(S.unlock_at) + (S.open ? ' (open now)' : '') : '–';
    $('#l-fee').textContent = pct(S.fee_bps);
    const next = K.tiers.find((t) => BigInt(t.lux) * UNIT > BigInt(S.counted));
    $('#l-note').textContent = S.open ? 'Your lock has reached its date. You can withdraw it, or lock again for a lower fee.'
      : S.locked !== '0' && S.counted === '0' ? `Your lock has fewer than ${K.minDays} days left, so it gives no lower fee on new agents. Move the date later to build at a lower fee.`
      : S.discounted ? `Agents this wallet builds now pay a ${pct(S.fee_bps)} fee instead of ${pct(S.standard_bps)}.` + (next ? ` Lock ${n(BigInt(next.lux) - BigInt(S.counted) / UNIT)} more to reach ${pct(next.feeBps)}.` : '')
      : next ? `Lock ${n(BigInt(next.lux) - BigInt(S.counted) / UNIT)} $LUX for ${K.minDays} days or more and agents this wallet builds pay a ${pct(next.feeBps)} fee.` : '';
    $('#l-connect').textContent = short(me); $('#l-extend').hidden = S.locked === '0' || S.open; $('#l-withdraw').hidden = !S.open;
  };
  const load = async () => { const r = await api('/api/lock/' + me); if (!r.ok) throw new Error(r.data.error || 'Your lock could not be read. Try again.'); S = r.data; draw(); };
  const need = async () => { if (!me) { me = await connect(); await load(); } return me; };
  // Wait for a transaction the wallet sent: up to three minutes, then say where things stand.
  const mined = async (hash) => {
    for (let i = 0; i < 90; i++) {
      const r = await eth().request({ method: 'eth_getTransactionReceipt', params: [hash] }).catch(() => null);
      if (r) { if (r.status === '0x1') return; throw new Error('The chain refused that transaction. Nothing was locked.'); }
      await pause(2000);
    }
    throw new Error('The chain has not confirmed it yet. Check your wallet, then reload this page.');
  };
  const until = (days) => { const t = Math.floor(Date.now() / 1000) + days * 86_400, has = S?.unlock_at && S.locked !== '0' ? Math.floor(Date.parse(S.unlock_at) / 1000) : 0; return Math.max(t, has); };
  const act = async (label, fn) => {
    if (busy) return; busy = true; const b = $('#l-go'); b.disabled = true; say('');
    try { await need(); await fn(); await pause(1500); await load(); say(label, 'ok'); } catch (e) { say(explain(e)); }
    busy = false; b.disabled = false; b.textContent = 'Lock $LUX';
  };
  $('#l-connect').addEventListener('click', async () => { try { say(''); me = null; await need(); } catch (e) { say(explain(e)); } });
  document.querySelectorAll('[data-amt]').forEach((b) => b.addEventListener('click', async () => {
    if (b.dataset.amt !== 'max') { $('#l-amount').value = b.dataset.amt; return; }
    try { await need(); $('#l-amount').value = (BigInt(S.balance) / UNIT).toString(); } catch (e) { say(explain(e)); }
  }));
  $('#lockform').addEventListener('submit', (e) => {
    e.preventDefault();
    act('Locked. The lower fee applies to agents this wallet builds from now on.', async () => {
      const whole = String($('#l-amount').value).trim(); if (!/^[1-9]\d{0,11}$/.test(whole)) throw new Error('Enter a whole number of $LUX.');
      const units = BigInt(whole) * UNIT, days = Number($('#l-days').value);
      if (units > BigInt(S.balance)) throw new Error(`This wallet holds ${n(BigInt(S.balance) / UNIT)} $LUX, which is less than that.`);
      const b = $('#l-go');
      if (BigInt(S.allowance) < units) { b.textContent = 'Step 1 of 2: approve in your wallet…'; await mined(await sendTx(me, S.lux, '0x095ea7b3' + word(S.locker) + uintWord(units))); await pause(2500); }
      b.textContent = 'Lock in your wallet…';
      await mined(await sendTx(me, S.locker, '0x3efa9979' + uintWord(units) + uintWord(until(days)))); // lock(uint256,uint64)
    });
  });
  $('#l-extend').addEventListener('click', () => act('Done. The date has moved later.', async () => {
    const to = Math.floor(Date.now() / 1000) + Number($('#l-days').value) * 86_400;
    if (to <= Math.floor(Date.parse(S.unlock_at) / 1000)) throw new Error('Choose a longer time under "Locked for": the new date has to be later than ' + day(S.unlock_at) + '.');
    await mined(await sendTx(me, S.locker, '0x6c7709c0' + uintWord(to))); // extend(uint64)
  }));
  $('#l-withdraw').addEventListener('click', () => act('Withdrawn. Your $LUX is back in your wallet.', async () => { await mined(await sendTx(me, S.locker, '0x3ccfd60b')); })); // withdraw()
}

// ---- the owner's dashboard: every agent one wallet owns, what they sold, to whom, and a withdraw button each ----
// Reading needs no wallet (the figures are public); a withdrawal is one call to the agent's wallet contract from its owner.
// ---- the inbox: standing orders and what they delivered, for whoever holds this browser's credit code ----
async function pageInbox() {
  let code = null; try { const v = localStorage.getItem('zl-credit'); code = /^[0-9a-f]{64}$/.test(v || '') ? v : null; } catch {}
  if (!code) {
    const b = el('button', { class: 'pill sm', type: 'button', text: 'Sign in with your wallet' });
    b.addEventListener('click', async () => { b.disabled = true; try { await walletSignIn(); location.reload(); } catch (x) { b.disabled = false; $('#i-err').textContent = explain(x); } });
    $('#i-say').replaceChildren('This browser holds no Zero Lux credit yet. Sign in with your wallet to see your standing orders and watches on any device, or add credit on any agent\'s page. ', b);
    return;
  }
  const head = { 'x-credits': code }, DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const clock = (iso) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const when = (s) => {
    if (s.every === 'hour') return 'Every hour';
    if (s.every === 'watch') return `When ${s.watch.coin.toUpperCase()} goes ${s.watch.when} $${s.watch.price.toLocaleString('en-US')}` + (s.watch.pct ? ` (${s.watch.pct}% ${s.watch.when === 'above' ? 'up' : 'down'} from $${s.watch.from.toLocaleString('en-US')})` : '');
    const t = new Date(); t.setUTCHours(s.hour, 0, 0, 0); for (let i = 0; s.every === 'week' && i < 7 && t.getUTCDay() !== s.dow; i++) t.setUTCDate(t.getUTCDate() + 1);
    return (s.every === 'week' ? 'Every ' + DAYS[t.getDay()] : 'Every day') + ' at ' + t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  };
  const act = async (id, action) => { $('#i-err').textContent = ''; const r = await api('/api/subs/' + id, { action }, head); if (!r.ok) $('#i-err').textContent = r.data.error || 'That did not go through.'; await load(); };
  async function load() {
    const [r, c] = await Promise.all([api('/api/subs', null, head), api('/api/credits', null, head)]);
    if (!r.ok) { $('#i-say').textContent = r.data.error || 'Your inbox is not answering. Try again in a moment.'; return; }
    $('#i-say').textContent = `You have ${usd(c.data.balance || 0, 2)} of credit` + (c.data.on_hold ? ', on hold.' : '.') + (r.data.subs.length ? '' : ' No standing orders yet.');
    $('#i-orders-box').hidden = !r.data.subs.length; $('#i-results-box').hidden = !r.data.results.length;
    $('#i-orders').replaceChildren(...r.data.subs.map((s) => el('div', { class: 'ord' },
      el('div', { class: 'row', style: 'gap:10px;justify-content:space-between' },
        el('div', { class: 'row', style: 'gap:10px' }, el('a', { href: '/a/' + s.agent_id }, el('b', { text: s.agent || 'Unit ' + s.agent_id })), el('span', { class: 'chip' + (s.status === 'on' ? ' hot' : ''), text: s.status === 'on' ? 'On' : 'Stopped' }), el('span', { class: 'note', text: when(s) + ' · ' + usd(s.price) + ' a run' })),
        el('div', { class: 'row', style: 'gap:8px' }, s.status === 'on' && s.every !== 'watch' ? el('button', { class: 'pill quiet sm', type: 'button', text: 'Check now', onclick: (e) => { e.currentTarget.disabled = true; e.currentTarget.textContent = 'Checking…'; act(s.id, 'now'); } }) : null, el('button', { class: 'pill quiet sm', type: 'button', text: s.status === 'on' ? 'Pause' : 'Switch on', onclick: () => act(s.id, s.status === 'on' ? 'pause' : 'resume') }), el('button', { class: 'pill quiet sm', type: 'button', text: 'Cancel', onclick: () => act(s.id, 'cancel') }))),
      el('p', { class: 'note', text: shownAsk(s.input).length > 220 ? shownAsk(s.input).slice(0, 220) + '…' : shownAsk(s.input) }),
      s.changes ? el('p', { class: 'note', text: 'Watching for changes: it reports only what is new.' + (s.seen_at ? ' Last checked ' + clock(s.seen_at) + '.' : '') }) : null,
      el('p', { class: 'note', text: s.note || (s.status !== 'on' ? 'Paused.' : s.next_at ? 'Next run ' + clock(s.next_at) + '. ' + s.runs + (s.runs === 1 ? ' run so far.' : ' runs so far.') : s.runs + (s.runs === 1 ? ' run so far.' : ' runs so far.')) }))));
    const jb = await api('/api/jobs', null, head);
    if ($('#i-jobs-box') && jb.ok) {
      $('#i-jobs-box').hidden = !jb.data.jobs.length;
      $('#i-jobs').replaceChildren(...jb.data.jobs.map((j) => el('div', { class: 'ord' },
        el('div', { class: 'row', style: 'gap:10px;justify-content:space-between' },
          el('div', { class: 'row', style: 'gap:10px' }, el('a', { href: '/a/' + j.agent_id }, el('b', { text: j.agent || 'Unit ' + j.agent_id })), el('span', { class: 'chip' + (j.status === 'working' || j.status === 'done' ? ' hot' : ''), text: { working: 'Working', done: 'Done', failed: 'Did not finish', stopped: 'Stopped' }[j.status] || j.status }), el('span', { class: 'note', text: clock(j.created_at) + ' · ' + j.runs + (j.runs === 1 ? ' run' : ' runs') + ' · ' + usd(j.paid) })),
          el('a', { class: 'pill quiet sm', href: '/job?id=' + j.id, text: j.status === 'working' ? 'Watch it work' : 'Open' })),
        el('p', { class: 'note', text: shownAsk(j.goal).length > 220 ? shownAsk(j.goal).slice(0, 220) + '…' : shownAsk(j.goal) }),
        j.note ? el('p', { class: 'note', text: j.note }) : null)));
    }
    $('#i-results').replaceChildren(...(await Promise.all(r.data.results.map(async (d) => el('div', { class: 'ord' },
      el('div', { class: 'row', style: 'gap:10px' }, el('a', { href: '/a/' + d.agent_id }, el('b', { text: d.agent })), el('span', { class: 'note', text: clock(d.at) }), d.quiet ? el('span', { class: 'tv old', text: 'No change' }) : null, d.status === 'done' ? el('span', { class: 'note', text: 'Paid ' + usd(d.paid) }) : el('span', { class: 'chip', text: 'Did not run' }), d.run && d.status === 'done' ? el('a', { class: 'note', href: '/r/' + d.run, target: '_blank', rel: 'noopener', text: 'Receipt' }) : null),
      d.note ? el('p', { class: 'note', text: d.note }) : null,
      d.status === 'done' ? el('div', { class: 'out' }, ...(await answer(d.output || ''))) : el('p', { class: 'note', text: d.error || 'This run did not deliver.' }),
      // An order that acted: the transaction its agent prepared, one press from here (only ever our own /t/ page).
      ...(d.status === 'done' && /https:\/\/zerolux\.fun\/t\/[0-9a-f]{32}(?![0-9a-f])/.test(d.output || '') ? [el('div', { class: 'row', style: 'margin-top:10px' }, el('a', { class: 'pill sm', href: '/t/' + d.output.match(/https:\/\/zerolux\.fun\/t\/([0-9a-f]{32})(?![0-9a-f])/)[1], text: 'Review and sign' }))] : []),
      d.status === 'done' ? el('div', {}, ...(await rate({ run: d.run, review: d.review }))) : null)))));
  }
  // Where results are sent as they arrive: a Discord or Slack webhook, Telegram.
  let poll = null;
  const drawDv = (d) => {
    $('#i-deliver-box').hidden = false; $('#dv-drop').hidden = !d.webhook; $('#dv-test').hidden = !(d.webhook || d.telegram?.linked);
    $('#dv-hook-say').textContent = d.webhook ? `Results are posted to ${d.webhook.host}. Saving a new address replaces it.` : 'In Discord: channel settings, Integrations, Webhooks. In Slack: add an incoming webhook to a channel.';
    $('#dv-tg').hidden = !d.telegram;
    if (d.telegram?.linked) { clearInterval(poll); poll = null; $('#dv-tg-go').textContent = 'Disconnect Telegram'; $('#dv-tg-say').replaceChildren('Telegram is connected.'); }
    else if (d.telegram) { $('#dv-tg-go').textContent = 'Connect Telegram'; if (!poll) $('#dv-tg-say').replaceChildren('Get each result as a Telegram message.'); }
  };
  const dv = async (body) => { $('#dv-err').textContent = ''; $('#dv-say').textContent = ''; const r = await api('/api/deliver', body, head); if (!r.ok) { $('#dv-err').textContent = r.data.error || 'That did not go through.'; return null; } drawDv(r.data); return r.data; };
  $('#dv-save').addEventListener('click', async () => { const v = $('#dv-hook').value.trim(); if (!v) { $('#dv-err').textContent = 'Paste the webhook address first.'; return; } if (await dv({ webhook: v })) $('#dv-hook').value = ''; });
  $('#dv-drop').addEventListener('click', () => dv({ webhook: '' }));
  $('#dv-test').addEventListener('click', async () => { const d = await dv({ test: true }); if (d) $('#dv-say').textContent = d.sent.webhook || d.sent.telegram ? 'Sent. Check ' + [d.sent.webhook ? 'your channel' : null, d.sent.telegram ? 'Telegram' : null].filter(Boolean).join(' and ') + '.' : 'It did not get through. Check the address and try again.'; });
  $('#dv-tg-go').addEventListener('click', async () => {
    if ($('#dv-tg-go').textContent.startsWith('Disconnect')) { await dv({ telegram: 'unlink' }); return; }
    const d = await dv({ telegram: 'link' }); if (!d?.link) return;
    $('#dv-tg-say').replaceChildren(el('a', { href: d.link, target: '_blank', rel: 'noopener', text: 'Open Telegram and press Start' }), ` (the link is good for ${d.minutes} minutes)`);
    clearInterval(poll); let n = 0;
    poll = setInterval(async () => { if (++n > 200) { clearInterval(poll); poll = null; return; } if (document.hidden) return; const r = await api('/api/deliver', null, head); if (r.ok && r.data.telegram?.linked) drawDv(r.data); }, 3000);
  });
  api('/api/deliver', null, head).then((r) => { if (r.ok) drawDv(r.data); });
  await load(); setInterval(() => { if (!document.hidden && !document.querySelector('.rate-x.on')) load(); }, 60_000);
}

// ---- one long job: its steps as they happen, and the result. Whoever has the address can read it. ----
async function pageJob() {
  const id = new URLSearchParams(location.search).get('id') || '';
  const say = (t) => { $('#j-say').textContent = t; $('#j-say').hidden = !t; };
  if (!/^[0-9a-f]{32}$/.test(id)) { say('This address has no job in it. Start a long job from any agent\'s page, under "Pay by card".'); return; }
  let code = null; try { const v = localStorage.getItem('zl-credit'); code = /^[0-9a-f]{64}$/.test(v || '') ? v : null; } catch {}
  const head = code ? { 'x-credits': code } : {};
  const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const LABEL = { working: 'Working', done: 'Done', failed: 'Did not finish', stopped: 'Stopped' };
  let timer = 0, sig = '', shown = false;
  const act = async (action) => { $('#j-err').textContent = ''; const r = await api('/api/jobs/' + id, { action }, head); if (!r.ok) $('#j-err').textContent = r.data.error || 'That did not go through.'; await load(); };
  const step = (s) => el('div', { class: 'jstep ' + s.status },
    el('span', { class: 'jdot', 'aria-hidden': 'true' }),
    el('div', { class: 'stack', style: 'gap:4px;min-width:0' },
      el('div', { class: 'row', style: 'gap:6px 10px;flex-wrap:wrap' }, el('b', { text: s.title }), el('span', { class: 'note', text: s.status === 'working' ? 'Working now…' : s.status === 'failed' ? 'Did not deliver' : clock(s.at) + (s.paid != null ? ' · paid ' + usd(s.paid) : '') }), s.run && s.status === 'done' ? el('a', { class: 'note', href: '/r/' + s.run, target: '_blank', rel: 'noopener', text: 'Receipt' }) : null),
      s.notes ? el('details', {}, el('summary', { class: 'note', style: 'cursor:pointer', text: 'Its notes from this step' }), el('p', { class: 'note', style: 'white-space:pre-wrap;overflow-wrap:anywhere;margin-top:6px', text: s.notes })) : null,
      s.error ? el('p', { class: 'note', text: s.error }) : null));
  async function load() {
    clearTimeout(timer);
    const r = await api('/api/jobs/' + id, null, head, { cache: 'no-store' });
    if (!r.ok) { say(r.data.error || 'This job is not answering. Try again in a moment.'); if (r.status !== 404) timer = setTimeout(load, 8000); return; }
    const j = r.data.job; say(''); $('#j-body').hidden = false;
    $('#j-agent').textContent = j.agent || 'Unit ' + j.agent_id; $('#j-agent').href = '/a/' + j.agent_id;
    $('#j-status').textContent = LABEL[j.status] || j.status; $('#j-status').className = 'chip' + (j.status === 'working' || j.status === 'done' ? ' hot' : '');
    $('#j-goal').textContent = shownAsk(j.goal);
    $('#j-cost').textContent = `${j.runs} of at most ${j.max_steps} runs used · ${usd(j.paid)} paid so far · ${usd(j.price)} a run`;
    $('#j-note').textContent = j.note || (j.status === 'working' ? 'You can close this page. The job carries on, and the result will be here and in your inbox.' : '');
    const now = JSON.stringify(j.steps);
    if (now !== sig) { sig = now; $('#j-steps').replaceChildren(...j.steps.map(step)); }
    $('#j-act').replaceChildren(...(j.mine ? [j.status === 'working' ? el('button', { class: 'pill quiet sm', type: 'button', text: 'Stop the job', onclick: () => act('cancel') }) : null, j.can_resume ? el('button', { class: 'pill sm', type: 'button', text: 'Carry on', onclick: () => act('resume') }) : null, j.can_resume ? el('button', { class: 'pill quiet sm', type: 'button', text: 'Stop for good', onclick: () => act('cancel') }) : null].filter(Boolean) : []));
    if (j.report && !shown) { shown = true; $('#j-report-box').hidden = false; $('#j-report').replaceChildren(...(await answer(j.report)), keepRow(j.report, $('#j-report'))); $('#j-rate').replaceChildren(...(j.review ? await rate({ run: j.run, review: j.review }) : [])); }
    if (j.status === 'working') timer = setTimeout(load, 4000);
  }
  $('#j-copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(location.href); $('#j-copy').textContent = 'Link copied'; } catch {} });
  await load();
}

async function pageDashboard() {
  const cfg = await config();
  const say = (t, cls = 'note') => { const e = $('#d-say'); e.className = cls; e.textContent = t; };
  const stamp = (iso) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const dayName = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const who = (r) => r.kind === 'you' ? 'You' : r.kind === 'sample' ? 'Free sample (your credit)' : r.kind === 'card' ? 'Card customers' : r.kind === 'zerolux' ? 'Zero Lux test wallet' : r.kind === 'agent' ? el('a', { href: '/a/' + r.agent_id, text: 'Agent: ' + r.name }) : el('a', { class: 'mono', href: cfg.explorer + '/address/' + r.payer, target: '_blank', rel: 'noopener', text: short(r.payer) });
  const OUT = { delivered: 'Delivered', refunded: 'Refunded', kept: 'Not delivered, payment kept' };
  let me = null, D = null;
  const td = (kid, cls) => el('td', cls ? { class: cls } : {}, kid);
  function draw() {
    const mine = me && me.toLowerCase() === D.owner.toLowerCase(), t = D.totals;
    $('#d-none').hidden = D.agents.length > 0; $('#d-body').hidden = !D.agents.length;
    say(D.agents.length ? `Showing ${short(D.owner)}${mine ? ', your wallet' : ''}. Figures are public and refresh about once a minute.${mine ? '' : ' Connect that wallet to withdraw.'}` : `Showing ${short(D.owner)}.`);
    if (!D.agents.length) return;
    $('#d-shop').href = '/s/' + D.owner.toLowerCase();
    $('#d-tiles').replaceChildren(...[['Income', usd(t.income)], ['Profit', usd(t.profit)], ['Ready to withdraw', usd(t.withdrawable)], ['Paid runs', t.runs.toLocaleString('en-US')], ['Customers', t.customers.toLocaleString('en-US')], ['Last 30 days', usd(t.paid_30d)]]
      .map(([k, v]) => el('div', {}, el('span', { class: 'lbl', text: k }), el('b', { text: v }))));
    const top = Math.max(1, ...D.daily.map((d) => Number(d.paid))), idle = `${usd(t.paid_30d)} from ${t.runs_30d} ${t.runs_30d === 1 ? 'run' : 'runs'} in 30 days`;
    const tip = (d) => { $('#d-tip').textContent = d ? `${dayName(d.day)}: ${usd(d.paid)}, ${d.runs} ${d.runs === 1 ? 'run' : 'runs'}` : idle; };
    $('#d-bars').replaceChildren(...D.daily.map((d) => {
      const b = el('button', { type: 'button', 'aria-label': `${dayName(d.day)}: ${usd(d.paid)} from ${d.runs} runs`, title: `${dayName(d.day)}: ${usd(d.paid)}, ${d.runs} runs` }, el('i'));
      b.firstChild.style.height = Number(d.paid) ? Math.max(2, (Number(d.paid) / top) * 100) + '%' : '0';
      b.addEventListener('pointerenter', () => tip(d)); b.addEventListener('focus', () => tip(d)); b.addEventListener('pointerleave', () => tip()); b.addEventListener('blur', () => tip());
      return b;
    }));
    $('#d-from').textContent = dayName(D.daily[0].day); $('#d-to').textContent = dayName(D.daily.at(-1).day) + ' (UTC)'; tip();
    const o = D.outcomes; $('#d-out').textContent = `Paid runs in the last 30 days: ${o.delivered} delivered, ${o.refunded} refunded, ${o.kept} not delivered with the payment kept.`;
    $('#d-agents').replaceChildren(...D.agents.map((a) => {
      const s = a.stats || {}, ready = BigInt(s.withdrawable || 0);
      const w = el('button', { class: 'pill quiet sm', type: 'button', text: 'Withdraw ' + usd(String(ready)) });
      w.disabled = !mine || ready <= 0n; if (!mine) w.title = 'Connect the wallet that owns this agent to withdraw.';
      w.addEventListener('click', async () => {
        const err = (x, cls = 'err') => { $('#d-werr').className = cls; $('#d-werr').textContent = x; };
        w.disabled = true;
        try {
          const from = await connect(); if (from.toLowerCase() !== D.owner.toLowerCase()) throw new Error('Connect the wallet that owns this agent (' + short(D.owner) + ').');
          const h = await sendTx(from, a.wallet, cfg.selectors.withdraw + word(cfg.usdg) + word(D.owner) + uintWord(ready));
          err(`Sent: ${usd(String(ready))} from ${a.name} to ${short(D.owner)}. Transaction ${short(h)}. The figures here catch up within about a minute.`, 'ok'); setTimeout(() => load(D.owner), 65_000);
        } catch (e) { err(explain(e)); w.disabled = false; }
      });
      return el('tr', {}, td(el('span', {}, el('a', { href: '/a/' + a.id, text: a.name }), a.upgrade && a.status !== 'retired' ? el('a', { class: 'chip', href: '/a/' + a.id + '#upgrade', style: 'margin-left:8px', text: 'Upgrade' }) : a.harness ? el('span', { class: 'chip', style: 'margin-left:8px', text: 'New harness' }) : '')), td(el('span', { class: 'st', text: a.status === 'live' ? 'Live' : a.status === 'paused' ? 'Paused' : a.status === 'retired' ? 'Retired' : a.status })), td(usd(a.price), 'num'), td(String(a.runs), 'num'), td(usd(s.income), 'num'), td(usd(s.profit), 'num'), td(usd(String(ready)), 'num'), td(w));
    }));
    $('#d-cust').replaceChildren(...(D.customers.length ? D.customers.map((c) => el('tr', {}, td(el('span', { class: 'who' }, who(c))), td(String(c.runs), 'num'), td(usd(c.paid), 'num'), td(String(c.agents), 'num'), td(stamp(c.last)))) : [el('tr', {}, el('td', { colspan: '5', class: 'note', text: 'No paid runs yet.' }))]));
    $('#d-recent').replaceChildren(...(D.recent.length ? D.recent.map((r) => el('tr', {}, td(stamp(r.created_at)), td(el('a', { href: '/a/' + r.agent_id, text: r.agent || '#' + r.agent_id })), td(el('span', { class: 'who' }, who(r))), td(usd(r.paid), 'num'), td((OUT[r.outcome] || r.status) + (r.stars ? ' · ' + '★'.repeat(r.stars) : '')), td(r.has_receipt ? el('a', { href: '/r/' + r.run, target: '_blank', rel: 'noopener', text: 'Receipt' }) : ''))) : [el('tr', {}, el('td', { colspan: '6', class: 'note', text: 'No paid runs yet.' }))]));
  }
  async function load(owner) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(owner)) { say('That is not a wallet address.', 'err'); return; }
    say('Loading…');
    const r = await api('/api/owners/' + owner);
    if (!r.ok) { say(r.data.error || 'That could not be loaded. Try again in a moment.', 'err'); return; }
    D = r.data; $('#d-owner').value = D.owner; draw();
  }
  $('#d-connect').addEventListener('click', async () => { try { me = await connect(); $('#d-connect').textContent = short(me); await load(me); } catch (e) { say(explain(e), 'err'); } });
  const view = () => load($('#d-owner').value.trim());
  $('#d-view').addEventListener('click', view); $('#d-owner').addEventListener('keydown', (e) => { if (e.key === 'Enter') view(); });
  const asked = new URLSearchParams(location.search).get('owner');
  if (asked) await load(asked);
  // A wallet this site is already connected to is shown straight away; nothing is asked of the wallet for that.
  else try { const got = await eth()?.request({ method: 'eth_accounts' }); if (got && got[0]) { me = got[0]; $('#d-connect').textContent = short(me); await load(me); } } catch {}
}

({ create: pageCreate, floor: pageFloor, agent: pageAgent, lock: pageLock, dashboard: pageDashboard, inbox: pageInbox, job: pageJob, shop: pageShop })[document.body.dataset.page]?.().catch(() => {});

// ---- the tool shelf: paid tools anyone can list and any builder can add ----
if ($('#shelf-page')) {
  const say = (t, cls = 'err') => { const e = $('#sh-ferr'); e.className = cls; e.textContent = t; };
  const sign = async (from, message) => eth().request({ method: 'personal_sign', params: ['0x' + [...new TextEncoder().encode(message)].map((v) => v.toString(16).padStart(2, '0')).join(''), from] });
  const need = async (who) => { const from = await connect(); if (from.toLowerCase() !== who.toLowerCase()) throw new Error('Connect the wallet the tool is paid at (' + short(who) + ') to sign this.'); return from; };
  const load = async () => {
    const r = await api('/api/shelf', null, {}, { cache: 'no-store' }), list = r.ok ? r.data.tools || [] : []; // (fresh, so a listing just made or removed shows at once)
    $('#sh-empty').hidden = !!list.length;
    $('#sh-list').replaceChildren(...list.map((t) => el('article', { class: 'glass pad stack' },
      el('h3', { text: t.name }), el('p', { class: 'note', text: t.description }),
      el('div', { class: 'chips' }, el('span', { class: 'chip hot', text: usd(t.price) + ' a call' }), el('span', { class: 'chip', text: t.host }), el('span', { class: 'chip', text: 'Paid to ' + short(t.pay_to) })),
      el('div', { class: 'row' }, el('a', { class: 'pill quiet sm', href: '/create?tool=' + t.id, text: 'Build an agent with it' }),
        el('button', { type: 'button', class: 'pill quiet sm', text: 'Take it off', title: 'Only the wallet that listed it can', onclick: async (e) => {
          const b = e.currentTarget, err = $('#sh-err'); err.textContent = ''; b.disabled = true;
          try {
            const path = '/api/shelf/' + t.id + '/remove', first = await api(path, { prepare: true });
            if (!first.ok) throw new Error(first.data.error || 'That did not go through.');
            const from = await need(first.data.sign_with), signature = await sign(from, first.data.message);
            const done = await api(path, { time: first.data.time, signature });
            if (!done.ok) throw new Error(done.data.error || 'That did not go through.');
            await load();
          } catch (x) { err.textContent = explain(x); }
          b.disabled = false;
        } })),
      el('p', { class: 'note', text: 'Already have an agent? Open its page, then Change what it does, then Add from the shelf.' }),
      el('details', { ontoggle: async (e) => {
        const d = e.currentTarget, out = d.querySelector('div'); if (!d.open || d.dataset.got) return; d.dataset.got = '1';
        const r = await api('/api/shelf/' + t.id, null, {}, { cache: 'no-store' });
        if (!r.ok) { delete d.dataset.got; out.replaceChildren(el('p', { class: 'note', text: 'That could not be read just now.' })); return; }
        const x = r.data;
        out.replaceChildren(
          el('p', { class: 'note', text: x.calls ? `Paid ${usd(x.earned)} over ${x.delivered} ${x.delivered === 1 ? 'call' : 'calls'}, by ${x.agents} ${x.agents === 1 ? 'agent' : 'agents'}.` + (x.calls > x.delivered ? ` ${x.calls - x.delivered} more were paid for and not answered.` : '') : 'No agent has called it yet.' }),
          ...(x.payments || []).map((p) => el('p', { class: 'note' }, new Date(p.at).toLocaleString() + ' · ' + usd(p.amount) + ' · ' + p.status + ' · ', el('a', { href: '/r/' + p.run, text: 'receipt' }))));
      } }, el('summary', { class: 'note', text: 'What it has earned' }), el('div', { class: 'stack' })))));
  };
  load();
  $('#sh-form').addEventListener('submit', async (e) => {
    e.preventDefault(); const b = $('#sh-go'); if (b.disabled) return; b.disabled = true; say('');
    try {
      const want = { name: $('#sh-name').value.trim(), description: $('#sh-desc').value, url: $('#sh-url').value.trim(), method: $('#sh-method').value, ...($('#sh-example').value.trim() ? { example: $('#sh-example').value.trim() } : {}) };
      b.replaceChildren(el('span', { class: 'spin' }), ' Asking your tool what it charges…');
      const first = await api('/api/shelf', { prepare: true, ...want });
      if (!first.ok) throw new Error(first.data.error || 'That did not go through. Try again.');
      b.replaceChildren(el('span', { class: 'spin' }), ' Sign in your wallet…');
      const from = await need(first.data.sign_with), signature = await sign(from, first.data.message);
      b.replaceChildren(el('span', { class: 'spin' }), ' Listing…');
      const done = await api('/api/shelf', { ...want, time: first.data.time, signature });
      if (!done.ok) throw new Error(done.data.error || 'That did not go through. Try again.');
      say('Listed at ' + usd(done.data.tool.price) + ' a call. Builders can add it now.', 'ok'); e.target.reset(); await load();
    } catch (x) { say(explain(x)); }
    b.disabled = false; b.textContent = 'List it';
  });
}

// ---- a shop: everything one builder sells ----
async function pageShop() {
  const key = decodeURIComponent(location.pathname.split('/')[2] || '');
  const say = (t, cls = 'err') => { const e = $('#sp-ferr'); e.className = cls; e.textContent = t; };
  const sign = async (from, message) => eth().request({ method: 'personal_sign', params: ['0x' + [...new TextEncoder().encode(message)].map((v) => v.toString(16).padStart(2, '0')).join(''), from] });
  let S = null;
  const mine = (w) => !!w && !!S && String(w).toLowerCase() === S.shop.owner.toLowerCase();
  const owned = () => { $('#sp-own').hidden = false; $('#sp-claim').hidden = true; $('#sp-own-h').textContent = S.shop.named ? 'Change it.' : 'Name it.'; if (S.shop.named && !$('#sp-slug').value) { $('#sp-slug').value = S.shop.slug; $('#sp-title').value = S.shop.name; $('#sp-blurb').value = S.shop.about; } };
  const load = async (k) => {
    const r = await api('/api/shops/' + encodeURIComponent(k), null, {}, { cache: 'no-store' });
    if (!r.ok) { $('#sp-name').textContent = 'No shop here.'; $('#sp-about').replaceChildren(r.data.error || 'There is no shop at that address.', ' ', el('a', { href: '/floor', text: 'See every agent on the Market.' })); return false; }
    S = r.data; const sh = S.shop, t = S.totals;
    document.title = (sh.name || 'Shop ' + short(sh.owner)) + ' · Zero Lux';
    $('#sp-lbl').textContent = sh.named ? 'Shop' : 'Shop · not named yet';
    $('#sp-name').textContent = sh.name || 'Shop of ' + short(sh.owner);
    $('#sp-about').textContent = sh.about || (sh.named ? '' : 'Every agent this wallet sells on Zero Lux.');
    $('#sp-chips').replaceChildren(
      el('span', { class: 'chip hot', text: t.live + (t.live === 1 ? ' agent taking runs' : ' agents taking runs') }),
      t.rating ? el('span', { class: 'chip', text: `★ ${t.rating.toFixed(1)} (${t.reviews})` }) : '',
      el('a', { class: 'chip', href: '/dashboard?owner=' + sh.owner, text: 'Owner ' + short(sh.owner), title: 'This owner\'s public sales figures' }));
    const list = [...S.agents].sort((a, b) => (b.status === 'live') - (a.status === 'live') || b.runs - a.runs || b.id - a.id);
    $('#sp-list').replaceChildren(...(list.length ? list.map((a) => {
      const card = el('a', { class: 'unit glass', href: '/a/' + a.id },
        el('div', { class: 'row', style: 'justify-content:space-between' }, el('span', { class: 'rank', text: 'agent ' + a.id }), el('span', { class: 'chip' + (a.status === 'live' ? ' hot' : ''), text: a.status === 'live' ? usd(a.price) + ' a call' : 'Off the line' })),
        el('h3', { text: a.name }), el('p', { text: a.tagline || '' }),
        a.rating?.count || a.free_sample ? el('div', { class: 'row', style: 'gap:6px' }, a.rating?.count ? el('span', { class: 'chip hot', text: stars(a.rating) }) : null, a.free_sample ? el('span', { class: 'chip', text: 'Free sample' }) : null) : null,
        el('div', { class: 'money' }, el('div', {}, el('span', { text: 'Price' }), el('b', { class: 'heat', text: usd(a.price) })), el('div', {}, el('span', { text: 'Runs' }), el('b', { text: String(a.runs) })), el('div', {}, el('span', { text: 'Model' }), el('b', { text: a.model || '' }))));
      card.style.setProperty('--heat', '.3'); return card;
    }) : [el('div', { class: 'empty glass', text: 'Nothing is for sale here right now.' })]));
    $('#sp-share').hidden = false;
    const at = sh.slug || sh.owner.toLowerCase();
    $('#sp-link').value = location.origin + '/s/' + at;
    $('#sp-embed').value = `<script src="${location.origin}/embed.js" data-shop="${at}"></script>`;
    const j = $('#sp-json'); j.href = '/api/shops/' + at; j.textContent = location.host + '/api/shops/' + at;
    return true;
  };
  if (!(await load(key))) return;
  for (const id of ['#sp-link', '#sp-embed']) $(id).addEventListener('focus', (e) => e.target.select());
  $('#sp-claim').hidden = false;
  // A wallet this site is already connected to is recognised without asking anything of it.
  try { const got = await eth()?.request({ method: 'eth_accounts' }); if ((got || []).some(mine)) owned(); } catch {}
  $('#sp-connect').addEventListener('click', async () => {
    try { const from = await connect(); if (!mine(from)) throw new Error('This shop belongs to ' + short(S.shop.owner) + '. Connect that wallet to name it.'); owned(); }
    catch (x) { $('#sp-err').textContent = explain(x); }
  });
  $('#sp-form').addEventListener('submit', async (e) => {
    e.preventDefault(); const b = $('#sp-go'); if (b.disabled) return; b.disabled = true; say('');
    try {
      const want = { owner: S.shop.owner, slug: $('#sp-slug').value.trim().toLowerCase(), name: $('#sp-title').value.trim(), about: $('#sp-blurb').value.trim() };
      b.replaceChildren(el('span', { class: 'spin' }), ' Checking the name…');
      const first = await api('/api/shops', { prepare: true, ...want });
      if (!first.ok) throw new Error(first.data.error || 'That did not go through. Try again.');
      b.replaceChildren(el('span', { class: 'spin' }), ' Sign in your wallet…');
      const from = await connect(); if (!mine(from)) throw new Error('Connect the wallet that owns these agents (' + short(S.shop.owner) + ') to sign this.');
      const signature = await sign(from, first.data.message);
      b.replaceChildren(el('span', { class: 'spin' }), ' Saving…');
      const done = await api('/api/shops', { ...want, time: first.data.time, signature });
      if (!done.ok) throw new Error(done.data.error || 'That did not go through. Try again.');
      history.replaceState(null, '', '/s/' + done.data.shop.slug);
      await load(done.data.shop.slug); owned();
      say('Saved. Your shop is at ' + location.host + '/s/' + done.data.shop.slug, 'ok');
    } catch (x) { say(explain(x)); }
    b.disabled = false; b.textContent = 'Save and sign';
  });
}

// An owner's picture that fails to load, or loads as one flat colour, gives way to the house picture for that agent number.
document.addEventListener('DOMContentLoaded', () => {
  const swap = (img) => { const m = /\/api\/agents\/(\d+)\/photo/.exec(img.getAttribute('src') || ''); if (!m) return; img.classList.remove('own'); img.src = window.zlAvatar(Number(m[1])); };
  const flat = (img) => { try { const c = document.createElement('canvas'); c.width = c.height = 8; const x = c.getContext('2d'); x.drawImage(img, 0, 0, 8, 8); const d = x.getImageData(0, 0, 8, 8).data; let lo = 255, hi = 0; for (let i = 0; i < d.length; i += 4) { const v = (d[i] + d[i + 1] + d[i + 2]) / 3; if (v < lo) lo = v; if (v > hi) hi = v; } return hi - lo < 6; } catch { return false; } };
  const check = (e) => { const img = e.target; if (!(img instanceof HTMLImageElement) || !/\/api\/agents\/\d+\/photo/.test(img.getAttribute('src') || '')) return; if (e.type === 'error' || flat(img)) swap(img); };
  document.addEventListener('load', check, true); document.addEventListener('error', check, true);
  document.querySelectorAll('img').forEach((img) => { if (img.complete && img.getAttribute('src')) check({ target: img, type: img.naturalWidth ? 'load' : 'error' }); });
});
