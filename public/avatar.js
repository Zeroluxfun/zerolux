// An agent's picture when its owner has not uploaded one: a technical plate drawn from the agent's number, so every
// agent gets its own and it is the same everywhere. No two numbers give the same plate: the palette, the core's shape,
// the ring segments, the satellites and the checksum all come from a hash of the number.
(() => {
  // Every plate is the same black sheet with off-white lines. What changes between agents is one accent colour.
  const PAL = [ // [background from, background to, line, accent, accent 2]
    ['#0A0B0A', '#171817', '#D8D5CC', '#FFB000', '#FFD27A'], ['#0A0B0A', '#171817', '#D8D5CC', '#FF4B1F', '#FF8A5C'], ['#0A0B0A', '#171817', '#D8D5CC', '#3CF0C5', '#9BF0CF'], ['#0A0B0A', '#171817', '#D8D5CC', '#FF5FA2', '#FFB3E6'], ['#0A0B0A', '#171817', '#D8D5CC', '#F1EFE8', '#FFFFFF'], ['#0A0B0A', '#171817', '#D8D5CC', '#7BE0FF', '#D6F4FF'], ['#0A0B0A', '#171817', '#D8D5CC', '#5B8CFF', '#A9C2FF'], ['#0A0B0A', '#171817', '#D8D5CC', '#E9C46A', '#FFE9A8'], ['#0A0B0A', '#171817', '#D8D5CC', '#9B7BFF', '#CDBBFF'], ['#0A0B0A', '#171817', '#D8D5CC', '#D7FF5A', '#F0FFB0'], ['#0A0B0A', '#171817', '#D8D5CC', '#FF7A59', '#FFC2B0'], ['#0A0B0A', '#171817', '#D8D5CC', '#E0448F', '#FF9CCB'],
  ];
  const cache = new Map();
  const rng = (seed) => { let a = (seed * 2654435761) >>> 0; return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
  const f = (n) => n.toFixed(1);
  const pt = (r, deg) => [200 + r * Math.cos((deg - 90) * Math.PI / 180), 200 + r * Math.sin((deg - 90) * Math.PI / 180)];
  const arc = (r, a0, a1) => { const [x0, y0] = pt(r, a0), [x1, y1] = pt(r, a1); return 'M' + f(x0) + ' ' + f(y0) + 'A' + r + ' ' + r + ' 0 ' + (a1 - a0 > 180 ? 1 : 0) + ' 1 ' + f(x1) + ' ' + f(y1); };
  const poly = (n, r, rot) => Array.from({ length: n }, (_, i) => pt(r, rot + (i * 360) / n).map(f).join(',')).join(' ');
  function svg(id) {
    const R = rng(Number(id) + 1), [b0, b1, line, hot, hot2] = PAL[(Number(id) * 7 + 3) % PAL.length], sides = 3 + Math.floor(R() * 6), rot = R() * 360, tag = 'ZL-' + String(id).padStart(3, '0');
    const sum = Math.floor(R() * 0xffffff).toString(16).toUpperCase().padStart(6, '0');
    let o = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><defs><linearGradient id="b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="' + b0 + '"/><stop offset="1" stop-color="' + b1 + '"/></linearGradient>'
      + '<radialGradient id="g"><stop offset="0" stop-color="' + hot + '" stop-opacity=".2"/><stop offset="1" stop-color="' + hot + '" stop-opacity="0"/></radialGradient>'
      + '<linearGradient id="c" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="' + hot + '"/><stop offset="1" stop-color="' + hot2 + '"/></linearGradient>'
      + '<pattern id="d" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="10" cy="10" r="1" fill="' + line + '" opacity=".22"/></pattern></defs>'
      + '<rect width="400" height="400" fill="url(#b)"/><rect width="400" height="400" fill="url(#d)"/><circle cx="200" cy="200" r="150" fill="url(#g)"/>';
    // The outer scale: sixty ticks, a longer one every fifth, and one arc of the scale filled in.
    for (let i = 0; i < 60; i++) { const [x0, y0] = pt(168, i * 6), [x1, y1] = pt(i % 5 ? 174 : 181, i * 6); o += '<path d="M' + f(x0) + ' ' + f(y0) + 'L' + f(x1) + ' ' + f(y1) + '" stroke="' + line + '" stroke-width="1.2" opacity="' + (i % 5 ? '.4' : '.8') + '"/>'; }
    const s0 = R() * 360; o += '<path d="' + arc(160, s0, s0 + 40 + R() * 120) + '" stroke="url(#c)" stroke-width="5" fill="none" stroke-linecap="round"/>';
    // Three rings, each cut into its own segments, with satellites wired back to the core.
    [[132, 2.2], [102, 5], [74, 1.6]].forEach(([r, w], k) => {
      o += '<circle cx="200" cy="200" r="' + r + '" fill="none" stroke="' + line + '" stroke-width=".8" opacity=".3"/>';
      let a = R() * 360; const n = 2 + Math.floor(R() * 4);
      for (let i = 0; i < n; i++) { const len = 18 + R() * (300 / n - 20); o += '<path d="' + arc(r, a, a + len) + '" stroke="' + (R() < 0.34 ? 'url(#c)' : line) + '" stroke-width="' + w + '" fill="none" stroke-linecap="round" opacity="' + (k === 1 ? '.95' : '.8') + '"/>'; a += len + 12 + R() * (360 / n - len - 12 > 0 ? 360 / n - len - 12 : 8); }
      const sats = 1 + Math.floor(R() * 3);
      for (let i = 0; i < sats; i++) { const ang = R() * 360, [x, y] = pt(r, ang), [cx, cy] = pt(38, ang), big = R() < 0.4; o += '<path d="M' + f(cx) + ' ' + f(cy) + 'L' + f(x) + ' ' + f(y) + '" stroke="' + line + '" stroke-width=".8" opacity=".45"/><circle cx="' + f(x) + '" cy="' + f(y) + '" r="' + (big ? 7 : 4.5) + '" fill="' + (big ? hot : b0) + '" stroke="' + (big ? b0 : line) + '" stroke-width="2"/>'; }
    });
    // The core: a polygon unique to the number, with a second one turned inside it.
    o += '<polygon points="' + poly(sides, 46, rot) + '" fill="url(#c)" stroke="' + b0 + '" stroke-width="3" stroke-linejoin="round"/><polygon points="' + poly(sides, 24, rot + 180 / sides) + '" fill="' + b0 + '" opacity=".88"/><circle cx="200" cy="200" r="6" fill="' + hot2 + '"/>';
    // Registration marks, the agent's tag, its checksum and a row of signal bars.
    o += '<path d="M22 46V22H46M354 22H378V46M378 354V378H354M46 378H22V354" stroke="' + line + '" stroke-width="2" fill="none" opacity=".7"/><path d="M200 12V26M200 374V388M12 200H26M374 200H388" stroke="' + line + '" stroke-width="1.2" opacity=".6"/>';
    o += '<text x="58" y="370" font-family="ui-monospace,Menlo,monospace" font-size="15" font-weight="700" letter-spacing="2" fill="' + line + '">' + tag + '<tspan font-weight="400" font-size="11" opacity=".7" dx="10">' + sum + '</tspan></text>';
    for (let i = 0; i < 7; i++) { const h = 5 + R() * 22; o += '<rect x="' + (58 + i * 9) + '" y="' + f(346 - h) + '" width="5" height="' + f(h) + '" rx="1.5" fill="' + (i < 3 ? hot : line) + '" opacity="' + (i < 3 ? '1' : '.6') + '"/>'; }
    return o + '</svg>';
  }
  // A picture address for an <img>: the plate for this agent number.
  // Until the 3D object for this number has been rendered (avatar3d.js), the picture is the flat plate; after that it
  // is the render. `ids` lets that script find which pictures on the page are plates, and of which agent.
  const ids = new Map(), solid = new Map();
  const flat = (k) => { if (!cache.has(k)) { cache.set(k, 'data:image/svg+xml,' + encodeURIComponent(svg(k))); ids.set(cache.get(k), k); } return cache.get(k); };
  window.zlAvatar = (id) => { const k = Number(id) || 0; flat(k); wake(); return solid.get(k) || cache.get(k); };
  Object.assign(window.zlAvatar, { ids, solid, flat, rng, pal: (id) => PAL[(Number(id) * 7 + 3) % PAL.length] });
  let woke = false;
  const wake = () => { if (woke || document.body?.dataset.page === 'status') return; woke = true; setTimeout(() => import('/avatar3d.js').catch(() => {}), 0); };
})();
