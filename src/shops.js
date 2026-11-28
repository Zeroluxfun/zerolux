// Shops: one public page for everything a builder sells.
//   GET  /api/shops             the shops that have a name
//   GET  /api/shops/:key        one shop and its agents; :key is a shop's name or its owner's wallet address
//   POST /api/shops             name a shop, or change it (two steps: prepare, then the same fields signed)
//   POST /api/shops/:key/remove take a shop's name away (build key only)
//
// Every wallet that owns an agent has a shop at /s/<its address> without doing anything. Naming it gives it a short
// address (/s/<name>), a title and a few words about the seller. Only the wallet that owns the agents can name its
// shop: it signs a message (no transaction, no gas), good for ten minutes, as for a profile or a shelf listing.
// A shop holds no money and changes nothing about an agent: it is a list read from what is already public.
import { getAddress } from 'viem';
import { json, allow, clientKey, readJson, hasBuildKey } from './line.js';
import { timeOk } from './profile.js';
import { review } from './revise.js';
import { signedBy } from './shelf.js';
import { ownerAgents } from './api.js';

const MAX_SHOPS = 5000;
// Names that would pass for part of the site.
const RESERVED = new Set(['zerolux', 'zero-lux', 'lux', 'admin', 'api', 'app', 'shop', 'shops', 'store', 'market', 'floor', 'official', 'support', 'help', 'docs', 'tools', 'create', 'dashboard', 'factory', 'lock', 'pay', 'security', 'roadmap', 'connect', 'inbox', 'job', 'agent', 'agents', 'null', 'undefined', 'new', 'robinhood', 'stripe', 'visa']);
const isAddress = (s) => /^0x[0-9a-fA-F]{40}$/.test(String(s));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const tidy = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
// A shop's short address: 3 to 30 lower-case letters, digits and hyphens, never one that reads as a wallet address.
export const slugOk = (s) => typeof s === 'string' && /^[a-z0-9](?:[a-z0-9-]{1,28})[a-z0-9]$/.test(s) && !s.includes('--') && !s.startsWith('0x') && !RESERVED.has(s);

// What the owner signs. Text is written as a JSON string so no value can pass for another line.
export const shopMessage = ({ owner, slug, name, about, time }) => [
  'Zero Lux (zerolux.fun): name my shop',
  `Address: zerolux.fun/s/${slug}`,
  `Name: ${JSON.stringify(name)}`,
  `About: ${JSON.stringify(about)}`,
  `Owner: ${owner}`,
  `Time: ${time}`,
  'Signing this costs nothing and moves no money.',
].join('\n');

const face = (row, owner) => ({ owner: getAddress(owner), slug: row?.slug || null, name: row?.name || null, about: row?.about || '', named: !!row, url: 'https://zerolux.fun/s/' + (row?.slug || owner.toLowerCase()), updated_at: row?.updated_at || null });

export async function listShops(env) {
  const rows = (await env.DB.prepare("SELECT s.*, (SELECT COUNT(*) FROM agents a WHERE lower(a.owner) = s.owner AND a.status = 'live') AS live FROM shops s ORDER BY s.created_at DESC LIMIT 200").all().catch(() => ({ results: [] }))).results;
  return json({ shops: rows.filter((r) => r.live > 0).map((r) => ({ ...face(r, r.owner), agents: Number(r.live) })), note: 'Shops that have a name and at least one agent taking runs. GET /api/shops/{name} lists what one sells; every agent there is hired the same way as any other (see /skill.md).' }, 200, { 'cache-control': 'public, max-age=30' });
}

export async function getShop(env, key, deps = {}) {
  key = String(key || '').toLowerCase();
  let row = null, owner = null;
  if (isAddress(key)) { owner = key; row = await env.DB.prepare('SELECT * FROM shops WHERE owner = ?').bind(owner).first().catch(() => null); }
  else if (slugOk(key)) { row = await env.DB.prepare('SELECT * FROM shops WHERE slug = ?').bind(key).first().catch(() => null); owner = row?.owner || null; }
  if (!owner) return json({ error: 'There is no shop at that address.' }, 404);
  const agents = await (deps.agents || ownerAgents)(env, owner);
  if (!row && !agents.length) return json({ error: 'That wallet has no agents for sale.' }, 404);
  const live = agents.filter((a) => a.status === 'live');
  const rated = agents.filter((a) => a.rating?.count), reviews = rated.reduce((n, a) => n + a.rating.count, 0);
  return json({
    shop: face(row, owner), agents,
    totals: { agents: agents.length, live: live.length, runs: agents.reduce((n, a) => n + (a.runs || 0), 0), reviews, rating: reviews ? Math.round((rated.reduce((n, a) => n + a.rating.average * a.rating.count, 0) / reviews) * 10) / 10 : null },
    note: 'Prices are USDG units (six decimals). Hire any agent here at POST /a/{id}/run; one payment buys one run (see /skill.md).',
  }, 200, { 'cache-control': 'public, max-age=30' });
}

