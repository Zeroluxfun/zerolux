// An agent's picture as a real 3D object. Each agent number builds its own machine: the core's shape, its finish,
// the rings around it, what rides on them and the colours all come from a hash of the number, so no two match and
// one agent looks the same everywhere. One renderer draws them all; each is drawn once and kept as an image. On the
// Market the object under the pointer turns. Where 3D is not available the flat plates (avatar.js) stay.
import * as T from '/vendor/three.module.min.js';

const Z = window.zlAvatar, S = 640, TAU = Math.PI * 2;
let R, scene, cam, sun, ground, rim, current = null, dead = false;

function init() {
  const c = document.createElement('canvas'); c.width = c.height = S;
  R = new T.WebGLRenderer({ canvas: c, antialias: true, alpha: true, preserveDrawingBuffer: true, powerPreference: 'low-power' });
  R.setPixelRatio(1); R.setSize(S, S, false); R.setClearColor(0x000000, 0);
  R.outputColorSpace = T.SRGBColorSpace; R.toneMapping = T.ACESFilmicToneMapping; R.toneMappingExposure = 1.02;
  R.shadowMap.enabled = true; R.shadowMap.type = T.PCFSoftShadowMap;
  c.addEventListener('webglcontextlost', () => { dead = true; });
  scene = new T.Scene(); cam = new T.PerspectiveCamera(27, 1, 0.1, 60); cam.position.set(3.9, 3.0, 7.3); cam.lookAt(0, -0.3, 0);
  // A dark studio for the polished parts to reflect: one soft box above, two narrow strips and a bar behind, on black.
  // The strips are what draw the bright edges on chrome and black glass.
  const studio = new T.Scene(); studio.background = new T.Color('#060606');
  const panel = (col, x, y, z, w, h, k = 1) => { const m = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ color: new T.Color(col).multiplyScalar(k), side: T.DoubleSide })); m.position.set(x, y, z); m.lookAt(0, 0, 0); studio.add(m); };
  panel('#ffffff', 0, 9, 2, 7, 5, 4.5); panel('#FFF1DC', -9, 3, 4, 1.5, 11, 6); panel('#DCE8FF', 9, 2.5, -2, 1.3, 11, 5); panel('#ffffff', 0, 3.5, -10, 11, 1.1, 3.5); panel('#ffffff', 2, 1, 10, 5, 1.6, 1.1); panel('#050505', 0, -7, 0, 22, 22);
  const pm = new T.PMREMGenerator(R); scene.environment = pm.fromScene(studio, 0.035).texture; pm.dispose();
  scene.add(new T.HemisphereLight('#ffffff', '#222', 0.12));
  const back = new T.DirectionalLight('#ffffff', 1.5); back.position.set(3.5, 4, -6); scene.add(back);
  sun = new T.DirectionalLight('#ffffff', 1.7); sun.position.set(-3.5, 8, 4.5); sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3, near: 1, far: 20 }); sun.shadow.radius = 7; sun.shadow.bias = -0.0005; scene.add(sun);
  // The stand every object sits over: a machined disc with an inlaid ring, lit in the agent's colours.
  ground = new T.Mesh(new T.CylinderGeometry(1.6, 1.68, 0.2, 96), new T.MeshPhysicalMaterial({ color: '#0C0D0C', roughness: 0.2, metalness: 0.75, clearcoat: 1, clearcoatRoughness: 0.12, envMapIntensity: 0.85 }));
  ground.position.y = -1.54; ground.receiveShadow = true; scene.add(ground);
  rim = new T.Mesh(new T.TorusGeometry(1.42, 0.012, 10, 140), new T.MeshBasicMaterial({ toneMapped: false })); rim.rotation.x = Math.PI / 2; rim.position.y = -1.436; scene.add(rim);
}

const mix = (a, b, t) => new T.Color(a).lerp(new T.Color(b), t);

