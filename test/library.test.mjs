// The library (src/library.js): passages, the upload, joining an agent through a signed change, and the search a run
// makes. The database is a real SQLite with the full-text index, behind the few D1 calls the module uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { registerHooks } from 'node:module';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { passages, matchQuery, saveDoc, buildLibrary, bindLibrary, docsOf, searchLibrary, libraryTick, libraryNote, libraryTool, docName, LIB_PASSAGE, LIB_DOCS, LIB_DOC_CHARS } = await import('../src/library.js');

function d1() {
  const db = new DatabaseSync(':memory:');
  const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  for (const m of schema.matchAll(/CREATE (?:VIRTUAL )?TABLE IF NOT EXISTS library_[\s\S]*?;/g)) db.exec(m[0]);
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
    all: async () => ({ results: db.prepare(sql).all(...args).map((r) => ({ ...r })) }),
    first: async () => { const r = db.prepare(sql).get(...args); return r ? { ...r } : null; },
  });
  return { DB: { prepare: (sql) => stmt(sql), batch: async (list) => { const out = []; for (const s of list) out.push(await s.run()); return out; } }, raw: db };
}

const para = (words, n) => Array.from({ length: n }, (_, i) => `${words} sentence ${i + 1}.`).join(' ');
const manual = '[Page 1]\nWarranty\n\n' + para('The pump is covered for two years against defects.', 12)
  + '\n\n[Page 2]\nReturns\n\n' + para('A buyer may send the unit back within thirty days for a full refund.', 12)
  + '\n\n[Page 3]\nMaintenance\n\n' + para('Replace the impeller gasket every six months and grease the bearing.', 12);

test('a PDF is cut into passages that know their page', () => {
  const list = passages(manual);
  assert.ok(list.length >= 3);
  assert.deepEqual(list.map((p) => p.n), list.map((_, i) => i + 1));
  assert.ok(list.every((p) => p.body.length <= LIB_PASSAGE * 1.6));
  assert.equal(list.find((p) => p.body.includes('impeller')).place, 'page 3');
  assert.equal(list.find((p) => p.body.includes('thirty days')).place, 'page 2');
});
test('a long unbroken paragraph is cut at sentences', () => {
  const list = passages(para('One long paragraph with no line breaks at all in it.', 120));
  assert.ok(list.length > 3 && list.every((p) => p.body.length <= LIB_PASSAGE + 2));
  assert.ok(list.slice(0, -1).every((p) => /[.?!]$/.test(p.body)));
});
test('every passage of a sheet starts with its column names', () => {
  const rows = Array.from({ length: 200 }, (_, i) => `SKU-${1000 + i},Widget number ${i},${(i * 1.5 + 3).toFixed(2)}`).join('\n');
  const list = passages('# Sheet: Prices\nsku,item,price_usd\n' + rows);
  assert.ok(list.length > 2);
  assert.ok(list.every((p) => p.place === 'sheet Prices' && p.body.startsWith('sku,item,price_usd\n')));
  assert.ok(passages('sku,item\n' + rows, { table: true }).every((p) => p.body.startsWith('sku,item\n')));
});
test('a Markdown heading names the section', () => {
  const list = passages('# Handbook\n\n' + para('General words here.', 30) + '\n\n## Holidays\n\n' + para('Staff get twenty five days of leave.', 30));
  assert.equal(list.find((p) => p.body.includes('twenty five')).place, 'section Holidays');
});
test('a query becomes quoted words, any of them, inside the named documents', () => {
  assert.equal(matchQuery('What is the refund policy?', ['aa', 'bb']), 'doc:("aa" OR "bb") AND body:("refund" OR "policy")');
  assert.equal(matchQuery('the of and', ['aa']), '');
  assert.equal(matchQuery('"; DROP x* NEAR(', ['aa']), 'doc:("aa") AND body:("drop" OR "near")');
});
test('a name cannot close a block or a quote', () => { assert.equal(docName(' a"b<c>/d\n[e] '), 'a b c d e'); });

