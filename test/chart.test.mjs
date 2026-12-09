// Charts: what an agent may ask for, how the numbers are laid out, and a chart placed in a PDF and a Word file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import { cleanChart, chartList, svgOf, chartSaid, axis, figure, num, keepChart, chartsIn, CHART_DEF, CHART_KINDS } from '../src/chart.js';
import { makeFile, blocks } from '../src/outfile.js';

const ROOT = new URL('../', import.meta.url).pathname;
const bars = (list) => list.items.filter((i) => i.t === 'rect').slice(1); // the first rect is the white background
const texts = (list) => list.items.filter((i) => i.t === 'text').map((i) => i.text);
const lineAt = (list, word) => { const t = list.items.find((i) => i.t === 'text' && i.text === word && i.anchor === 'end'); return t.y - 4; }; // the height of an axis mark

test('the tool names every kind and asks for a kind, a title and series', () => {
  assert.deepEqual(CHART_DEF.function.parameters.properties.kind.enum, CHART_KINDS);
  assert.deepEqual(CHART_DEF.function.parameters.required, ['kind', 'title', 'series']);
  for (const k of CHART_KINDS) assert.match(CHART_DEF.function.description, new RegExp('"' + k + '"'));
});

test('numbers are read as numbers, or refused', () => {
  assert.equal(num(12.5), 12.5); assert.equal(num('1,250.5'), 1250.5); assert.equal(num('$12'), 12); assert.equal(num('8%'), 8); assert.equal(num('-3e2'), -300);
  for (const bad of ['about 12', '', 'twelve', NaN, Infinity, 1e16, {}, [1], true, '1.2.3']) assert.ok(Number.isNaN(num(bad)), String(bad));
});

test('a request is cleaned, and a wrong one is refused in words the agent can act on', () => {
  const ok = cleanChart({ kind: 'Stacked Bar', title: '  Sales   by month ', labels: ['Jan', 2026], series: [{ name: 'A', values: ['1,000', null] }, { name: 'B', values: [5, ''] }], suffix: '%' });
  assert.deepEqual(ok, { kind: 'stacked_bar', title: 'Sales by month', x_title: '', y_title: '', prefix: '', suffix: '%', note: '', labels: ['Jan', '2026'], series: [{ name: 'A', values: [1000, null] }, { name: 'B', values: [5, null] }] });
  const bad = (a, re) => assert.throws(() => cleanChart(a), re);
  bad({ kind: 'radar', title: 't', series: [{ values: [1] }], labels: ['a'] }, /kind is one of/);
  bad({ kind: 'bar', labels: ['a'], series: [{ values: [1] }] }, /title/);
  bad({ kind: 'bar', title: 't', labels: ['a'] }, /"series" is a list/);
  bad({ kind: 'bar', title: 't', series: [{ values: [1] }] }, /"labels"/);
  bad({ kind: 'bar', title: 't', labels: ['a', 'b'], series: [{ name: 'Rev', values: [1] }] }, /series 1 \("Rev"\) has 1 values and there are 2 labels/);
  bad({ kind: 'bar', title: 't', labels: ['a', 'b'], series: [{ values: [1, 'lots'] }] }, /value 2 of series 1 is not a number: lots/);
  bad({ kind: 'bar', title: 't', labels: ['a'], series: [{ values: [null] }] }, /every value is empty/);
  bad({ kind: 'pie', title: 't', labels: ['a', 'b'], series: [{ values: [1, -1] }] }, /cannot show a negative number \(b\)/);
  bad({ kind: 'pie', title: 't', labels: ['a', 'b'], series: [{ values: [0, 0] }] }, /more than nothing/);
  bad({ kind: 'pie', title: 't', labels: ['a'], series: [{ values: [1] }, { values: [2] }] }, /one series/);
  bad({ kind: 'pie', title: 't', labels: Array.from({ length: 13 }, (_, i) => 's' + i), series: [{ values: Array(13).fill(1) }] }, /at most 12 slices/);
  bad({ kind: 'line', title: 't', labels: Array.from({ length: 401 }, (_, i) => String(i)), series: [{ values: Array(401).fill(1) }] }, /400 points/);
  bad({ kind: 'bar', title: 't', labels: Array.from({ length: 41 }, (_, i) => String(i)), series: [{ values: Array(41).fill(1) }] }, /40 labels/);
  bad({ kind: 'line', title: 't', labels: ['a'], series: Array.from({ length: 9 }, () => ({ values: [1] })) }, /at most 8 series/);
  bad({ kind: 'scatter', title: 't', series: [{ name: 'p', points: [[1, 2], [3]] }] }, /point 2 of series 1 is not a pair of numbers/);
  bad({ kind: 'scatter', title: 't', series: [{ name: 'p', values: [1, 2] }] }, /has no "points"/);
  bad({ kind: 'bar', title: '売上', labels: ['a'], series: [{ values: [1] }] }, /Latin, Greek and Cyrillic letters only/);
  bad({ kind: 'scatter', title: 't', series: [{ name: 'مبيعات', points: [[1, 2]] }] }, /Latin, Greek and Cyrillic/);
  assert.equal(cleanChart({ kind: 'bar', title: 'Продажи 📈 Ωμέγα – été', labels: ['a'], series: [{ values: [1] }] }).title, 'Продажи Ωμέγα – été');
  assert.deepEqual(cleanChart({ kind: 'scatter', title: 't', series: [{ points: [[1, '2'], { x: 3, y: 4 }] }] }).series[0].points, [[1, 2], [3, 4]]);
});

