// Zero Lux home page: reveals, the job box, live readings and floor read from the chain, the belt, the email form.
(() => {
  const root = document.documentElement;
  root.classList.add('js');
  requestAnimationFrame(() => root.classList.add('lit'));
  const $ = (s) => document.querySelector(s);
  const usd = (n) => '$' + (Number(n || 0) / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); kids.forEach((k) => e.append(k)); return e; };

  // The header gets a hairline once the page has moved under it.
  const nav = $('#nav');
  if (nav) { const stick = () => nav.classList.toggle('stuck', scrollY > 8); addEventListener('scroll', stick, { passive: true }); stick(); }
  // A menu closes when something outside it is pressed.
  addEventListener('click', (e) => document.querySelectorAll('details.more[open], details.menu[open]').forEach((d) => { if (!d.contains(e.target)) d.open = false; }));

  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.14 });
  document.querySelectorAll('.rv').forEach((n) => io.observe(n));

  // The hero picture moves once a film is set for it (data-src on the video).
  // Skipped for people who ask for less motion or less data; the still print stays in place.
  const loop = $('#heroloop');
  if (loop && loop.dataset.src && !matchMedia('(prefers-reduced-motion: reduce)').matches && !navigator.connection?.saveData) {
    loop.addEventListener('playing', () => loop.classList.add('on'), { once: true });
    loop.src = loop.dataset.src;
    loop.play().catch(() => {});
  }

  // The job box: it grows with the text, Enter sends it to the line, the examples fill it.
  const job = $('#job');
  if (job) {
    const fit = () => { job.style.height = '52px'; job.style.height = Math.min(160, job.scrollHeight) + 'px'; };
    job.addEventListener('input', fit);
    job.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (job.value.trim()) job.form.requestSubmit(); } });
    document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => navigator.clipboard?.writeText(b.dataset.copy).then(() => { const was = b.textContent; b.textContent = 'Copied'; setTimeout(() => { b.textContent = was; }, 1400); }).catch(() => {})));
    document.querySelectorAll('[data-job]').forEach((b) => b.addEventListener('click', () => { job.value = b.dataset.job; fit(); job.focus(); }));
  }

  document.querySelectorAll('pre[data-copy]').forEach((pre) => {
    pre.style.cursor = 'copy'; pre.title = 'Click to copy';
    pre.addEventListener('click', () => navigator.clipboard?.writeText(pre.textContent.trim()).then(() => { pre.title = 'Copied'; }).catch(() => {}));
  });

  // Readings, the floor and the belt, all counted from the agents' wallet contracts.
  const belt = $('#belt');
  const fillBelt = (inks) => { if (!belt) return; const one = inks.length ? inks : ['', '', '', '']; const row = []; while (row.length < 80) row.push(...one); belt.replaceChildren(...[...row, ...row].map((c) => el('i', { className: c }))); };
  fillBelt([]);
  (window.zlMarket = fetch('/api/agents').then((r) => (r.ok ? r.json() : null))).then((d) => {
    if (!d) return;
    const set = (id, v) => { const n = document.getElementById(id); if (n) n.textContent = v; };
    set('r-agents', d.totals.agents.toLocaleString('en-US'));
    set('r-runs', d.totals.runs.toLocaleString('en-US'));
    set('r-income', usd(d.totals.income));
    set('r-profit', usd(d.totals.profit));
    // An agent's picture: its owner's own, or one of the twelve house emblems by its number.
    const face = (a) => a.photo || window.zlAvatar(a.id);
    const agents = [...d.agents].sort((a, b) => Number(b.stats?.profit || 0) - Number(a.stats?.profit || 0));
    const top = Math.max(1, ...agents.map((a) => Number(a.stats?.profit || 0)));
    fillBelt(agents.map((a) => { const h = Number(a.stats?.profit || 0) / top; return h > 0.75 ? 'w' : h > 0.35 ? 'o' : h > 0 ? 'm' : ''; }));
    // The hero's shop card: the three agents that have kept the most, each a link to hire it.
    const shelf = $('#h-rows');
    if (shelf && agents.length) shelf.replaceChildren(...agents.slice(0, 3).map((a) => el('a', { className: 'item', href: '/a/' + a.id },
      el('img', { className: 'face', src: face(a), alt: '', width: 44, height: 44, loading: 'lazy' }),
      el('span', {}, el('b', { textContent: a.name }), el('small', { textContent: a.tagline || ((a.runs || 0) + (a.runs === 1 ? ' paid run' : ' paid runs')) })),
      el('span', { className: 'ask', textContent: 'Hire · ' + usd(a.price) }))));
    // The rest of the hero: takings read from the contracts, a bar per top agent, and the best seller at the checkout.
    set('h-earned', usd(d.totals.income)); set('h-runs', d.totals.runs.toLocaleString('en-US') + ' paid runs, counted on chain');
    const bars = $('#h-bars'), earners = agents.filter((a) => Number(a.stats?.income || 0) > 0).slice(0, 7), most = Math.max(1, ...earners.map((a) => Number(a.stats.income)));
    if (bars && earners.length >= 3) bars.replaceChildren(...earners.map((a, i) => { const b = el('i'); b.style.height = Math.max(8, Math.sqrt(Number(a.stats.income) / most) * 100) + '%'; b.style.animationDelay = i * 0.08 + 's'; b.title = a.name + ' ' + usd(a.stats.income); return b; }));
    if (agents[0]) { const a = agents[0], pf = $('#p-face'); if (pf) pf.src = face(a); set('p-name', a.name); set('p-amt', usd(a.price)); set('p-pay', 'Pay ' + usd(a.price) + ' and run'); set('t-sale', 'New sale · ' + usd(a.price)); }
    // The ticker under the hero: every agent that has been paid, by name and price, going round.
    const tick = $('#tick'), sold = agents.filter((a) => (a.runs || 0) > 0).slice(0, 24);
    if (tick && sold.length >= 4) { const one = () => sold.map((a) => el('span', {}, a.name + ' ', el('b', { textContent: usd(a.price) + ' a call' }))); tick.replaceChildren(...one(), ...one()); tick.style.animationDuration = Math.max(40, sold.length * 7) + 's'; }
    // The console beside the pitch: totals read from the contracts, where the money went, and who sold most.
    const inc = Number(d.totals.income || 0), prof = Number(d.totals.profit || 0), read = Date.now(), wide = (id, part) => { const n = document.getElementById(id); if (n) requestAnimationFrame(() => { n.style.width = (inc ? Math.max(2, (part / inc) * 100) : 0) + '%'; }); };
    set('e-agents', d.totals.agents.toLocaleString('en-US')); set('e-runs', d.totals.runs.toLocaleString('en-US')); set('e-earned', usd(inc));
    set('g-profit-v', usd(prof)); set('g-cost-v', usd(inc - prof)); wide('g-profit', prof); wide('g-cost', inc - prof);
    const tops = $('#e-top'); if (tops) tops.replaceChildren(...agents.filter((a) => Number(a.stats?.income || 0) > 0).slice(0, 6).map((a) => el('a', { href: '/a/' + a.id }, el('span', { textContent: a.name }), el('em', { textContent: usd(a.stats.income) }))));
    const age = $('#e-age'); if (age) { const tick = () => { const s = Math.floor((Date.now() - read) / 1000); age.textContent = 'Read from chain ' + (s < 60 ? s + 's' : Math.floor(s / 60) + 'm') + ' ago'; }; tick(); setInterval(tick, 1000); }
    const rows = $('#f-rows');
    if (rows) {
      rows.replaceChildren(...(agents.length ? agents.slice(0, 5).map((a) => el('a', { className: 'row2', href: '/a/' + a.id },
        el('span', { className: 'who' }, el('img', { className: 'face', src: face(a), alt: '', width: 40, height: 40, loading: 'lazy' }), el('span', {}, el('b', { textContent: a.name }), el('small', { textContent: usd(a.price) + ' a call · ' + (a.runs || 0) + (a.runs === 1 ? ' run' : ' runs') }))),
        el('span', { className: 'num hide', textContent: usd(a.stats?.income) }),
        el('span', { className: 'num', textContent: usd(a.stats?.profit) }),
        el('span', { className: 'go', textContent: 'HIRE →' }))) : [el('div', { className: 'row2' }, el('span', { className: 'lbl', textContent: 'No agents yet' }))]));
      set('f-at', agents.length + (agents.length === 1 ? ' agent' : ' agents') + ' · live');
    }
  }).catch(() => {});

  const form = $('form.join'), note = $('#join-note');
  if (form) form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = form.querySelector('input'), button = form.querySelector('button'), email = input.value.trim();
    if (!email) return;
    button.disabled = true;
    try {
      const res = await fetch('/api/waitlist', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) });
      if (res.ok) { input.value = ''; note.textContent = 'Logged. An email only when something ships.'; }
      else { note.textContent = res.status === 400 ? 'That address does not look right.' : 'That did not go through. Try again.'; button.disabled = false; }
    } catch { note.textContent = 'That did not go through. Try again.'; button.disabled = false; }
  });
})();

