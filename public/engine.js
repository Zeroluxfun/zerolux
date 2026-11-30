// The hero's instrument: a 3D model of how a payment moves on Zero Lux, drawn in code with three.js.
// Each capsule on the ring is a real agent from the market. A payment arrives at an agent, passes into the wallet
// contract at the centre and leaves three ways: run cost, pledged share, owner. The flow is a replay at each agent's
// real price; the numbers in the panels are read from the chain by /api/agents.
const host = document.getElementById('engine');
if (host) boot().catch(() => host.closest('.console')?.classList.add('flat'));

async function boot() {
  const canvas = host.querySelector('canvas'), tags = host.querySelector('.tags'), lines = host.querySelector('svg');
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [T, market] = await Promise.all([import('/vendor/three.module.min.js'), (window.zlMarket || fetch('/api/agents').then((r) => r.json())).catch(() => null)]);
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); renderer.outputColorSpace = T.SRGBColorSpace;
  renderer.toneMapping = T.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.15;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.PCFSoftShadowMap;
  const scene = new T.Scene(), cam = new T.PerspectiveCamera(32, 1, 0.1, 100), rig = new T.Group(); scene.add(rig);

  // Light, and a small studio for the glossy parts to reflect.
  const studio = new T.Scene(); studio.background = new T.Color('#F3EFE6');
  const panel = (c, x, y, z, w, h) => { const m = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ color: c, side: T.DoubleSide })); m.position.set(x, y, z); m.lookAt(0, 0, 0); studio.add(m); };
  panel('#ffffff', 0, 9, 0, 14, 14); panel('#FFB000', -9, 3, 4, 6, 8); panel('#FF4B1F', 9, 2, -3, 6, 8); panel('#6C5CE7', 0, 1, -10, 10, 5); panel('#0B0B14', 0, -6, 0, 20, 20);
  const pm = new T.PMREMGenerator(renderer); scene.environment = pm.fromScene(studio, 0.04).texture; pm.dispose();
  scene.add(new T.HemisphereLight('#ffffff', '#E9E2D2', 0.9));
  const sun = new T.DirectionalLight('#ffffff', 2.2); sun.position.set(6, 12, 7); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -11, right: 11, top: 11, bottom: -11, near: 1, far: 40 }); sun.shadow.radius = 6; sun.shadow.bias = -0.0004; scene.add(sun);

  const ceramic = new T.MeshPhysicalMaterial({ color: '#FBFAF6', roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.12 });
  const ink = new T.MeshPhysicalMaterial({ color: '#0B0B14', roughness: 0.12, metalness: 0.2, clearcoat: 1, clearcoatRoughness: 0.05 });
  const steel = new T.MeshStandardMaterial({ color: '#C9C4B8', roughness: 0.25, metalness: 0.9 });
  const glow = (c) => new T.MeshBasicMaterial({ color: c, toneMapped: false });
  const HEAT = ['#FFB000', '#FF4B1F', '#C2185B'], OUT = [['Run cost', '#6C5CE7'], ['Pledged share', '#C2185B'], ['Owner', '#0B0B14']];
  const add = (geo, mat, x = 0, y = 0, z = 0, parent = rig) => { const m = new T.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m; };

  // The floor: a shadow catcher with survey rings, a crosshair and tick marks.
  const floor = new T.Mesh(new T.CircleGeometry(13, 96), new T.ShadowMaterial({ opacity: 0.16 })); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; rig.add(floor);
  const lineMat = new T.LineBasicMaterial({ color: '#CFC9BA', transparent: true, opacity: 0.9 });
  const circle = (r, y = 0.01, seg = 128) => { const p = []; for (let i = 0; i <= seg; i++) { const a = (i / seg) * Math.PI * 2; p.push(new T.Vector3(Math.cos(a) * r, y, Math.sin(a) * r)); } return new T.Line(new T.BufferGeometry().setFromPoints(p), lineMat); };
  [2.6, 5.6, 7.6, 9.4].forEach((r) => rig.add(circle(r)));
  const ticks = []; for (let i = 0; i < 72; i++) { const a = (i / 72) * Math.PI * 2, r0 = 9.4, r1 = i % 6 ? 9.6 : 9.95; ticks.push(new T.Vector3(Math.cos(a) * r0, 0.01, Math.sin(a) * r0), new T.Vector3(Math.cos(a) * r1, 0.01, Math.sin(a) * r1)); }
  ticks.push(new T.Vector3(-10.4, 0.01, 0), new T.Vector3(10.4, 0.01, 0), new T.Vector3(0, 0.01, -10.4), new T.Vector3(0, 0.01, 10.4));
  rig.add(new T.LineSegments(new T.BufferGeometry().setFromPoints(ticks), lineMat));

  // The wallet contract: a dark core on a ceramic plinth, the Zero Lux ring around it, and two gimbal rings.
  add(new T.CylinderGeometry(1.5, 1.75, 0.5, 64), ceramic, 0, 0.25, 0); add(new T.CylinderGeometry(1.52, 1.52, 0.09, 64), glow('#FF4B1F'), 0, 0.5, 0);
  add(new T.CylinderGeometry(0.42, 0.85, 1.5, 48), steel, 0, 1.25, 0);
  const core = add(new T.SphereGeometry(1.35, 64, 48), ink, 0, 3.1, 0);
  const ringGeo = new T.TorusGeometry(2.0, 0.1, 20, 160), cols = [], c3 = HEAT.map((h) => new T.Color(h)), pos = ringGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) { const a = (Math.atan2(pos.getY(i), pos.getX(i)) / (Math.PI * 2) + 1) % 1, k = a * 3, i0 = Math.floor(k) % 3, c = c3[i0].clone().lerp(c3[(i0 + 1) % 3], k % 1); cols.push(c.r, c.g, c.b); }
  ringGeo.setAttribute('color', new T.Float32BufferAttribute(cols, 3));
  const halo = add(new T.TorusGeometry(2.0, 0.1, 20, 160), new T.MeshBasicMaterial({ vertexColors: true, toneMapped: false }), 0, 3.1, 0); halo.geometry = ringGeo; halo.castShadow = false; halo.rotation.x = Math.PI / 2 - 0.35;
  const gim1 = add(new T.TorusGeometry(2.5, 0.04, 12, 160), steel, 0, 3.1, 0), gim2 = add(new T.TorusGeometry(2.9, 0.032, 12, 160), ceramic, 0, 3.1, 0);

  // The line: a rail with one capsule per agent, tallest for the ones that have earned the most.
  const R = 5.6, rail = add(new T.TorusGeometry(R, 0.06, 12, 200), steel, 0, 0.55, 0); rail.rotation.x = Math.PI / 2;
  const usd = (n) => '$' + (Number(n || 0) / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const list = (market?.agents || []).slice().sort((a, b) => Number(b.stats?.income || 0) - Number(a.stats?.income || 0)).slice(0, 14);
  while (list.length < 10) list.push({ id: 0, name: 'Your agent', price: 1e6, stats: {} });
  const top = Math.max(1, ...list.map((a) => Number(a.stats?.income || 0)));
  const units = list.map((a, i) => {
    const g = new T.Group(), ang = (i / list.length) * Math.PI * 2, k = Math.sqrt(Number(a.stats?.income || 0) / top), h = 0.5 + k * 1.3, paid = Number(a.stats?.income || 0) > 0;
    add(new T.CylinderGeometry(0.36, 0.44, 0.16, 32), steel, 0, 0.08, 0, g); add(new T.CapsuleGeometry(0.3, h, 8, 24), ceramic, 0, 0.3 + h / 2 + 0.16, 0, g);
    add(new T.CylinderGeometry(0.312, 0.312, 0.12, 32), paid ? glow(HEAT[i % 3]) : steel, 0, 0.5 + h * 0.7, 0, g); add(new T.SphereGeometry(0.075, 16, 12), ink, 0, 0.72 + h, 0.27, g);
    g.userData = { ang, h, a, pop: 0 }; rig.add(g); return g;
  });
  // Where money leaves: three docks on the outer ring.
  const docks = OUT.map(([name, c], i) => { const ang = Math.PI * (0.12 + i * 0.28), g = new T.Group(); add(new T.BoxGeometry(1.1, 0.4, 1.1), ceramic, 0, 0.2, 0, g); add(new T.BoxGeometry(0.8, 0.1, 0.8), glow(c), 0, 0.45, 0, g); g.position.set(Math.cos(ang) * 7.6, 0, Math.sin(ang) * 7.6); g.rotation.y = -ang; g.userData = { name, c, ang }; rig.add(g); return g; });

  // Payments: a bead of light in, then three beads out.
  const beadGeo = new T.SphereGeometry(0.14, 16, 12), beads = [];
  const fly = (from, to, color, lift, dur, done) => { const m = new T.Mesh(beadGeo, glow(color)); rig.add(m); beads.push({ m, from: from.clone(), to: to.clone(), lift, t: 0, dur, done }); };
  const unitTop = (u) => new T.Vector3(u.position.x, u.position.y + 0.85 + u.userData.h, u.position.z), CY = 3.1, CORE = new T.Vector3(0, CY, 0);
  const say = document.getElementById('e-log'); let turn = 0;
  const payment = () => {
    const u = units[turn++ % units.length], a = u.userData.a, ang = u.userData.ang, from = new T.Vector3(Math.cos(ang) * 11.5, 0.3, Math.sin(ang) * 11.5);
    if (say) say.textContent = 'Replay · ' + a.name + ' · ' + usd(a.price) + ' paid in USDG';
    fly(from, unitTop(u), '#FF4B1F', 1.2, 0.9, () => { u.userData.pop = 1; fly(unitTop(u), CORE, '#FFB000', 1.6, 0.8, () => { pulse = 1; docks.forEach((d, i) => fly(CORE, new T.Vector3(d.position.x, 0.6, d.position.z), d.userData.c, 2.4, 1.0 + i * 0.12)); }); });
  };
  let pulse = 0;

  // Labels with leader lines, placed from the 3D positions each frame.
  const mk = (cls, html) => { const d = document.createElement('div'); d.className = 'tag ' + cls; d.innerHTML = html; tags.append(d); const l = document.createElementNS('http://www.w3.org/2000/svg', 'path'); lines.append(l); return { d, l }; };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const marks = [{ ...mk('k', '<b>Wallet contract</b><span>Counts every payment</span>'), at: () => new T.Vector3(0, core.position.y + 1.4, 0), dx: -190, dy: -70 },
    ...docks.map((d, i) => ({ ...mk('', '<b>' + d.userData.name + '</b>'), at: () => new T.Vector3(d.position.x, 0.6, d.position.z), dx: 40 + i * 6, dy: -40 })),
    { ...mk('a', ''), at: () => unitTop(units[star]), dx: 46, dy: -58, star: true }];
  let star = 0, starAt = 0;
  const v = new T.Vector3(); let W = 1, H = 1;
  const place = (t) => {
    if (t - starAt > 3.2) { starAt = t; star = (star + 1) % Math.min(units.length, 6); }
    for (const mrk of marks) {
      if (mrk.star) { const a = units[star].userData.a; const html = '<b>' + esc(a.name) + '</b><span>' + usd(a.price) + ' a call · ' + (a.runs || 0) + ' paid runs</span>'; if (mrk.html !== html) mrk.d.innerHTML = mrk.html = html; }
      v.copy(mrk.at()); rig.localToWorld(v); v.project(cam); const x = (v.x * 0.5 + 0.5) * W, y = (-v.y * 0.5 + 0.5) * H;
      const lx = Math.max(8, Math.min(W - 190, x + mrk.dx)), ly = Math.max(8, Math.min(H - 50, y + mrk.dy));
      mrk.d.style.transform = 'translate(' + lx.toFixed(1) + 'px,' + ly.toFixed(1) + 'px)';
      mrk.l.setAttribute('d', 'M' + x.toFixed(1) + ' ' + y.toFixed(1) + ' L' + (lx + (mrk.dx < 0 ? 150 : 0)).toFixed(1) + ' ' + (ly + 14).toFixed(1));
    }
  };

  // Controls: turntable, labels, exploded view, and drag to turn.
  const state = { spin: !calm, labels: true, open: 0, openTo: 0, yaw: 0.6, tilt: 0 };
  document.querySelectorAll('[data-engine]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.engine, on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', String(on));
    if (k === 'spin') state.spin = on; if (k === 'labels') { state.labels = on; host.classList.toggle('bare', !on); } if (k === 'open') state.openTo = on ? 1 : 0;
  }));
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, yaw: state.yaw }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => { if (drag) state.yaw = drag.yaw + (e.clientX - drag.x) * 0.008; });
  canvas.addEventListener('pointerup', () => { drag = null; }); canvas.addEventListener('pointercancel', () => { drag = null; });

  const size = () => { W = host.clientWidth; H = host.clientHeight; renderer.setSize(W, H, false); cam.aspect = W / H; const far = W / H < 0.9 ? 27 : W / H < 1.2 ? 22 : 19.5; cam.position.set(0, far * 0.5, far); cam.lookAt(0, 1.7, 0); cam.updateProjectionMatrix(); lines.setAttribute('viewBox', '0 0 ' + W + ' ' + H); };
  new ResizeObserver(size).observe(host); size();
  let seen = true; new IntersectionObserver((es) => { seen = es[0].isIntersecting; }).observe(host);
  let last = 0, clock = 0, next = 0.6, cost = 0, frames = 0, light = false;
  const frame = (now) => {
    requestAnimationFrame(frame); const dt = last ? Math.max(0, Math.min(0.05, (now - last) / 1000)) : 0; last = now; if (!seen || document.hidden) return; clock += dt;
    if (state.spin && !drag) state.yaw += dt * 0.12; rig.rotation.y = state.yaw;
    state.open += (state.openTo - state.open) * Math.min(1, dt * 4); const o = state.open;
    units.forEach((u) => { const r = R + o * 2.2, d = u.userData; u.position.set(Math.cos(d.ang) * r, o * 0.9 * (0.4 + (d.h / 2.2)), Math.sin(d.ang) * r); d.pop = Math.max(0, d.pop - dt * 2.4); const s = 1 + d.pop * 0.22; u.scale.set(s, s, s); });
    core.position.y = halo.position.y = gim1.position.y = gim2.position.y = 3.1 + o * 1.6;
    gim1.rotation.set(clock * 0.5, clock * 0.3, 0); gim2.rotation.set(1.2 + clock * 0.22, 0, clock * 0.4); halo.rotation.z = clock * 0.6;
    pulse = Math.max(0, pulse - dt * 1.8); const hs = 1 + pulse * 0.16; halo.scale.set(hs, hs, hs);
    if (!calm && clock > next) { next = clock + 2.6; payment(); }
    for (let i = beads.length - 1; i >= 0; i--) { const b = beads[i]; b.t += dt / b.dur; const k = Math.min(1, b.t), e = k * k * (3 - 2 * k); b.m.position.lerpVectors(b.from, b.to, e); b.m.position.y += Math.sin(Math.PI * e) * b.lift; if (k >= 1) { rig.remove(b.m); beads.splice(i, 1); if (b.done) b.done(); } }
    const t0 = performance.now(); renderer.render(scene, cam); if (state.labels) place(clock);
    // A machine that cannot keep up gets a lighter picture: no shadows and one pixel per pixel.
    cost = cost * 0.9 + (performance.now() - t0) * 0.1; if (!light && ++frames > 40 && cost > 28) { light = true; renderer.shadowMap.enabled = false; sun.castShadow = false; renderer.setPixelRatio(1); size(); }
  };
  host.classList.add('on'); requestAnimationFrame(frame);
}