// The object for one agent number.
function build(id) {
  const r = Z.rng(Number(id) * 3 + 11), [, , , hot, hot2] = Z.pal(id), pick = (n) => Math.floor(r() * n), g = new T.Group();
  const finish = pick(4);
  // Four finishes, all without colour of their own. The agent's one accent colour is kept for the small lit parts.
  const body = finish === 0 ? new T.MeshPhysicalMaterial({ color: '#E8E5DD', metalness: 1, roughness: 0.07, clearcoat: 1, clearcoatRoughness: 0.05 })                  // chrome
    : finish === 1 ? new T.MeshPhysicalMaterial({ color: '#ECE9E1', metalness: 0, roughness: 0.3, clearcoat: 0.7, clearcoatRoughness: 0.16 })                        // porcelain
    : finish === 2 ? new T.MeshPhysicalMaterial({ color: '#7D7A74', metalness: 1, roughness: 0.3 })                                                                // titanium
    : new T.MeshPhysicalMaterial({ color: '#08080A', metalness: 0.35, roughness: 0.04, clearcoat: 1, clearcoatRoughness: 0.02, emissive: hot, emissiveIntensity: 0.02 }); // black glass
  const steel = new T.MeshPhysicalMaterial(finish === 0 || finish === 1 ? { color: '#262625', metalness: 1, roughness: 0.24 } : { color: '#DAD7CF', metalness: 1, roughness: 0.1 });
  const glow = new T.MeshBasicMaterial({ color: hot, toneMapped: false }), glow2 = new T.MeshBasicMaterial({ color: hot2, toneMapped: false });
  const add = (geo, mat, into = g) => { const m = new T.Mesh(geo, mat); m.castShadow = true; into.add(m); return m; };
  const core = new T.Group(); g.add(core);
  const kind = pick(10); body.flatShading = [0, 1, 2, 8].includes(kind);
  if (kind === 0) add(new T.IcosahedronGeometry(0.86, pick(2)), body, core);
  else if (kind === 1) { add(new T.OctahedronGeometry(0.95, 0), body, core); add(new T.OctahedronGeometry(0.42, 0), glow, core).rotation.y = Math.PI / 4; core.children[0].scale.set(0.82, 1.15, 0.82); }
  else if (kind === 2) add(new T.DodecahedronGeometry(0.84, 0), body, core);
  else if (kind === 3) { const [p, q] = [[2, 3], [3, 4], [2, 5], [3, 5], [4, 3]][pick(5)]; add(new T.TorusKnotGeometry(0.56, 0.17 + r() * 0.06, 220, 28, p, q), body, core); }
  else if (kind === 4) { const n = 3 + pick(3), sides = [6, 8, 5, 64][pick(4)]; for (let i = 0; i < n; i++) { const t = i / (n - 1), rad = 0.42 + 0.5 * Math.sin(Math.PI * (0.18 + 0.64 * t)) * (0.8 + r() * 0.3); add(new T.CylinderGeometry(rad, rad * (0.86 + r() * 0.1), 1.5 / n - 0.07, sides), i % 2 ? steel : body, core).position.y = -0.7 + t * 1.4; } body.flatShading = sides < 20; steel.flatShading = sides < 20; }
  else if (kind === 5) { add(new T.BoxGeometry(1.12, 1.12, 1.12), body, core); const inner = add(new T.BoxGeometry(0.8, 0.8, 0.8), steel, core); inner.rotation.set(Math.PI / 4, Math.PI / 4, 0); core.rotation.set(0.62, 0.3, 0.2); body.flatShading = true; }
  else if (kind === 6) { const n = 5 + pick(4); for (let i = 0; i < n; i++) { const y = -0.75 + (1.5 * i) / (n - 1), rad = Math.sqrt(Math.max(0.05, 0.84 - y * y)); add(new T.CylinderGeometry(rad, rad, 1.5 / n - 0.06, 72), i === Math.floor(n / 2) ? glow2 : i % 2 ? body : steel, core).position.y = y; } }
  else if (kind === 7) { const n = 3 + pick(4); for (let i = 0; i < n; i++) { const a = (i / n) * TAU, m = add(new T.CapsuleGeometry(0.21, 0.9 + r() * 0.4, 8, 24), i % 2 ? steel : body, core); m.position.set(Math.cos(a) * 0.5, 0, Math.sin(a) * 0.5); } add(new T.SphereGeometry(0.24, 32, 24), glow, core); }
  else if (kind === 8) { add(new T.TetrahedronGeometry(1.02, 0), body, core); add(new T.TetrahedronGeometry(1.02, 0), steel, core).rotation.set(Math.PI, Math.PI / 2, 0); steel.flatShading = true; }
  else { add(new T.TorusGeometry(0.66, 0.24, 36, 96), body, core).rotation.x = Math.PI / 2 - 0.5; add(new T.SphereGeometry(0.3, 40, 28), glow, core); }
  core.rotation.y += r() * TAU;

  // Rings, each tilted its own way; some are cut into arcs, and small parts ride on them.
  const rings = 1 + pick(3);
  for (let i = 0; i < rings; i++) {
    const rad = 1.18 + i * 0.2 + r() * 0.06, tube = [0.018, 0.03, 0.045][pick(3)], hoop = new T.Group(); g.add(hoop);
    hoop.rotation.set(Math.PI / 2 + (r() - 0.5) * 1.5, 0, (r() - 0.5) * 1.3);
    const cuts = pick(3) ? 1 : 2 + pick(3);
    for (let k = 0; k < cuts; k++) { const m = add(new T.TorusGeometry(rad, tube, 14, 160, cuts === 1 ? TAU : TAU / cuts - 0.25), i === 1 ? body : steel, hoop); m.rotation.z = (k / cuts) * TAU; }
    const riders = pick(4), a0 = r() * TAU;
    for (let k = 0; k < riders; k++) { const a = a0 + (k / riders) * TAU, shape = pick(3), m = add(shape === 0 ? new T.SphereGeometry(0.075 + r() * 0.04, 24, 16) : shape === 1 ? new T.BoxGeometry(0.13, 0.13, 0.13) : new T.OctahedronGeometry(0.11, 0), k % 2 ? glow : steel, hoop); m.position.set(Math.cos(a) * rad, Math.sin(a) * rad, 0); }
  }
  // Half of them sit inside a wire cage.
  if (pick(2)) { const cage = new T.LineSegments(new T.EdgesGeometry([new T.IcosahedronGeometry(1.12, 1), new T.OctahedronGeometry(1.25, 0), new T.BoxGeometry(1.75, 1.75, 1.75)][pick(3)]), new T.LineBasicMaterial({ color: '#F1EFE8', transparent: true, opacity: 0.26 })); cage.rotation.set(r(), r(), r()); g.add(cage); }
  g.rotation.y = r() * TAU; g.userData.turn = g.rotation.y;
  rim.material.color.set(hot);
  return g;
}

