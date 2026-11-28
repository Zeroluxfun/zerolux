// Shops (src/shops.js): the page for everything one builder sells. Naming a shop signed by the owner, reading it by
// name or by address, and who may not name one. Stand-ins only: no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { listShops, getShop, nameShop, removeShop, slugOk, shopMessage } = await import('../src/shops.js');

const seller = privateKeyToAccount(generatePrivateKey()), other = privateKeyToAccount(generatePrivateKey()), nobody = privateKeyToAccount(generatePrivateKey());
function database() {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args) => ({ bind: (...a) => stmt(sql, a), async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; }, async first() { return db.prepare(sql).get(...args) ?? null; }, async all() { return { results: db.prepare(sql).all(...args) }; } });
  return { raw: db, prepare: (sql) => stmt(sql, []) };
}
// An agents table with only what a shop asks of it.
function env(o = {}) {
  const DB = database();
  DB.raw.exec('DROP TABLE IF EXISTS agents; CREATE TABLE agents (id INTEGER PRIMARY KEY, owner TEXT, status TEXT)');
  const own = (id, who, status = 'live') => DB.raw.prepare('INSERT INTO agents (id, owner, status) VALUES (?, ?, ?)').run(id, who.address, status);
  own(1, seller); own(2, seller); own(3, other);
  return { DB, RPC_URL: 'http://127.0.0.1:9', BUILD_KEY: 'k'.repeat(40), ...o };
}
const fine = async () => null;
const goods = async (e, owner) => e.DB.raw.prepare('SELECT id, status FROM agents WHERE lower(owner) = ?').all(owner).map((a) => ({ id: a.id, name: 'Agent ' + a.id, price: '150000', status: a.status, runs: 4, rating: a.id === 1 ? { average: 4.5, count: 2 } : null }));
const post = (body, headers = {}) => new Request('https://zerolux.fun/api/shops', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7', ...headers }, body: JSON.stringify(body) });
const read = async (res) => ({ s: res.status, d: await res.json() });
async function name(e, o = {}, signer = seller, owner = seller) {
  const want = { owner: owner.address, slug: 'north-desk', name: 'North Desk', about: 'Research agents for small funds.', ...o };
  const first = await read(await nameShop(post({ prepare: true, ...want }), e, { review: fine }));
  if (first.s !== 200) return first;
  const signature = await signer.signMessage({ message: first.d.message });
  return read(await nameShop(post({ ...want, time: first.d.time, signature }), e, { review: fine }));
}

test('an owner names their shop and it is read by name and by address', async () => {
  const e = env();
  const done = await name(e);
  assert.equal(done.s, 200); assert.equal(done.d.shop.slug, 'north-desk'); assert.equal(done.d.shop.url, 'https://zerolux.fun/s/north-desk');
  for (const key of ['north-desk', seller.address, seller.address.toLowerCase()]) {
    const got = await read(await getShop(e, key, { agents: goods }));
    assert.equal(got.s, 200);
    assert.equal(got.d.shop.name, 'North Desk'); assert.equal(got.d.shop.named, true); assert.equal(got.d.shop.owner, seller.address);
    assert.deepEqual(got.d.agents.map((a) => a.id), [1, 2]);
    assert.deepEqual(got.d.totals, { agents: 2, live: 2, runs: 8, reviews: 2, rating: 4.5 });
  }
  const list = await read(await listShops(e));
  assert.deepEqual(list.d.shops.map((x) => [x.slug, x.agents]), [['north-desk', 2]]);
});

test('a wallet with agents has a shop at its address before it names one', async () => {
  const e = env(), got = await read(await getShop(e, other.address, { agents: goods }));
  assert.equal(got.s, 200); assert.equal(got.d.shop.named, false); assert.equal(got.d.shop.slug, null);
  assert.equal(got.d.shop.url, 'https://zerolux.fun/s/' + other.address.toLowerCase());
  assert.deepEqual(got.d.agents.map((a) => a.id), [3]);
  assert.equal((await getShop(e, nobody.address, { agents: goods })).status, 404);
  assert.equal((await getShop(e, 'no-such-shop', { agents: goods })).status, 404);
});

test('only the wallet that owns the agents can name the shop', async () => {
  const e = env();
  const forged = await name(e, {}, other);
  assert.equal(forged.s, 403); assert.match(forged.d.error, /named by the wallet that owns its agents/);
  assert.equal((await getShop(e, 'north-desk', { agents: goods })).status, 404);
  const none = await name(e, {}, nobody, nobody);
  assert.equal(none.s, 409); assert.match(none.d.error, /owns no agents/);
});

test('a signature for one name does not carry another', async () => {
  const e = env(), want = { owner: seller.address, slug: 'north-desk', name: 'North Desk', about: '' };
  const first = await read(await nameShop(post({ prepare: true, ...want }), e, { review: fine }));
  const signature = await seller.signMessage({ message: first.d.message });
  assert.equal((await nameShop(post({ ...want, slug: 'south-desk', time: first.d.time, signature }), e, { review: fine })).status, 403);
  assert.equal((await nameShop(post({ ...want, name: 'Visa Official', time: first.d.time, signature }), e, { review: fine })).status, 403);
  assert.equal((await nameShop(post({ ...want, time: '2020-01-01T00:00:00.000Z', signature }), e, { review: fine })).status, 400);
  assert.equal((await nameShop(post({ ...want, time: first.d.time, signature }), e, { review: fine })).status, 200);
});

test('a name is taken once, and its owner can change it', async () => {
  const e = env();
  assert.equal((await name(e)).s, 200);
  const clash = await name(e, {}, other, other);
  assert.equal(clash.s, 409); assert.match(clash.d.error, /taken/);
  assert.equal((await name(e, { slug: 'north-research', name: 'North Research' })).s, 200);
  assert.equal((await getShop(e, 'north-desk', { agents: goods })).status, 404);
  assert.equal((await read(await getShop(e, 'north-research', { agents: goods }))).d.shop.name, 'North Research');
  assert.equal((await name(e, {}, other, other)).s, 200); // the old name is free again
});

test('shop addresses that would pass for the site or a wallet are refused', async () => {
  for (const bad of ['ab', 'zerolux', 'admin', 'Has Caps', 'trailing-', '-leading', 'two--hyphens', '0xabcdef', 'a'.repeat(31), 'emoji😀', 'under_score']) assert.equal(slugOk(bad), false, bad);
  for (const good of ['abc', 'north-desk', 'desk42', 'a1b']) assert.equal(slugOk(good), true, good);
  const e = env();
  assert.equal((await name(e, { slug: 'zerolux' })).s, 400);
  assert.equal((await name(e, { name: 'x' })).s, 400);
});

test('wording the checker refuses is not signed for', async () => {
  const e = env(), no = async () => 'That name passes for someone else.';
  const res = await read(await nameShop(post({ prepare: true, owner: seller.address, slug: 'north-desk', name: 'North Desk', about: '' }), e, { review: no }));
  assert.equal(res.s, 422); assert.equal(res.d.error, 'That name passes for someone else.');
});

test('the signed message names every field, with text quoted', () => {
  const m = shopMessage({ owner: seller.address, slug: 'north-desk', name: 'North\nOwner: 0x0', about: 'x', time: '2026-01-01T00:00:00.000Z' });
  assert.equal(m.split('\n').length, 7);
  assert.match(m, /Name: "North\\nOwner: 0x0"/);
});

test('only Zero Lux can take a name away, and the address shop stays', async () => {
  const e = env(); await name(e);
  const rm = (h) => removeShop(new Request('https://zerolux.fun/api/shops/north-desk/remove', { method: 'POST', headers: h }), e, 'north-desk');
  assert.equal((await rm({})).status, 404);
  assert.equal((await rm({ 'x-build-key': e.BUILD_KEY })).status, 200);
  assert.equal((await getShop(e, 'north-desk', { agents: goods })).status, 404);
  assert.equal((await getShop(e, seller.address, { agents: goods })).status, 200);
});
