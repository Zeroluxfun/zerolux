// Files an agent hands back (src/outfile.js): what each format is built as, what is refused, and how a file is kept,
// served and found again in an answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync, inflateSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { makeFile, keepFile, getFile, readFile, filesIn, withFiles, fileName, blocks, runs, csvRows, OUT_CHARS } from '../src/outfile.js';

// Reads a zip the plain way: the index at the end, then each entry it names.
function unzip(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length), end = bytes.length - 22, out = {};
  assert.equal(v.getUint32(end, true), 0x06054b50);
  let at = v.getUint32(end + 16, true);
  for (let i = 0; i < v.getUint16(end + 10, true); i++) {
    assert.equal(v.getUint32(at, true), 0x02014b50);
    const size = v.getUint32(at + 20, true), n = v.getUint16(at + 28, true), where = v.getUint32(at + 42, true), name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + n));
    const start = where + 30 + v.getUint16(where + 26, true) + v.getUint16(where + 28, true);
    out[name] = inflateRawSync(bytes.subarray(start, start + size)).toString('utf8');
    at += 46 + n;
  }
  return out;
}
const MD = '# Report\n\nSome **bold** and *slanted* text with `code` and a [link](https://example.com/a).\n\n- one\n- two\n  1. nested\n\n| A | B |\n|---|---|\n| 1 | x < y & z |\n\n```\nraw <tag>\n```\n';

test('Markdown is read as headings, paragraphs, lists, tables and code', () => {
  const b = blocks(MD);
  assert.deepEqual(b.map((x) => x.t), ['h', 'p', 'li', 'li', 'li', 'table', 'code']);
  assert.equal(b[4].depth, 1); assert.equal(b[4].mark, '1.');
  assert.deepEqual(b[5].rows, [['A', 'B'], ['1', 'x < y & z']]);
  assert.deepEqual(runs('a **b** *c* `d` [e](https://f.g)').map((r) => [r.text, !!r.b, !!r.i, !!r.code]), [['a ', false, false, false], ['b', true, false, false], [' ', false, false, false], ['c', false, true, false], [' ', false, false, false], ['d', false, false, true], [' ', false, false, false], ['e (https://f.g)', false, false, false]]);
});

test('a Word file is a zip of the parts Word needs, with the text escaped', async () => {
  const f = await makeFile({ name: 'My report', format: 'docx', content: MD });
  assert.equal(f.name, 'My-report.docx');
  const z = unzip(f.bytes);
  assert.deepEqual(Object.keys(z).sort(), ['[Content_Types].xml', '_rels/.rels', 'word/_rels/document.xml.rels', 'word/document.xml', 'word/styles.xml']);
  const d = z['word/document.xml'];
  assert.match(d, /<w:pStyle w:val="Heading1"\/>/); assert.match(d, /<w:b\/>.*bold/); assert.match(d, /<w:tbl>/);
  assert.match(d, /x &lt; y &amp; z/); assert.match(d, /raw &lt;tag&gt;/); assert.doesNotMatch(d, /<tag>/);
});

test('a spreadsheet keeps numbers as numbers and everything else as text, never as a formula', async () => {
  const csv = 'Ticker,Price,Note\nNVDA,141.20,"Big, bold"\nTSLA,402,=SUM(A1:A9)\nAAPL,007,+plus\n';
  assert.deepEqual(csvRows(csv)[1], ['NVDA', '141.20', 'Big, bold']);
  const z = unzip((await makeFile({ name: 'prices', format: 'xlsx', content: csv })).bytes), s = z['xl/worksheets/sheet1.xml'];
  assert.match(s, /<c r="B2"><v>141\.20<\/v><\/c>/); assert.match(s, /<c r="B4" t="inlineStr">.*007/);
  assert.match(s, /<c r="C3" t="inlineStr"><is><t xml:space="preserve">=SUM\(A1:A9\)<\/t>/); assert.doesNotMatch(s, /<f>/);
  const out = new TextDecoder().decode((await makeFile({ name: 'prices', format: 'csv', content: csv })).bytes);
  assert.match(out, /TSLA,402,'=SUM\(A1:A9\)\r\n/); assert.match(out, /AAPL,007,'\+plus/); assert.match(out, /"Big, bold"/);
  await assert.rejects(makeFile({ name: 'x', format: 'xlsx', content: '\n \n' }), /no content|no rows/);
});