export async function nameShop(request, env, deps = {}) {
  const body = await readJson(request, 10_000); if (!body) return json({ error: 'Send JSON.' }, 400);
  if (!(await allow(env, 'shop:' + clientKey(request), 30))) return json({ error: 'That is enough changes for today. Come back tomorrow.' }, 429);
  if (!isAddress(body.owner)) return json({ error: 'Send the wallet address that owns the agents as "owner".' }, 400);
  const owner = String(body.owner).toLowerCase(), slug = String(body.slug ?? '').trim().toLowerCase(), name = tidy(body.name, 40), about = tidy(body.about, 280);
  if (!slugOk(slug)) return json({ error: 'A shop address is 3 to 30 lower-case letters, digits and hyphens, and some names are kept back. Try another.' }, 400);
  if (name.length < 2) return json({ error: 'Give the shop a name of at least two characters.' }, 400);
  if (!(await env.DB.prepare('SELECT 1 FROM agents WHERE lower(owner) = ? LIMIT 1').bind(owner).first())) return json({ error: 'That wallet owns no agents yet. Build one first, then name your shop.' }, 409);
  const taken = await env.DB.prepare('SELECT owner FROM shops WHERE slug = ?').bind(slug).first();
  if (taken && taken.owner !== owner) return json({ error: 'That shop address is taken. Try another.' }, 409);
  const had = await env.DB.prepare('SELECT 1 FROM shops WHERE owner = ?').bind(owner).first();
  if (!had && (await env.DB.prepare('SELECT COUNT(*) AS n FROM shops').first()).n >= MAX_SHOPS) return json({ error: 'No more shops can be named for now.' }, 409);
  const fields = { owner: getAddress(owner), slug, name, about };

  if (body.prepare === true) {
    // The same refusals as an agent's wording, once per shop as worded.
    const mark = 'okshop:' + hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([slug, name, about]))));
    if (!(await env.DB.prepare("SELECT 1 FROM limits WHERE k = ? AND day = '9999-12-31'").bind(mark).first())) {
      if (!(await allow(env, 'shopcheck:' + clientKey(request), 15))) return json({ error: 'That is enough changes for today. Come back tomorrow.' }, 429);
      const spec = { name, tagline: about, input_hint: '', instructions: `A shop page that lists a seller's AI agents. Its address is "${slug}", its name is "${name}", and it says of itself: ${about || '(nothing)'}` };
      let no; try { no = await (deps.review || review)(env, spec); } catch { return json({ error: 'The name could not be checked just now. Try again in a minute.' }, 502); }
      if (no) return json({ error: no }, 422);
      await env.DB.prepare("INSERT OR IGNORE INTO limits (k, day, n) VALUES (?, '9999-12-31', 1)").bind(mark).run();
    }
    const time = new Date().toISOString();
    return json({ ok: true, ...fields, time, sign_with: fields.owner, message: shopMessage({ ...fields, time }) });
  }
  if (!timeOk(body.time)) return json({ error: 'That signature is too old. Press save again.' }, 400);
  if (!(await signedBy(env, fields.owner, shopMessage({ ...fields, time: body.time }), body.signature))) return json({ error: `A shop is named by the wallet that owns its agents (${fields.owner.slice(0, 6)}…${fields.owner.slice(-4)}). Connect that wallet and try again.` }, 403);
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO shops (owner, slug, name, about, signature, signed_at, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
    ON CONFLICT (owner) DO UPDATE SET slug = ?2, name = ?3, about = ?4, signature = ?5, signed_at = ?6, updated_at = ?7`).bind(owner, slug, name, about, String(body.signature), body.time, now).run();
  return json({ ok: true, shop: face({ slug, name, about, updated_at: now }, owner) });
}

// Zero Lux can take a name away (a name that passes for someone else). The agents and the address-based shop stay.
export async function removeShop(request, env, key) {
  if (!(await hasBuildKey(request, env))) return json({ error: 'not found' }, 404);
  key = String(key).toLowerCase();
  const done = await env.DB.prepare('DELETE FROM shops WHERE slug = ?1 OR owner = ?1').bind(key).run();
  return done.meta.changes ? json({ ok: true }) : json({ error: 'There is no shop at that address.' }, 404);
}
