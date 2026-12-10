// Slides an agent hands back (src/slides.js): how the Markdown is read as a deck, how a slide is laid out so nothing
// runs off it, what the .pptx holds, and what is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { deck, plan, pptx, sizeOf, picturesIn, SLIDES_MAX, SLIDE_COLS } from '../src/slides.js';
import { makeFile, filesIn, OUT_DEF } from '../src/outfile.js';

// Reads a zip the plain way: the index at the end, then each entry it names. Text parts as text, pictures as bytes.
function unzip(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length), end = bytes.length - 22, out = {};
  assert.equal(v.getUint32(end, true), 0x06054b50);
  let at = v.getUint32(end + 16, true);
  for (let i = 0; i < v.getUint16(end + 10, true); i++) {
    const size = v.getUint32(at + 20, true), n = v.getUint16(at + 28, true), where = v.getUint32(at + 42, true), name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + n));
    const start = where + 30 + v.getUint16(where + 26, true) + v.getUint16(where + 28, true), raw = inflateRawSync(bytes.subarray(start, start + size));
    out[name] = /\.(xml|rels)$/.test(name) ? raw.toString('utf8') : new Uint8Array(raw);
    at += 46 + n;
  }
  return out;
}
// Every tag that opens is closed, in order: what a reader that refuses bad XML would check first.
function balanced(x) {
  const open = [];
  for (const m of x.replace(/<\?xml[^>]*\?>/, '').matchAll(/<(\/?)([A-Za-z:0-9]+)((?:\s[^<>]*?)?)(\/?)>/g)) {
    if (m[4]) continue;
    if (m[1]) { if (open.pop() !== m[2]) return false; } else open.push(m[2]);
  }
  return open.length === 0;
}
const png = (w, h) => { const b = new Uint8Array(40); b.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]); new DataView(b.buffer).setUint32(16, w); new DataView(b.buffer).setUint32(20, h); return b; };
const jpeg = (w, h) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 2, 3, 4, 5]);
const C = 'c'.repeat(32), P = 'f'.repeat(32), at = (id) => 'https://zerolux.fun/api/images/' + id;
const PICS = { [C]: { bytes: png(1600, 1000), ext: 'png', w: 1600, h: 1000, title: 'Sales by region', chart: true }, [P]: { bytes: jpeg(1024, 1024), ext: 'jpeg', w: 1024, h: 1024, title: '', chart: false } };
const bottomOf = (s) => s.y + (s.heights ? s.heights.reduce((a, b) => a + b, 0) : s.h);
const MD = '# Quarterly review\n\nResults for the third quarter.\n\n## Where we stand\n\n- Revenue grew **14%**\n- Churn held at 2.1%\n  - No large accounts lost\n\n## The plan\n\n## Actions\n\n3. Asha closes the hires\n4. Ben moves the test\n\n> A quote & a <tag>\n\n---\n\nA slide with no title.';

test('the Markdown is read as a title slide, slides, section slides and slides with no title', () => {
  const d = deck(MD);
  assert.deepEqual(d.cover, { title: 'Quarterly review', sub: ['Results for the third quarter.'] });
  assert.deepEqual(d.sections.map((s) => [s.title, s.body.map((b) => b.k).join(',')]), [['Where we stand', 'li,li,li'], ['The plan', ''], ['Actions', 'li,li,quote'], ['', 'p']]);
  assert.equal(d.sections[0].body[2].depth, 1); assert.equal(d.sections[2].body[0].mark, '3.');
  // A first heading with points straight under it is an ordinary slide, not a title slide that loses them.
  const plainDeck = deck('# Only slide\n\n- a point\n- another');
  assert.equal(plainDeck.cover, null); assert.equal(plainDeck.sections[0].title, 'Only slide'); assert.equal(plainDeck.sections[0].body.length, 2);
  // A deck written with "#" for every slide still has its title slide.
  assert.equal(deck('# Deck\n\n# First\n\n- a').cover.title, 'Deck');
});

test('a short slide is one slide, set large, with its number; the title slide has none', () => {
  const slides = plan(MD);
  assert.equal(slides.length, 5);
  assert.deepEqual(slides[0].map((s) => s.k), ['bar', 'title', 'text']); // the cover: no number
  assert.deepEqual(slides[1].map((s) => s.k), ['title', 'text', 'num']); assert.equal(slides[1][2].text, '2');
  assert.equal(slides[1][1].size, 24); // three points: the largest size
  assert.deepEqual(slides[2].map((s) => s.k), ['bar', 'title', 'num']); // a heading alone is a section slide
  assert.deepEqual(slides[4].map((s) => s.k), ['text', 'num']); // after a rule: no title
});