test('a PDF is a well formed file whose pages hold the text, and other scripts are refused', async () => {
  const long = MD + Array.from({ length: 60 }, (_, i) => `Paragraph ${i} with enough words to wrap across the page more than once, so the pages fill up.`).join('\n\n');
  const f = await makeFile({ name: 'report', format: 'pdf', content: long }), raw = Buffer.from(f.bytes).toString('latin1');
  assert.ok(raw.startsWith('%PDF-1.4')); assert.ok(raw.trimEnd().endsWith('%%EOF'));
  const pages = Number(/\/Type \/Pages \/Count (\d+)/.exec(raw)[1]); assert.ok(pages >= 2);
  // every object sits where the table at the end says it does
  const xref = Number(/startxref\n(\d+)/.exec(raw)[1]); assert.equal(raw.slice(xref, xref + 4), 'xref');
  const offs = raw.slice(xref).split('\n').filter((l) => / 00000 n $/.test(l)).map((l) => Number(l.slice(0, 10)));
  offs.forEach((o, i) => assert.equal(raw.slice(o, o + String(i + 1).length + 6), `${i + 1} 0 obj`));
  // the first page's drawing, unpacked, carries the heading as hex text
  const m = /\/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/.exec(raw), at = m.index + m[0].length, page = inflateSync(Buffer.from(f.bytes.subarray(at, at + Number(m[1])))).toString('latin1');
  assert.ok(page.includes('<' + Buffer.from('Report').toString('hex') + '>'));
  await assert.rejects(makeFile({ name: 'x', format: 'pdf', content: '# 你好世界\n\n这是一个测试文件，包含中文内容。' }), /docx/);
  assert.ok((await makeFile({ name: 'x', format: 'docx', content: '# 你好世界\n\n这是一个测试文件。' })).bytes.length > 500);
});

test('names, limits and formats are held to what is safe', async () => {
  assert.equal(fileName('../../etc/passwd', 'pdf'), 'etcpasswd.pdf'); assert.equal(fileName('Q3 report.final.docx', 'pdf'), 'Q3-report.final.pdf'.replace('.final', 'final'));
  assert.equal(fileName('', 'csv'), 'file.csv'); assert.equal(fileName('<script>', 'txt'), 'script.txt');
  await assert.rejects(makeFile({ name: 'x', format: 'html', content: '<b>hi</b>' }), /format is one of/);
  await assert.rejects(makeFile({ name: 'x', format: 'exe', content: 'MZ' }), /format is one of/);
  await assert.rejects(makeFile({ name: 'x', format: 'txt', content: 'a'.repeat(OUT_CHARS + 1) }), /too long/);
  await assert.rejects(makeFile({ name: 'x', format: 'txt', content: ' ' }), /no content/);
});

test('a file is kept, found in an answer, added when the agent forgot it, and served only as a download', async () => {
  const raw = new DatabaseSync(':memory:');
  raw.exec('CREATE TABLE outfiles (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, agent_id INTEGER NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, body BLOB NOT NULL, created_at TEXT NOT NULL)');
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), run: async () => { raw.prepare(sql).run(...args.map((x) => (x instanceof ArrayBuffer ? new Uint8Array(x) : x))); return { meta: { changes: 1 } }; }, first: async () => raw.prepare(sql).get(...args) || null });
  const env = { DB: { prepare: (sql) => stmt(sql) } };
  const url = await keepFile(env, '0xrun', 7, await makeFile({ name: 'notes', format: 'txt', content: 'hello there' }));
  assert.match(url, /^https:\/\/zerolux\.fun\/api\/out\/[0-9a-f]{32}\/notes\.txt$/);
  const [f] = filesIn(`Here it is:\n${url}\nand again ${url}.`); assert.equal(f.name, 'notes.txt'); assert.equal(filesIn('no files here').length, 0);
  assert.equal(new TextDecoder().decode((await readFile(env, f.id)).bytes), 'hello there');
  assert.equal(withFiles('Done.', [url]), 'Done.\n\n' + url); assert.equal(withFiles('See ' + url, [url]), 'See ' + url); assert.equal(withFiles(null, [url]), null);
  const res = await getFile(env, f.id);
  assert.equal(res.status, 200); assert.equal(res.headers.get('content-disposition'), 'attachment; filename="notes.txt"');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff'); assert.match(res.headers.get('content-security-policy'), /sandbox/);
  assert.equal(await res.text(), 'hello there');
  assert.equal((await getFile(env, 'f'.repeat(32))).status, 404); assert.equal((await getFile(env, "x' OR 1=1")).status, 404);
});