function clear() {
  if (!current) return;
  scene.remove(current.g); current.g.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); current = null;
}
function show(id) { if (current?.id !== id) { clear(); current = { id, g: build(id) }; scene.add(current.g); } return current.g; }

// The finished picture: a black backdrop, the render, then the agent's tag and checksum.
function paint(ctx, id) {
  const hot = Z.pal(id)[3], w = ctx.canvas.width, k = w / S;
  // Black, with a low pool of light behind the object and the faintest wash of the agent's colour at the floor.
  const bg = ctx.createRadialGradient(w * 0.5, w * 0.42, w * 0.03, w * 0.5, w * 0.5, w * 0.74); bg.addColorStop(0, '#20211F'); bg.addColorStop(0.55, '#111211'); bg.addColorStop(1, '#070807');
  ctx.globalAlpha = 1; ctx.fillStyle = bg; ctx.fillRect(0, 0, w, w);
  const wash = ctx.createRadialGradient(w * 0.5, w * 0.8, 0, w * 0.5, w * 0.8, w * 0.46); wash.addColorStop(0, hot); wash.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.globalAlpha = 0.14; ctx.fillStyle = wash; ctx.fillRect(0, 0, w, w); ctx.globalAlpha = 1;
  ctx.drawImage(R.domElement, 0, 0, w, w);
  const sum = Math.floor(Z.rng(Number(id) + 1)() * 0xffffff).toString(16).toUpperCase().padStart(6, '0');
  ctx.fillStyle = '#F1EFE8'; ctx.textBaseline = 'alphabetic';
  ctx.font = `600 ${19 * k}px ui-monospace,Menlo,monospace`; ctx.globalAlpha = 0.9; ctx.fillText('ZL-' + String(id).padStart(3, '0'), 38 * k, w - 36 * k);
  ctx.font = `400 ${14 * k}px ui-monospace,Menlo,monospace`; ctx.globalAlpha = 0.42; ctx.textAlign = 'right'; ctx.fillText(sum, w - 38 * k, w - 36 * k); ctx.textAlign = 'left'; ctx.globalAlpha = 1;
}