test('nothing is set under 16 point or below the foot of the slide: what does not fit carries on under the same title', () => {
  const many = '## Everything\n\n' + Array.from({ length: 40 }, (_, i) => `- Point ${i + 1}: a fact that takes most of one line on a slide when it is written out in full like this one`).join('\n');
  const slides = plan(many);
  assert.ok(slides.length > 1);
  for (const shapes of slides) {
    assert.equal(shapes[0].k, 'title'); assert.equal(shapes[0].text, 'Everything');
    for (const s of shapes) { if (s.k === 'text') { assert.ok(s.size >= 16); assert.ok(bottomOf(s) <= 492.01, 'text ends at ' + bottomOf(s)); } }
  }
  assert.equal(slides.flat().filter((s) => s.k === 'text').reduce((n, s) => n + s.paras.length, 0), 40); // every point is somewhere
  // A paragraph too long for a slide is cut between sentences so it can carry on.
  const long = plan('## Long\n\n' + 'This is one sentence of a very long paragraph that goes on. '.repeat(60));
  assert.ok(long.length > 1); for (const shapes of long) for (const s of shapes) if (s.k === 'text') assert.ok(bottomOf(s) <= 492.01);
  // A short block of code is never split between slides, and a small heading is never left behind at the foot of one.
  const filler = Array.from({ length: 13 }, (_, i) => `- Point ${i + 1} is a fact that takes about one line on the slide it is on`).join('\n');
  const code = plan('## Code\n\n' + filler + '\n- fourteen\n- fifteen\n\n```\na = 1\nb = 2\nc = 3\n```'), where = code.map((shapes) => shapes.filter((s) => s.k === 'text').flatMap((s) => s.paras).filter((p) => p.k === 'code').length);
  assert.deepEqual(where, [0, 3]);
  const sub = plan('## Sub\n\n' + filler + '\n- one more\n\n### A small heading\n\nThe text under it.'), last = sub[sub.length - 1].find((s) => s.k === 'text').paras;
  assert.ok(sub.length > 1); assert.deepEqual(last.slice(-2).map((p) => p.k), ['sub', 'p']);
  // A long title is set smaller, on two lines, and the body starts below it.
  const [tall] = plan('## ' + 'A heading that says a great deal more than a heading should '.repeat(2) + '\n\n- a point');
  assert.ok(tall[0].size < 30); assert.ok(tall[1].y >= tall[0].y + tall[0].h);
});

test('a chart gets the width of the slide; a picture stands beside the words', () => {
  const chart = plan(`## Sales\n\n- one point\n\n${at(C)}`, PICS)[0].find((s) => s.k === 'pic');
  assert.ok(chart.h >= 300 && chart.w / chart.h > 1.59 && chart.w / chart.h < 1.61 && bottomOf(chart) <= 492.01);
  // Words that leave a chart too little room send it to the next slide, under the same title.
  const pushed = plan('## Sales\n\n' + Array.from({ length: 7 }, (_, i) => `- point ${i}`).join('\n') + `\n\n${at(C)}`, PICS);
  assert.equal(pushed.length, 2); assert.ok(pushed[1].some((s) => s.k === 'pic')); assert.equal(pushed[1][0].text, 'Sales');
  const [side] = plan(`## The office\n\n${at(P)}\n\n- Opens in January\n- Ten minutes away`, PICS), words = side.find((s) => s.k === 'text'), pic = side.find((s) => s.k === 'pic');
  assert.ok(words.x + words.w < pic.x); assert.ok(Math.abs(pic.w - pic.h) < 0.01); assert.ok(pic.x + pic.w <= 960 - 54 + 0.01);
  // An address that is not one of this deck's pictures stays as words.
  assert.equal(plan(`## X\n\n${at('a'.repeat(32))}`, PICS)[0].some((s) => s.k === 'pic'), false);
});

test('a table is laid out to the slide, carries on with its column names, and is refused when too wide', () => {
  const small = plan('## Figures\n\n| Region | Q2 | Q3 |\n|---|---|---|\n| North | 412 | 431 |\n| South | 365 | 4.6% |')[0].find((s) => s.k === 'table');
  assert.equal(small.size, 14); assert.equal(small.widths.length, 3); assert.ok(Math.abs(small.widths.reduce((a, b) => a + b, 0) - 852) < 0.01);
  const rows = Array.from({ length: 90 }, (_, i) => `| Item ${i} | ${i * 3} |`).join('\n'), long = plan('## Long table\n\n| Name | Count |\n|---|---|\n' + rows);
  assert.ok(long.length > 1);
  let held = 0;
  for (const shapes of long) { const t = shapes.find((s) => s.k === 'table'); assert.deepEqual(t.rows[0], ['Name', 'Count']); assert.ok(bottomOf(t) <= 492.01); held += t.rows.length - 1; }
  assert.equal(held, 90);
  const wide = '| ' + Array.from({ length: SLIDE_COLS + 1 }, (_, i) => 'c' + i).join(' | ') + ' |';
  assert.throws(() => plan(`## Wide\n\n${wide}\n|${'---|'.repeat(SLIDE_COLS + 1)}\n${wide}`), /at most 8 columns.*xlsx/);
});

