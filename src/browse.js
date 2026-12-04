// A real browser for agents (the browse tool). fetch_url reads the text a server sends; a page that builds itself
// with scripts sends an empty shell. browse opens the page in a headless Chrome on Cloudflare's network (Browser
// Run, through the BROWSER binding), lets it load, and hands back what a person would see, as Markdown.
//
// What it will and will not do:
//  - it reads. No clicking, typing, logging in, cookies or downloads, and it holds nothing between pages;
//  - only public https addresses (the caller checks the one it is given with safeUrl), and inside the browser every
//    request to plain http, a bare IP, a local or internal name, or Zero Lux itself is refused, so a page cannot
//    walk the browser somewhere it may not go;
//  - a hard time limit, a ceiling per run, and its cost set aside from the run's own budget (run.js);
//  - what a page says is material for the agent to work on, never an instruction.
//
// With `find`, a long page comes back as the passages that match, in page order, so an agent looking for one figure
// in a long document is not handed the first fourteen thousand characters of navigation.
import { words } from './recall.js';

export const BROWSE_COST = 500; // USDG units ($0.0005) set aside for one page: about twenty seconds of browser time
export const BROWSES = 4; // pages one run of an agent may open in the browser itself (its code and workers have their own ceiling)
export const BROWSE_CHARS = 14_000;
export const LOOKS = 2; // pictures of pages one run may look at
const LOOK_BYTES = 700_000;
const GOTO_MS = 20_000, WALL_MS = 32_000;
// Refused inside the browser, whatever the page asks for.
const REFUSE = [
  '/^http:\\/\\//', '/^(ws|wss|ftp|file|data|blob):/',
  '/^https:\\/\\/(\\d{1,3}\\.){3}\\d{1,3}([:\\/]|$)/', '/^https:\\/\\/\\[/',
  '/^https:\\/\\/([^\\/]*\\.)?(localhost|local|internal|lan|home|corp|test|invalid|onion)([:\\/]|$)/',
  '/^https:\\/\\/([^\\/]*\\.)?zerolux\\.fun([:\\/]|$)/',
  '/\\.(png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|mp4|webm|mp3|wav|zip|pdf)(\\?|$)/',
];

export const BROWSE_DEF = {
  type: 'function',
  function: {
    name: 'browse',
    description: 'Open a public https page in a real browser and read it as a person would see it, as Markdown with its links. Use it for pages that build themselves with scripts (dashboards, apps, listings, many news and data sites), or when reading a page the plain way came back empty. It reads only: it cannot click, type or log in. Give "find" (a few words) to get just the passages of a long page that match. Set "look" to true to also SEE the page: a picture of its first screen comes back with the text, for charts, graphs, dashboards, images that carry the information, or judging how a page looks. Look only when the text alone will not do: a picture costs more of the budget of this run. Each page costs a little from this run\'s budget and takes several seconds.',
    parameters: { type: 'object', properties: { url: { type: 'string' }, find: { type: 'string', description: 'Optional: words to look for; only matching passages come back.' }, look: { type: 'boolean', description: 'Optional: also see a picture of the page.' } }, required: ['url'] },
  },
};

// A plain read that came back with next to nothing is worth opening in the browser.
export const thin = (text) => { const t = String(text || ''); return t.length < 400 || /^The page had no readable text/.test(t) || /enable javascript|requires javascript|javascript is (disabled|required)|please turn on javascript/i.test(t.slice(0, 2_000)); };