test('axis marks are round and cover the numbers', () => {
  assert.deepEqual(axis(0, 48, true).ticks, [0, 10, 20, 30, 40, 50]);
  assert.deepEqual(axis(12000, 80100, true).ticks, [0, 20000, 40000, 60000, 80000, 100000]);
  assert.deepEqual(axis(172, 246, false).ticks, [160, 180, 200, 220, 240, 260]);
  assert.deepEqual(axis(-18250.5, 23650, true).ticks, [-20000, -10000, 0, 10000, 20000, 30000]);
  assert.deepEqual(axis(0.12, 0.31, false).ticks, [0.1, 0.15, 0.2, 0.25, 0.3, 0.35]);
  assert.deepEqual(axis(5, 5, true).ticks, [0, 1, 2, 3, 4, 5]); assert.deepEqual(axis(0, 0, true).ticks, [0, 0.2, 0.4, 0.6, 0.8, 1]);
  const one = axis(7, 7, false); assert.ok(one.lo < 7 && one.hi > 7);
});

test('figures are written in full, and money keeps its cents', () => {
  const plain = { prefix: '', suffix: '' };
  assert.equal(figure(1234567, plain), '1,234,567'); assert.equal(figure(12.5, plain), '12.5'); assert.equal(figure(0.0425, plain), '0.0425');
  assert.equal(figure(1320.4, { prefix: '$', suffix: '' }), '$1,320.40'); assert.equal(figure(-4200, { prefix: '$', suffix: '' }), '-$4,200');
  assert.equal(figure(12.5, { prefix: '', suffix: '%' }), '12.5%'); assert.equal(figure(250, { prefix: '', suffix: 'ms' }), '250 ms');
});

test('a bar is as tall as its number', () => {
  const list = chartList(cleanChart({ kind: 'bar', title: 'Tickets', labels: ['a', 'b', 'c'], series: [{ name: '', values: [50, 25, 10] }] }));
  const b = bars(list), zero = lineAt(list, '0'), fifty = lineAt(list, '50'), unit = (zero - fifty) / 50;
  assert.equal(b.length, 3);
  b.forEach((r, i) => { assert.ok(Math.abs(r.h - [50, 25, 10][i] * unit) < 0.2, 'height ' + i); assert.ok(Math.abs(r.y + r.h - zero) < 0.2, 'stands on zero ' + i); });
  assert.ok(texts(list).includes('50') && texts(list).includes('25') && texts(list).includes('10')); // the figure over each bar
  // a bar below nothing hangs from the zero line
  const neg = chartList(cleanChart({ kind: 'bar', title: 'P&L', labels: ['q1', 'q2'], prefix: '$', series: [{ values: [-10, 20] }] }));
  const z = lineAt(neg, '$0'), [down, up] = bars(neg);
  assert.ok(Math.abs(down.y - z) < 0.2 && Math.abs(up.y + up.h - z) < 0.2 && Math.abs(up.h - 2 * down.h) < 0.3);
  assert.ok(texts(neg).includes('-$10') && texts(neg).includes('$20'));
});