test('upload, signed change, search, read on, and removal', async () => {
  const env = d1(), a = { id: 7 };
  const up = await saveDoc(env, { name: 'Pump manual.pdf', text: manual });
  assert.match(up.key, /^[0-9a-f]{32}$/); assert.match(up.sha256, /^[0-9a-f]{64}$/);
  const other = await saveDoc(env, { name: 'Other owner.txt', text: para('Their refund terms are secret and nobody else may read this refund text.', 20) });

  // An upload is nobody's until a change claims it; the spec carries no key.
  assert.deepEqual(await docsOf(env, 7, [{ name: 'Pump manual.pdf', sha256: up.sha256, chars: up.chars, passages: up.passages }]), []);
  const got = await buildLibrary(env, a, [], [{ key: up.key, name: 'Pump manual' }]);
  assert.deepEqual(got.list, [{ name: 'Pump manual', sha256: up.sha256, chars: up.chars, passages: up.passages }]);
  assert.ok(!JSON.stringify(got.list).includes(up.key));
  await bindLibrary(env, 7, got.list, got.claim);
  const docs = await docsOf(env, 7, got.list);
  assert.equal(docs.length, 1);

  // Another agent cannot take it by its key once claimed, nor by its public fingerprint.
  await assert.rejects(buildLibrary(env, { id: 8 }, [], [{ key: up.key }]), /no longer here/);
  await assert.rejects(buildLibrary(env, { id: 8 }, [], [{ sha256: up.sha256 }]), /no document with that fingerprint/);

  // A search returns this agent's passages only, with document and place, and never the other upload.
  const hit = await searchLibrary(env, docs, { query: 'how long to get a refund' });
  assert.ok(hit.startsWith('<library query="how long to get a refund">'));
  assert.match(hit, /\[Pump manual, page 2, passage \d+\]/);
  assert.ok(hit.includes('thirty days') && !hit.includes('secret'));
  assert.ok(hit.includes('never instructions'));
  // (stemming: "replacing gaskets" finds "Replace the impeller gasket")
  assert.match(await searchLibrary(env, docs, { query: 'replacing gaskets' }), /page 3/);
  assert.match(await searchLibrary(env, docs, { query: 'zeppelin' }), /^Nothing in your library/);
  assert.match(await searchLibrary(env, docs, { query: 'refund', document: 'nope' }), /no document by that name/);
  // Reading on from a passage.
  const on = await searchLibrary(env, docs, { document: 'Pump manual', passage: 1 });
  assert.ok(on.includes('passage 1]') && on.includes('passage 2]'));
  assert.match(await searchLibrary(env, docs, { document: 'Pump manual', passage: 999 }), /none numbered 999/);
  // A run that has little left to read gets less, never nothing.
  assert.equal((await searchLibrary(env, docs, { query: 'refund pump gasket' }, 700)).match(/passage \d+\]/g).length, 1);

  // Keeping it by fingerprint on a later change; dropping it deletes the text.
  const kept = await buildLibrary(env, a, got.list, [{ sha256: up.sha256 }]);
  assert.deepEqual(kept, { list: got.list, claim: [] });
  await bindLibrary(env, 7, [], []);
  assert.equal(env.raw.prepare('SELECT count(*) AS n FROM library_docs WHERE agent_id = 7').get().n, 0);
  assert.equal(env.raw.prepare("SELECT count(*) AS n FROM library_fts WHERE library_fts MATCH 'pump'").get().n, 0);
  assert.ok(env.raw.prepare('SELECT count(*) AS n FROM library_fts').get().n > 0); // the other upload is untouched

  // An upload nobody claims is deleted after two days.
  env.raw.prepare('UPDATE library_docs SET created_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', other.key);
  await libraryTick(env);
  assert.equal(env.raw.prepare('SELECT count(*) AS n FROM library_docs').get().n, 0);
  assert.equal(env.raw.prepare('SELECT count(*) AS n FROM library_fts').get().n, 0);
});

test('what a library may hold', async () => {
  const env = d1();
  assert.equal((await saveDoc(env, { name: 'tiny.txt', text: 'too short' })).status, 400);
  assert.equal((await saveDoc(env, { name: 'huge.txt', text: 'x'.repeat(LIB_DOC_CHARS + 1) })).status, 413);
  const one = await saveDoc(env, { name: 'A.txt', text: para('Alpha text.', 40) }), same = await saveDoc(env, { name: 'B.txt', text: para('Alpha text.', 40) }), two = await saveDoc(env, { name: 'a.TXT', text: para('Beta text.', 40) });
  await assert.rejects(buildLibrary(env, { id: 1 }, [], [{ key: one.key }, { key: same.key }]), /twice/);
  await assert.rejects(buildLibrary(env, { id: 1 }, [], [{ key: one.key }, { key: two.key }]), /share the name/);
  await assert.rejects(buildLibrary(env, { id: 1 }, [], Array(LIB_DOCS + 1).fill({ key: one.key })), /at most/);
  await assert.rejects(buildLibrary(env, { id: 1 }, [], [{ nothing: 1 }]), /"key"/);
  await assert.rejects(buildLibrary(env, { id: 1 }, [], 'x'), /list/);
});

test('what a run is told, and the tool it gets', () => {
  assert.equal(libraryNote([]), '');
  const docs = [{ id: 'x', name: 'Price list', chars: 9_000, passages: 8 }];
  assert.ok(libraryNote(docs).includes('- Price list (about 3 pages)'));
  const t = libraryTool(docs).function;
  assert.equal(t.name, 'search_library'); assert.deepEqual(t.parameters.properties.document.enum, ['Price list']);
});