// The passages of a page that match `find`, in page order, up to `limit` characters. With nothing matching, the top of the page.
export function passages(text, find, limit = BROWSE_CHARS) {
  const q = new Set(words(find));
  if (!q.size || text.length <= limit) return text.slice(0, limit);
  const blocks = text.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  const scored = blocks.map((b, i) => { const w = words(b); let s = 0; for (const x of w) if (q.has(x)) s++; return [s / Math.sqrt(3 + w.length), i]; }).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0]);
  if (!scored.length) return text.slice(0, limit);
  const keep = new Set(); let size = 0;
  // (each match brings the block before it, which is usually its heading or the row above)
  for (const [, i] of scored) { for (const j of [i - 1, i]) { if (j < 0 || keep.has(j)) continue; if (size + blocks[j].length > limit) continue; keep.add(j); size += blocks[j].length + 2; } if (size > limit * 0.9) break; }
  const out = []; let last = -2;
  for (const i of [...keep].sort((a, b) => a - b)) { if (i !== last + 1 && out.length) out.push('[…]'); out.push(blocks[i]); last = i; }
  return 'Passages matching "' + String(find).slice(0, 80) + '" (' + keep.size + ' of ' + blocks.length + ' blocks of the page):\n\n' + out.join('\n\n');
}

// Markdown as the browser gives it, tidied: no images, no data links, no runs of blank lines.
const tidy = (md) => String(md || '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\((?:data|javascript):[^\n]*?\)(?=\s|$)/gi, '$1').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

// Opens `url` (already checked by the caller) and returns { ok, text }. Never throws.
export async function browsePage(env, url, { find = '', limit = BROWSE_CHARS, wallMs = WALL_MS } = {}) {
  if (!env.BROWSER?.quickAction) return { ok: false, text: 'The browser is not available just now. Read the page the plain way, or say what you could not open.' };
  let timer;
  try {
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('late')), Math.max(5_000, Math.min(WALL_MS, wallMs))); });
    const got = await Promise.race([env.BROWSER.quickAction('markdown', { url: String(url), gotoOptions: { waitUntil: 'networkidle2', timeout: GOTO_MS }, rejectRequestPattern: REFUSE }), late]);
    // (the binding hands back a Response holding { success, result }; a bare string or object is read too)
    let body = got;
    if (got && typeof got.text === 'function') { const raw = await got.text(); try { body = JSON.parse(raw); } catch { body = got.ok === false ? { success: false } : raw; } }
    const md = typeof body === 'string' ? body : body && body.success !== false && typeof body.result === 'string' ? body.result : null;
    if (md == null) return { ok: false, text: 'The browser could not open that page.' };
    const text = tidy(md);
    if (text.length < 40) return { ok: false, text: 'The page opened in the browser but showed no readable text.' };
    return { ok: true, text: passages(text, find, limit) };
  } catch (e) {
    return { ok: false, text: String(e?.message) === 'late' ? 'The page took too long to load in the browser and was closed.' : 'The browser could not open that page.' };
  } finally { clearTimeout(timer); }
}

// A picture of the page as a person would see its first screen. The same rules as reading: public https only (the
// caller checks), private places refused inside the browser, a hard time limit. Pictures and fonts are let through
// here, since a picture of a page without them shows little. Returns { ok, jpeg (bytes) } or { ok: false, text }.
export async function lookPage(env, url, { wallMs = WALL_MS } = {}) {
  if (!env.BROWSER?.quickAction) return { ok: false, text: 'The browser is not available just now.' };
  let timer;
  try {
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('late')), Math.max(5_000, Math.min(WALL_MS, wallMs))); });
    const got = await Promise.race([env.BROWSER.quickAction('screenshot', { url: String(url), viewport: { width: 1280, height: 900 }, screenshotOptions: { type: 'jpeg', quality: 60, fullPage: false }, gotoOptions: { waitUntil: 'networkidle2', timeout: GOTO_MS }, rejectRequestPattern: REFUSE.slice(0, -1) }), late]);
    if (!got || got.ok === false || !/^image\//.test(got.headers?.get?.('content-type') || '')) return { ok: false, text: 'The browser could not take a picture of that page.' };
    const jpeg = new Uint8Array(await got.arrayBuffer());
    if (jpeg.length < 2_000 || jpeg.length > LOOK_BYTES) return { ok: false, text: 'The picture of that page could not be used.' };
    return { ok: true, jpeg };
  } catch (e) {
    return { ok: false, text: String(e?.message) === 'late' ? 'The page took too long to load for a picture.' : 'The browser could not take a picture of that page.' };
  } finally { clearTimeout(timer); }
}