test('stacked bars stand on each other and show the total', () => {
  const list = chartList(cleanChart({ kind: 'stacked_bar', title: 'Spend', labels: ['Jan'], series: [{ name: 'A', values: [30] }, { name: 'B', values: [10] }] }));
  const [a, b] = bars(list).filter((r) => r.w > 12); // not the two swatches of the key
  assert.ok(Math.abs(a.y - (b.y + b.h)) < 0.2 && Math.abs(a.h - 3 * b.h) < 0.3);
  assert.ok(texts(list).includes('40'));
});

test('a line follows its numbers and breaks where there is none', () => {
  const list = chartList(cleanChart({ kind: 'line', title: 'Price', labels: ['a', 'b', 'c', 'd', 'e'], series: [{ name: 'P', values: [0, 10, null, 20, 40] }] }));
  const runs = list.items.filter((i) => i.t === 'poly' && !i.close);
  assert.equal(runs.length, 2); assert.deepEqual(runs.map((r) => r.pts.length), [2, 2]);
  const y = (v) => lineAt(list, String(v));
  assert.ok(Math.abs(runs[0].pts[0][1] - y(0)) < 0.2 && Math.abs(runs[0].pts[1][1] - y(10)) < 0.2 && Math.abs(runs[1].pts[0][1] - y(20)) < 0.2 && Math.abs(runs[1].pts[1][1] - y(40)) < 0.2);
  assert.ok(runs[0].pts[0][0] < runs[0].pts[1][0] && runs[0].pts[1][0] < runs[1].pts[0][0]);
  // a long line keeps only as many names along the bottom as fit
  const long = chartList(cleanChart({ kind: 'line', title: 'Days', labels: Array.from({ length: 365 }, (_, i) => '2026-01-' + i), series: [{ values: Array.from({ length: 365 }, (_, i) => i) }] }));
  const names = long.items.filter((i) => i.t === 'text' && i.text.startsWith('2026-01-'));
  assert.ok(names.length >= 4 && names.length <= 12, String(names.length));
});