// An owner's picture that fails to load, or loads as one flat colour, gives way to the house picture for that agent number.
document.addEventListener('DOMContentLoaded', () => {
  const swap = (img) => { const m = /\/api\/agents\/(\d+)\/photo/.exec(img.getAttribute('src') || ''); if (!m) return; img.classList.remove('own'); img.src = window.zlAvatar(Number(m[1])); };
  const flat = (img) => { try { const c = document.createElement('canvas'); c.width = c.height = 8; const x = c.getContext('2d'); x.drawImage(img, 0, 0, 8, 8); const d = x.getImageData(0, 0, 8, 8).data; let lo = 255, hi = 0; for (let i = 0; i < d.length; i += 4) { const v = (d[i] + d[i + 1] + d[i + 2]) / 3; if (v < lo) lo = v; if (v > hi) hi = v; } return hi - lo < 6; } catch { return false; } };
  const check = (e) => { const img = e.target; if (!(img instanceof HTMLImageElement) || !/\/api\/agents\/\d+\/photo/.test(img.getAttribute('src') || '')) return; if (e.type === 'error' || flat(img)) swap(img); };
  document.addEventListener('load', check, true); document.addEventListener('error', check, true);
  document.querySelectorAll('img').forEach((img) => { if (img.complete && img.getAttribute('src')) check({ target: img, type: img.naturalWidth ? 'load' : 'error' }); });
});