test('a deck with nothing in it, or with too many slides, is refused in words the agent can act on', () => {
  assert.throws(() => plan('   \n\n'), /no slides.*"## " heading/);
  assert.throws(() => plan(Array.from({ length: SLIDES_MAX + 1 }, (_, i) => `## Slide ${i}\n\n- a`).join('\n\n')), /61 slides and the most is 60/);
  assert.equal(plan(Array.from({ length: SLIDES_MAX }, (_, i) => `## Slide ${i}\n\n- a`).join('\n\n')).length, SLIDES_MAX);
});

test('the file is a zip of the parts PowerPoint needs, each well formed, with the text escaped', async () => {
  const { bytes, slides } = await pptx(MD + `\n\n## Chart\n\n${at(C)}\n\n## Again\n\n${at(C)}\n\n## Photo\n\n${at(P)}\n\n- beside\n\n## T\n\n| A | B |\n|---|---|\n| x < y | 12.5% |`, PICS), z = unzip(bytes);
  assert.equal(slides, 9);
  for (const name of ['[Content_Types].xml', '_rels/.rels', 'ppt/presentation.xml', 'ppt/_rels/presentation.xml.rels', 'ppt/slideMasters/slideMaster1.xml', 'ppt/slideMasters/_rels/slideMaster1.xml.rels', 'ppt/slideLayouts/slideLayout1.xml', 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', 'ppt/theme/theme1.xml', 'ppt/slides/slide9.xml', 'ppt/slides/_rels/slide9.xml.rels']) assert.ok(z[name], name);
  for (const [name, x] of Object.entries(z)) if (typeof x === 'string') assert.ok(balanced(x), name + ' is well formed');
  assert.equal((z['ppt/presentation.xml'].match(/<p:sldId /g) || []).length, 9); assert.match(z['ppt/presentation.xml'], /<p:sldSz cx="12192000" cy="6858000"\/>/);
  assert.equal((z['[Content_Types].xml'].match(/presentationml\.slide\+xml/g) || []).length, 9);
  assert.match(z['[Content_Types].xml'], /Extension="png"/); assert.match(z['[Content_Types].xml'], /Extension="jpeg"/);
  // The words, as written: bold kept, the marks of Markdown gone, and nothing an agent writes becomes XML.
  assert.match(z['ppt/slides/slide1.xml'], /<a:t>Quarterly review<\/a:t>/);
  assert.match(z['ppt/slides/slide2.xml'], /b="1"[^>]*>(?:(?!<a:t>).)*<a:t>14%<\/a:t>/); assert.match(z['ppt/slides/slide2.xml'], /<a:buChar char="•"\/>/);
  assert.match(z['ppt/slides/slide4.xml'], /<a:buAutoNum type="arabicPeriod" startAt="3"\/>/); assert.match(z['ppt/slides/slide4.xml'], /A quote &amp; a &lt;tag&gt;/);
  assert.match(z['ppt/slides/slide9.xml'], /<a:t>x &lt; y<\/a:t>/); assert.match(z['ppt/slides/slide9.xml'], /algn="r"[^>]*>(?:(?!<a:t>).)*<a:t>12.5%<\/a:t>/);
  // A picture used on two slides is in the file once, and each slide names the picture it shows.
  assert.deepEqual(Object.keys(z).filter((n) => n.startsWith('ppt/media/')).sort(), ['ppt/media/image1.png', 'ppt/media/image2.jpeg']);
  assert.deepEqual([...z['ppt/media/image1.png']], [...PICS[C].bytes]);
  for (const n of [6, 7]) { assert.match(z[`ppt/slides/_rels/slide${n}.xml.rels`], /Id="rId2"[^>]*Target="\.\.\/media\/image1\.png"/); assert.match(z[`ppt/slides/slide${n}.xml`], /r:embed="rId2"/); assert.match(z[`ppt/slides/slide${n}.xml`], /descr="Sales by region"/); }
  assert.match(z['ppt/slides/_rels/slide8.xml.rels'], /Target="\.\.\/media\/image2\.jpeg"/);
  assert.doesNotMatch(z['ppt/slides/_rels/slide2.xml.rels'], /media/);
  // Every shape on a slide has its own number.
  for (const [name, x] of Object.entries(z)) if (/slides\/slide\d+\.xml$/.test(name)) { const ids = [...x.matchAll(/<p:cNvPr id="(\d+)"/g)].map((m) => m[1]); assert.equal(new Set(ids).size, ids.length, name); }
});

test('make_file makes a deck, says how many slides it has, and its address is found in an answer', async () => {
  assert.ok(OUT_DEF.function.parameters.properties.format.enum.includes('pptx'));
  const f = await makeFile({ name: 'Q3 review', format: 'pptx', content: MD });
  assert.equal(f.name, 'Q3-review.pptx'); assert.equal(f.type, 'application/vnd.openxmlformats-officedocument.presentationml.presentation'); assert.equal(f.slides, 5);
  assert.equal(String.fromCharCode(...f.bytes.subarray(0, 2)), 'PK');
  assert.equal((await makeFile({ name: 'x', format: 'docx', content: MD })).slides, undefined);
  await assert.rejects(makeFile({ name: 'x', format: 'pptx', content: '---\n\n---' }), /no slides/);
  const url = 'https://zerolux.fun/api/out/' + 'ab'.repeat(16) + '/Q3-review.pptx';
  assert.deepEqual(filesIn('The deck:\n' + url).map((x) => x.name), ['Q3-review.pptx']);
  // Another script is written as it is, and wide letters are counted wide when the slide is measured.
  const cjk = unzip((await makeFile({ name: 'x', format: 'pptx', content: '## 你好世界\n\n- 这是一个测试' })).bytes);
  assert.match(cjk['ppt/slides/slide1.xml'], /<a:t>你好世界<\/a:t>/);
});

test('a picture is sized from its own header, and a deck\'s pictures are read from where a run keeps them', async () => {
  assert.deepEqual(sizeOf(png(1600, 1000)), { ext: 'png', w: 1600, h: 1000 }); assert.deepEqual(sizeOf(jpeg(1024, 576)), { ext: 'jpeg', w: 1024, h: 576 });
  assert.equal(sizeOf(new TextEncoder().encode('RIFF....WEBPVP8 ............')), null); assert.equal(sizeOf(new Uint8Array(0)), null);
  const raw = new DatabaseSync(':memory:');
  raw.exec('CREATE TABLE images (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, agent_id INTEGER NOT NULL, body BLOB NOT NULL, type TEXT NOT NULL, created_at TEXT NOT NULL); CREATE TABLE charts (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, agent_id INTEGER NOT NULL, spec TEXT NOT NULL, created_at TEXT NOT NULL)');
  const W = 'e'.repeat(32), now = '2026-12-10T00:00:00.000Z';
  raw.prepare('INSERT INTO images VALUES (?, ?, ?, ?, ?, ?)').run(C, '0xrun', 7, png(1600, 1000), 'image/png', now);
  raw.prepare('INSERT INTO charts VALUES (?, ?, ?, ?, ?)').run(C, '0xrun', 7, JSON.stringify({ title: 'Sales by region' }), now);
  raw.prepare('INSERT INTO images VALUES (?, ?, ?, ?, ?, ?)').run(P, '0xrun', 7, jpeg(1024, 1024), 'image/jpeg', now);
  raw.prepare('INSERT INTO images VALUES (?, ?, ?, ?, ?, ?)').run(W, '0xrun', 7, new TextEncoder().encode('RIFF....WEBPVP8 ............'), 'image/webp', now);
  const env = { DB: { prepare: (sql) => ({ bind: (...a) => ({ first: async () => raw.prepare(sql).get(...a) || null }) }) } };
  const pics = await picturesIn(env, `## A\n\n${at(C)}\n\n${at(P)}\n\n${at(W)}\n\n${at('0'.repeat(32))}\n\n${at(C)}`);
  assert.deepEqual(Object.keys(pics).sort(), [C, P].sort());
  assert.equal(pics[C].chart, true); assert.equal(pics[C].title, 'Sales by region'); assert.equal(pics[C].w, 1600); assert.equal(pics[C].ext, 'png');
  assert.equal(pics[P].chart, false); assert.equal(pics[P].ext, 'jpeg'); assert.equal(pics[P].bytes.length, jpeg(1, 1).length);
  assert.equal((await pptx(`## A\n\n${at(C)}`, pics)).slides, 1);
});