test('the slices of a pie are their shares', () => {
  const list = chartList(cleanChart({ kind: 'pie', title: 'Split', labels: ['A', 'B', 'C'], prefix: '$', series: [{ values: [50, 25, 25] }] }));
  const area = (pts) => Math.abs(pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
  const slices = list.items.filter((i) => i.t === 'poly' && i.close).map((s) => area(s.pts)), all = slices.reduce((a, v) => a + v, 0);
  assert.equal(slices.length, 3);
  assert.ok(Math.abs(slices[0] / all - 0.5) < 0.002 && Math.abs(slices[1] / all - 0.25) < 0.002 && Math.abs(slices[2] / all - 0.25) < 0.002);
  const t = texts(list); assert.ok(t.includes('50%') && t.includes('$50  (50.0%)') && t.includes('$25  (25.0%)'));
  // one slice that is everything is a whole circle, with no line to the middle
  const whole = chartList(cleanChart({ kind: 'pie', title: 'All', labels: ['A', 'B'], series: [{ values: [9, 0] }] })).items.filter((i) => i.t === 'poly');
  assert.equal(whole.length, 1);
});

test('a chart stays inside its frame, whatever the words', () => {
  const longName = 'A very long name that goes on and on past any sensible width for a label';
  const cases = [
    { kind: 'bar', title: longName.repeat(3), labels: Array.from({ length: 26 }, (_, i) => longName + i), series: Array.from({ length: 6 }, (_, k) => ({ name: longName + k, values: Array.from({ length: 26 }, (_, i) => (i - 5) * 1e9 * (k + 1)) })), y_title: longName, x_title: longName, note: longName.repeat(4), prefix: '$' },
    { kind: 'pie', title: longName, labels: Array.from({ length: 12 }, (_, i) => longName + i), series: [{ values: Array.from({ length: 12 }, (_, i) => i + 0.123456) }], note: 'n' },
    { kind: 'scatter', title: 'x', series: [{ name: 'a', points: [[-5e-7, 3e12], [5e-7, -3e12]] }] },
    { kind: 'area', title: 'x', labels: ['only'], series: [{ name: 'a', values: [0] }] },
    { kind: 'line', title: 'x', labels: ['a', 'b'], series: [{ name: 'a', values: [1e15, -1e15] }] },
  ];
  for (const c of cases) {
    const list = chartList(cleanChart(c));
    for (const it of list.items) {
      const nums = it.t === 'poly' ? it.pts.flat() : Object.values(it).filter((v) => typeof v === 'number');
      assert.ok(nums.every(Number.isFinite), c.kind + ' has a number that is not one');
      if (it.t === 'rect') assert.ok(it.x >= -0.5 && it.x + it.w <= list.w + 0.5 && it.y >= -0.5 && it.y + it.h <= list.h + 0.5, c.kind + ' rect out of frame');
      if (it.t === 'text') assert.ok(it.x >= 0 && it.x <= list.w && it.y >= 0 && it.y <= list.h, c.kind + ' text out of frame: ' + it.text);
    }
  }
});

test('words in a chart cannot break out of its SVG', () => {
  const svg = svgOf(chartList(cleanChart({ kind: 'bar', title: '</text><script>alert(1)</script>', labels: ['<b>&"x"'], series: [{ name: '<img src=x>', values: [1] }] })));
  assert.doesNotMatch(svg, /<script|<img|<b>/);
  assert.match(svg, /&lt;\/text&gt;&lt;script&gt;/);
  assert.equal((svg.match(/<svg /g) || []).length, 1);
});

test('the SVG becomes a real PNG, with its letters drawn', async () => {
  await initWasm(readFileSync(ROOT + 'node_modules/@resvg/resvg-wasm/index_bg.wasm')).catch((e) => { if (!/Already initialized/i.test(String(e))) throw e; });
  const fonts = ['Regular', 'Bold'].map((f) => new Uint8Array(readFileSync(ROOT + `src/fonts/LiberationSans-${f}.ttf`)));
  const draw = (spec) => new Resvg(svgOf(chartList(cleanChart(spec))), { fitTo: { mode: 'width', value: 800 }, font: { fontBuffers: fonts, loadSystemFonts: false, defaultFontFamily: 'Liberation Sans' } }).render();
  const pic = draw({ kind: 'bar', title: 'Tickets by team', labels: ['a', 'b'], series: [{ name: 'Open', values: [3, 5] }] });
  const png = pic.asPng();
  assert.deepEqual([...png.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(pic.width, 800); assert.equal(pic.height, 500);
  // the title's row of the picture holds dark pixels only when the font was found and the letters drawn
  const px = pic.pixels; let darkPixels = 0;
  for (let y = 28; y < 46; y++) for (let x = 32; x < 300; x++) { const o = (y * 800 + x) * 4; if (px[o] < 90 && px[o + 1] < 90 && px[o + 2] < 90) darkPixels++; }
  assert.ok(darkPixels > 200, 'the title was not drawn: ' + darkPixels);
});

// The two tables a chart is kept in, as far as these functions use them.
const fakeDb = () => {
  const images = new Map(), charts = new Map();
  const stmt = (sql) => ({ sql, args: [], bind(...a) { this.args = a; return this; },
    async run() { const [id, runId, agentId, x, y, z] = this.args; if (/INTO images/.test(sql)) images.set(id, { body: x, type: y, created_at: z, runId, agentId }); else if (/INTO charts/.test(sql)) charts.set(id, { spec: x, created_at: y }); },
    async first() { const c = charts.get(this.args[0]), i = images.get(this.args[0]); return c && i ? { spec: c.spec, body: i.body } : null; } });
  return { images, charts, prepare: stmt, async batch(list) { for (const s of list) await s.run(); } };
};

test('a chart is kept as a picture and as its numbers, and a file finds it again', async () => {
  const DB = fakeDb(), env = { DB }, spec = cleanChart({ kind: 'line', title: 'Kept', labels: ['a', 'b'], series: [{ name: 's', values: [1, 2] }] });
  const url = await keepChart(env, 'run1', 7, spec, new Uint8Array([137, 80, 78, 71]));
  assert.match(url, /^https:\/\/zerolux\.fun\/api\/images\/[0-9a-f]{32}$/);
  const id = url.slice(-32);
  assert.equal(DB.images.get(id).type, 'image/png'); assert.deepEqual(JSON.parse(DB.charts.get(id).spec), spec);
  const pics = await chartsIn(env, `Intro\n\n${url}\n\nhttps://zerolux.fun/api/images/${'0'.repeat(32)}\n`);
  assert.deepEqual(Object.keys(pics), [id]);
  assert.equal(pics[id].title, 'Kept'); assert.deepEqual(pics[id].list, chartList(spec)); assert.deepEqual([...pics[id].png], [137, 80, 78, 71]);
  assert.match(chartSaid(spec), /a line chart "Kept" with 1 series over 2 labels/);
});

test('a chart is placed in a PDF and a Word file where its address stands alone', async () => {
  const spec = cleanChart({ kind: 'area', title: 'Load', labels: ['a', 'b', 'c'], series: [{ name: 'cpu', values: [1, 3, 2] }] }), id = 'ab'.repeat(16), other = 'cd'.repeat(16);
  const pics = { [id]: { list: chartList(spec), png: new Uint8Array([137, 80, 78, 71, 1, 2, 3]), title: 'Load' } };
  const u = (x) => 'https://zerolux.fun/api/images/' + x;
  const md = `# Report\n\n${u(id)}\n\nSee ${u(id)} above.\n\n![Load](${u(id)})\n\n${u(other)}\n`;
  assert.deepEqual(blocks(md, pics).map((b) => b.t), ['h', 'pic', 'p', 'pic', 'p']); // in a sentence, or not a chart: left as words
  assert.deepEqual(blocks(md).map((b) => b.t), ['h', 'p', 'p', 'p', 'p']);
  const inflate = async (b) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  const latin = (b) => Array.from(b, (c) => String.fromCharCode(c)).join('');

  const pdf = (await makeFile({ name: 'r', format: 'pdf', content: md, pics })).bytes, raw = latin(pdf);
  assert.match(raw, /\/ExtGState << \/G1 << \/ca 0\.16 >>/);
  const at = raw.indexOf('stream\n') + 7, len = Number(/\/Length (\d+)/.exec(raw)[1]), ops = latin(await inflate(pdf.slice(at, at + len)));
  assert.match(ops, /\/G1 gs/); // the soft fill under an area line
  assert.ok((ops.match(/ re f/g) || []).length >= 2 && / l S/.test(ops) && / c f Q/.test(ops));
  assert.ok(ops.includes('<4c6f6164>')); // "Load", the chart's title, as text a reader can select
  const plain = latin((await makeFile({ name: 'r', format: 'pdf', content: md })).bytes);
  assert.ok(pdf.length > plain.length);

  const docx = (await makeFile({ name: 'r', format: 'docx', content: md, pics })).bytes, z = latin(docx);
  assert.ok(z.includes('word/media/chart1.png') && !z.includes('word/media/chart2.png')); // placed twice, stored once
  const part = async (name) => { const i = z.indexOf(name), v = new DataView(docx.buffer, docx.byteOffset + i - 30), size = v.getUint32(18, true), start = i + name.length + v.getUint16(28, true); return latin(await new Response(new Blob([docx.slice(start, start + size)]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer().then((b) => new Uint8Array(b))); };
  const doc = await part('word/document.xml');
  assert.equal((doc.match(/<w:drawing>/g) || []).length, 2); assert.equal((doc.match(/r:embed="rIdP1"/g) || []).length, 2);
  assert.match(doc, /<wp:extent cx="5943600" cy="3714750"\/>/);
  assert.match(await part('word/_rels/document.xml.rels'), /Id="rIdP1"[^>]*Target="media\/chart1\.png"/);
  assert.match(await part('[Content_Types].xml'), /Extension="png" ContentType="image\/png"/);
  assert.doesNotMatch(latin((await makeFile({ name: 'r', format: 'docx', content: md })).bytes), /media\//);
});