const sheet = document.createElement('canvas'); sheet.width = sheet.height = S; const sctx = sheet.getContext('2d');
function still(id) {
  // A data address, not a blob: the site's content policy allows pictures from itself and data addresses only.
  const g = show(id); g.rotation.y = g.userData.turn; R.render(scene, cam); paint(sctx, id);
  const url = sheet.toDataURL('image/webp', 0.9);
  return url.startsWith('data:image/webp') ? url : sheet.toDataURL('image/jpeg', 0.9);
}

// Every plate on the page is swapped for its render, a few each frame, nearest the top first.
const queue = new Set(), back = new Map(); let busy = false;
const plateOf = (img) => (img.dataset.zl != null ? Number(img.dataset.zl) : Z.ids.get(img.getAttribute('src')) ?? back.get(img.getAttribute('src')));
function scan(root) { for (const img of root.querySelectorAll ? root.querySelectorAll('img') : []) note(img); if (root.tagName === 'IMG') note(root); }
function note(img) {
  const id = Z.ids.get(img.getAttribute('src')); if (id == null) return;
  img.dataset.zl = id;
  if (Z.solid.has(id)) { img.src = Z.solid.get(id); return; }
  queue.add(img); pump();
}
async function pump() {
  if (busy || dead) return; busy = true;
  try {
    if (!R) init();
    while (queue.size && !dead) {
      if (live) { await new Promise((r) => setTimeout(r, 200)); continue; }
      const img = queue.values().next().value; queue.delete(img);
      const id = Number(img.dataset.zl);
      if (!Z.solid.has(id)) { const url = still(id); Z.solid.set(id, url); back.set(url, id); await new Promise((r) => requestAnimationFrame(r)); }
      for (const other of document.querySelectorAll(`img[data-zl="${id}"]`)) if (Z.ids.has(other.getAttribute('src'))) other.src = Z.solid.get(id);
    }
  } catch { dead = true; } finally { busy = false; }
}

// On the Market, the object under the pointer turns in place.
let live = null;
function spin(img) {
  if (dead || live?.img === img || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const id = plateOf(img); if (id == null || !Z.solid.has(id) || !R) return;
  stop();
  const cv = document.createElement('canvas'), px = Math.min(S, Math.round(img.clientWidth * Math.min(2, devicePixelRatio || 1))) || S; cv.width = cv.height = px;
  cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
  img.after(cv); const ctx = cv.getContext('2d'), g = show(id); let last = 0;
  live = { img, cv, raf: 0 };
  const frame = (now) => {
    if (!live || live.img !== img || dead) return;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0; last = now;
    g.rotation.y += dt * 0.9; R.render(scene, cam); paint(ctx, id);
    live.raf = requestAnimationFrame(frame);
  };
  live.raf = requestAnimationFrame(frame);
}
function stop() { if (!live) return; cancelAnimationFrame(live.raf); live.cv.remove(); live = null; pump(); }
document.addEventListener('pointerover', (e) => { const p = e.target.closest?.('.plate'); const img = p?.querySelector('img'); if (img && plateOf(img) != null) spin(img); else if (live && !e.target.closest?.('.mcard')) stop(); });
document.addEventListener('pointerleave', stop);

new MutationObserver((list) => { for (const m of list) { if (m.type === 'attributes') note(m.target); else for (const n of m.addedNodes) if (n.nodeType === 1) scan(n); } })
  .observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
scan(document);
