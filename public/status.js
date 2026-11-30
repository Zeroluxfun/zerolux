// The status page: reads /api/status every 15 seconds while the page is open and draws it.
(() => {
  const $ = (s) => document.querySelector(s);
  const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'text') n.textContent = v; else if (v != null && v !== false) n.setAttribute(k, v); } n.append(...kids.filter((k) => k != null)); return n; };
  const usd = (units) => { const n = Number(units) / 1e6; return '$' + (n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : n.toFixed(n > 0 && n < 0.1 ? 3 : 2)); };
  const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');
  const ago = (t) => { const s = Math.max(0, Math.round((Date.now() - Date.parse(t)) / 1000)); return s < 60 ? s + ' s ago' : s < 3600 ? Math.floor(s / 60) + ' min ago' : s < 86400 ? Math.floor(s / 3600) + ' h ago' : Math.floor(s / 86400) + ' d ago'; };
  const span = (s) => (s == null ? '–' : s < 90 ? s + ' s' : s < 5400 ? Math.round(s / 60) + ' min' : (s / 3600).toFixed(1) + ' h');
  const date = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const WORD = { ok: 'Working', degraded: 'Delayed', down: 'Down', unknown: 'No reading' };
  const HEAD = { ok: ['All systems ', 'working.'], degraded: ['Running, ', 'with delays.'], down: ['Something ', 'is down.'] };
  const GROUP = { customer: 'customers', card: 'customers', agent: 'agents', tool: 'tools', zerolux: 'house', sample: 'house', owner: 'house' };
  let data = null, filter = 'all', seen = null, lastOk = 0, whole = false;
  const SHORT = 15;

  function head(state) {
    const [a, b] = HEAD[state] || ['Not ', 'answering.'];
    $('#s-head').replaceChildren(a, el('span', { class: 'heat', text: b }));
    $('#s-led').dataset.s = state;
  }

  function checks(list) {
    $('#s-checks').replaceChildren(...list.map((c) => el('div', { class: 'ck', 'data-s': c.state },
      el('i', { class: 'led', 'data-s': c.state }), el('b', { text: c.name }), el('span', { class: 'w', text: WORD[c.state] || c.state }), el('span', { class: 'd', text: c.detail }))));
  }

  function uptime(u) {
    const say = (d) => (d.up == null ? date(d.day) + ': before the record began' : `${date(d.day)}: up for ${d.up}% of checks (${d.checks} of ${d.expected})`);
    $('#u-strip').replaceChildren(...u.days.map((d) => {
      const i = el('i', { 'data-u': d.up == null ? null : d.up >= 99.9 ? 'a' : d.up >= 99 ? 'b' : 'c', title: say(d), tabindex: '0', 'aria-label': say(d) });
      const show = () => { $('#u-read').textContent = say(d); };
      i.addEventListener('pointerenter', show); i.addEventListener('focus', show);
      return i;
    }));
    $('#u-pct').textContent = u.last_90_days == null ? 'No checks recorded yet' : `${u.last_90_days}% of checks up since the record began`;
    $('#u-since').textContent = u.since ? 'Record began ' + date(u.since.slice(0, 10)) : 'The record begins with the first check';
  }

  function numbers(s) {
    const t = s.totals, m = s.last_30_days, by = t.by_payer || {}, n = (k) => by[k]?.payments || 0;
    const outside = n('customer') + n('card') + n('agent'), house = n('zerolux') + n('sample') + n('owner');
    $('#m-n').textContent = t.payments.toLocaleString('en-US');
    $('#m-n-s').textContent = `${outside.toLocaleString('en-US')} from customers and agents, ${house.toLocaleString('en-US')} tests, samples and owners`;
    $('#m-paid').textContent = usd(t.paid);
    $('#m-paid-s').textContent = `${usd(t.paid_24h)} in the last 24 hours (${t.payments_24h} ${t.payments_24h === 1 ? 'run' : 'runs'})`;
    $('#m-med').textContent = span(m.median_seconds);
    $('#m-med-s').textContent = m.p90_seconds == null ? 'No runs in the last 30 days' : `Nine in ten within ${span(m.p90_seconds)}, last 30 days`;
    const all = m.delivered + m.refunded + m.kept;
    $('#m-ok').textContent = all ? Math.round((m.delivered / all) * 1000) / 10 + '%' : '–';
    $('#m-ok-s').textContent = all ? `${m.delivered} delivered, ${m.refunded} refunded, ${m.kept} not delivered` : 'No runs in the last 30 days';
    const max = Math.max(1, ...m.daily.map((d) => d.payments));
    $('#d-bars').replaceChildren(...m.daily.map((d) => {
      const say = `${date(d.day)}: ${d.payments} ${d.payments === 1 ? 'run' : 'runs'}, ${usd(d.paid)} paid`;
      const i = el('i', { style: `height:${Math.max(3, (d.payments / max) * 100)}%`, 'data-z': d.payments ? null : '', title: say, tabindex: '0', 'aria-label': say });
      const show = () => { $('#d-read').textContent = say; };
      i.addEventListener('pointerenter', show); i.addEventListener('focus', show);
      return i;
    }));
  }

  const key = (f) => f.type + ':' + f.run + ':' + (f.tool || '') + ':' + f.at;
  function who(f) {
    const line = (a, b) => el('span', { class: 'who' }, el('span', {}, a), b ? el('small', { text: b }) : null);
    if (f.type === 'tool') return line('Paid a tool: ' + f.tool, f.host);
    if (f.kind === 'agent') return line(f.payer_agent_id ? el('a', { href: '/a/' + f.payer_agent_id, text: 'Agent #' + f.payer_agent_id }) : 'Another agent', short(f.payer));
    return line({ customer: 'Customer', card: 'Card customer', owner: 'Its owner', zerolux: 'Zero Lux test', sample: 'Free sample' }[f.kind] || 'Customer', f.kind === 'card' ? 'through our card wallet' : short(f.payer));
  }
  function feed(list, first) {
    const match = list.filter((f) => filter === 'all' || GROUP[f.kind] === filter), rows = whole ? match : match.slice(0, SHORT);
    $('#f-more').hidden = match.length <= SHORT; $('#f-more').textContent = whole ? 'Show the latest ' + SHORT : 'Show all ' + match.length;
    const fresh = new Set(seen && !first ? rows.filter((f) => !seen.has(key(f))).map(key) : []);
    $('#f-rows').replaceChildren(...(rows.length ? rows.map((f) => el('div', { class: 'row5' + (fresh.has(key(f)) ? ' new' : '') },
      el('span', { class: 't', 'data-at': f.at, title: new Date(f.at).toLocaleString(), text: ago(f.at) }),
      el('span', { class: 'ag' }, el('img', { src: window.zlAvatar ? window.zlAvatar(f.agent_id) : '', alt: '', width: 30, height: 30 }), el('a', { href: '/a/' + f.agent_id, text: f.agent || 'Agent #' + f.agent_id })),
      who(f),
      el('span', { class: 'amt', text: usd(f.paid) }),
      el('span', {}, el('span', { class: 'oc', 'data-o': f.outcome, text: { working: 'Working', delivered: 'Delivered', refunded: 'Refunded', kept: 'Not delivered' }[f.outcome] })),
      el('span', { class: 'lk' }, f.has_receipt ? el('a', { href: '/api/runs/' + f.run, text: 'Receipt' }) : null, f.payment_tx ? el('a', { href: data.explorer + '/tx/' + f.payment_tx, rel: 'noopener', target: '_blank', text: 'On chain ↗' }) : null),
    )) : [el('p', { class: 'empty', text: list.length ? 'No payments of this kind among the latest ' + list.length + '.' : 'No payments yet.' })]));
    seen = new Set(list.map(key));
  }

  function draw(first) {
    head(data.state); checks(data.checks); uptime(data.uptime); numbers(data); feed(data.feed, first);
  }
  async function load() {
    try {
      const res = await fetch('/api/status', { cache: 'no-store' });
      if (!res.ok) throw new Error('status ' + res.status);
      const first = !data; data = await res.json(); lastOk = Date.now();
      $('#s-warn').hidden = true; draw(first);
    } catch {
      $('#s-warn').hidden = false; head('none'); $('#s-led').dataset.s = 'down';
    }
  }
  $('#f-pick').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || !data) return;
    filter = b.dataset.f; for (const x of $('#f-pick').children) x.setAttribute('aria-pressed', String(x === b));
    feed(data.feed, true);
  });
  $('#f-more').addEventListener('click', () => { whole = !whole; if (data) feed(data.feed, true); });
  setInterval(() => {
    if (lastOk) $('#s-at').textContent = 'Last checked ' + Math.round((Date.now() - lastOk) / 1000) + ' s ago';
    for (const t of document.querySelectorAll('#f-rows [data-at]')) t.textContent = ago(t.dataset.at);
  }, 1000);
  setInterval(() => { if (!document.hidden) load(); }, 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - lastOk > 15000) load(); });
  load();
})();
