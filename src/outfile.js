// Files an agent hands back (the make_file tool): a PDF or Word document written from Markdown, a slide deck written
// from Markdown (src/slides.js), a spreadsheet written from CSV, or plain text. Everything here is built from the text alone, with no outside service and no library: a PDF
// with the standard fonts, and the two Office formats as the zipped XML they are. A file is kept in D1 for 30 days and
// served from /api/out/<id>/<name>, an address nobody can guess, always as a download and never as a page.
//
// What a file may be is fixed here: documents and data only, nothing that runs when it is opened.

export const OUT_KEEP_DAYS = 30;
export const OUT_FILES = 3; // files one run may make
export const OUT_CHARS = 400_000; // the most text one file is built from
const OUT_MAX = 1_800_000; // bytes: a D1 row holds two million
export const OUT_TYPES = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  csv: 'text/csv; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
};
export const OUT_URL = /https:\/\/zerolux\.fun\/api\/out\/([0-9a-f]{32})\/([A-Za-z0-9._-]{1,90}?\.(?:pdf|docx|xlsx|pptx|csv|md|txt))(?![A-Za-z0-9_-])/g;
export const OUT_DEF = {
  type: 'function',
  function: {
    name: 'make_file',
    description: 'Hand the customer a real file to download. format "pdf" or "docx": a document, with the content written in Markdown (headings, lists, tables, bold); a chart you drew with make_chart is placed in it where its address stands on a line of its own. format "pptx": a slide deck, with the content written in Markdown: the deck\'s title as a "# " heading with one line under it, then each slide as a "## " heading with its points under it as a short list (a "## " heading with nothing under it is a section slide). Keep a slide to about six points of a line each; a small table, or a chart or picture whose address stands on a line of its own, goes on a slide too, best on a slide of its own. format "xlsx" or "csv": a spreadsheet, with the content written as CSV text whose first row is the column names. format "md" or "txt": plain text. For a long file send it in pieces: call with "more": true and the same name and format for every piece but the last. You get the file\'s web address back; put that address on a line of its own in your answer, with a sentence or two on what the file holds. Use it when the customer asks for a document or a spreadsheet, or when the result is long or is a table. Make each file once, when its content is final; to correct a file, make it again under the same name and format, which replaces it. At most ' + OUT_FILES + ' files a run.',
    parameters: { type: 'object', properties: { name: { type: 'string', description: 'A short file name, without the extension.' }, format: { type: 'string', enum: Object.keys(OUT_TYPES) }, content: { type: 'string' }, more: { type: 'boolean' } }, required: ['name', 'format', 'content'] },
  },
};

import { pptx } from './slides.js';

const enc = new TextEncoder();
const join = (chunks) => { const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0)); let at = 0; for (const c of chunks) { out.set(c, at); at += c.length; } return out; };
const squeeze = async (bytes, how) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream(how))).arrayBuffer());
const latin = (s) => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 255; return b; };

// ---- zip (what a .docx and an .xlsx are) ----
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
export async function zip(files) {
  const body = [], index = []; let at = 0;
  for (const f of files) {
    const name = enc.encode(f.name), raw = typeof f.data === 'string' ? enc.encode(f.data) : f.data, packed = await squeeze(raw, 'deflate-raw'), crc = crc32(raw);
    const meta = (v, sig, extra) => { // the fields a local header and an index entry share
      v.setUint32(0, sig, true); let o = 4; if (extra) { v.setUint16(o, 20, true); o += 2; }
      v.setUint16(o, 20, true); v.setUint16(o + 2, 0x0800, true); v.setUint16(o + 4, 8, true); v.setUint16(o + 6, 0, true); v.setUint16(o + 8, 0x21, true);
      v.setUint32(o + 10, crc, true); v.setUint32(o + 14, packed.length, true); v.setUint32(o + 18, raw.length, true); v.setUint16(o + 22, name.length, true);
    };
    const head = new DataView(new ArrayBuffer(30)); meta(head, 0x04034b50, false);
    const entry = new DataView(new ArrayBuffer(46)); meta(entry, 0x02014b50, true); entry.setUint32(42, at, true);
    body.push(new Uint8Array(head.buffer), name, packed); index.push(new Uint8Array(entry.buffer), name);
    at += 30 + name.length + packed.length;
  }
  const dir = join(index), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, dir.length, true); end.setUint32(16, at, true);
  return join([...body, dir, new Uint8Array(end.buffer)]);
}

// ---- Markdown, as far as a document needs it ----
// Blocks: {t:'h', level, text} {t:'p', text} {t:'li', depth, mark, text} {t:'quote', text} {t:'code', lines} {t:'table', rows} {t:'rule'}
// {t:'pic', id}: a line that is nothing but the address of a chart in `pics` (src/chart.js), bare or written as a Markdown picture.
const PIC_LINE = /^\s*(?:!\[[^\]]*\]\(\s*)?<?https:\/\/zerolux\.fun\/api\/images\/([0-9a-f]{32})>?(?:\s*\))?\s*$/;
export function blocks(md, pics = {}) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n'), out = []; let para = [];
  const flush = () => { if (para.length) { out.push({ t: 'p', text: para.join(' ') }); para = []; } };
  const row = (s) => s.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]; let m;
    if (/^\s*```/.test(l)) { flush(); const code = []; i++; while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i++]); out.push({ t: 'code', lines: code }); continue; }
    if (!l.trim()) { flush(); continue; }
    if ((m = l.match(PIC_LINE)) && Object.hasOwn(pics, m[1])) { flush(); out.push({ t: 'pic', id: m[1] }); continue; }
    if ((m = l.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/))) { flush(); out.push({ t: 'h', level: Math.min(3, m[1].length), text: m[2] }); continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { flush(); out.push({ t: 'rule' }); continue; }
    if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?\s*:?-{2,}[-:| ]*$/.test(lines[i + 1] || '')) {
      flush(); const rows = [row(l)]; i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(row(lines[i++]));
      i--; out.push({ t: 'table', rows }); continue;
    }
    if ((m = l.match(/^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/))) { flush(); out.push({ t: 'li', depth: Math.min(2, Math.floor(m[1].length / 2)), mark: /\d/.test(m[2]) ? m[2].replace(')', '.') : '•', text: m[3] }); continue; }
    if ((m = l.match(/^>\s?(.*)$/))) { flush(); out.push({ t: 'quote', text: m[1] }); continue; }
    if (/^\s{2,}\S/.test(l) && !para.length && out.length && out[out.length - 1].t === 'li') { out[out.length - 1].text += ' ' + l.trim(); continue; }
    para.push(l.trim());
  }
  flush(); return out;
}
// A line of text as runs: {text, b, i, code}. A link becomes its words followed by its address, so it survives print.
export function runs(s) {
  const out = [], RE = /\*\*(.+?)\*\*|__(.+?)__|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(?<![\w*])\*(\S(?:[^*]*?\S)?)\*(?![\w*])/g; let at = 0;
  for (const m of String(s).matchAll(RE)) {
    if (m.index > at) out.push({ text: s.slice(at, m.index) });
    if (m[1] != null || m[2] != null) out.push({ text: (m[1] ?? m[2]).replace(/[*`]/g, ''), b: true });
    else if (m[3] != null) out.push({ text: m[3], code: true });
    else if (m[4] != null) out.push({ text: m[4] === m[5] ? m[5] : `${m[4]} (${m[5]})` });
    else out.push({ text: m[6], i: true });
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push({ text: s.slice(at) });
  return out.filter((r) => r.text);
}

// ---- Word ----
export const xml = (s) => String(s ?? '').replace(/[^\t\n\r -퟿-�\u{10000}-\u{10FFFF}]/gu, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const RELS = (pairs) => HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + pairs.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join('') + '</Relationships>';
export async function docx(md, pics = {}) {
  const r = (run, extra = '') => `<w:r><w:rPr>${run.code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>' : ''}${run.b ? '<w:b/>' : ''}${run.i ? '<w:i/>' : ''}${extra}${run.code ? '<w:sz w:val="20"/>' : ''}</w:rPr><w:t xml:space="preserve">${xml(run.text)}</w:t></w:r>`;
  const p = (text, pPr = '', extra = '', force = {}) => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${runs(text).map((x) => r({ ...x, ...force }, extra)).join('')}</w:p>`;
  const edge = (k) => `<w:${k} w:val="single" w:sz="4" w:space="0" w:color="BBBBBB"/>`;
  const media = []; // the pictures placed so far, each once: { id, png }
  const body = blocks(md, pics).map((b) => {
    if (b.t === 'pic') {
      const pic = pics[b.id]; let at = media.findIndex((x) => x.id === b.id); if (at < 0) { media.push({ id: b.id, png: pic.png }); at = media.length - 1; }
      const cx = 5943600, cy = Math.round(cx * pic.list.h / pic.list.w), n = at + 1, A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
      return `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Chart ${n}" descr="${xml(pic.title || 'Chart')}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks ${A} noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic ${A}><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${n}" name="chart${n}.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdP${n}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    }
    if (b.t === 'h') return p(b.text, `<w:pStyle w:val="Heading${b.level}"/>`);
    if (b.t === 'p') return p(b.text);
    if (b.t === 'li') return `<w:p><w:pPr><w:spacing w:after="60"/><w:ind w:left="${360 * (b.depth + 1)}" w:hanging="300"/></w:pPr>${r({ text: b.mark + ' ' })}${runs(b.text).map((x) => r(x)).join('')}</w:p>`;
    if (b.t === 'quote') return p(b.text, '<w:ind w:left="480"/>', '<w:color w:val="555555"/>', { i: true });
    if (b.t === 'rule') return '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BBBBBB"/></w:pBdr></w:pPr></w:p>';
    if (b.t === 'code') return b.lines.map((l, i) => `<w:p><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F3F3F3"/><w:spacing w:after="${i === b.lines.length - 1 ? 140 : 0}"/></w:pPr>${r({ text: l || ' ', code: true })}</w:p>`).join('');
    const cols = Math.max(...b.rows.map((x) => x.length));
    return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(edge).join('')}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${('<w:gridCol w:w="' + Math.floor(9360 / cols) + '"/>').repeat(cols)}</w:tblGrid>`
      + b.rows.map((cells, n) => '<w:tr>' + Array.from({ length: cols }, (_, c) => `<w:tc><w:tcPr><w:tcW w:w="${Math.floor(5000 / cols)}" w:type="pct"/>${n === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="EFEFEF"/>' : ''}</w:tcPr>${p(cells[c] || '', '<w:spacing w:after="40"/>', '', n === 0 ? { b: true } : {})}</w:tc>`).join('') + '</w:tr>').join('')
      + '</w:tbl><w:p/>';
  }).join('');
  const heading = (n, size, before) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="${before}" w:after="100"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`;
  return zip([
    { name: '[Content_Types].xml', data: HEAD + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${media.length ? '<Default Extension="png" ContentType="image/png"/>' : ''}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>` },
    { name: '_rels/.rels', data: RELS([['rId1', 'officeDocument', 'word/document.xml']]) },
    { name: 'word/_rels/document.xml.rels', data: RELS([['rId1', 'styles', 'styles.xml'], ...media.map((_, i) => ['rIdP' + (i + 1), 'image', 'media/chart' + (i + 1) + '.png'])]) },
    ...media.map((x, i) => ({ name: 'word/media/chart' + (i + 1) + '.png', data: x.png })),
    { name: 'word/styles.xml', data: HEAD + `<w:styles ${W_NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${heading(1, 36, 320)}${heading(2, 28, 280)}${heading(3, 24, 220)}</w:styles>` },
    { name: 'word/document.xml', data: HEAD + `<w:document ${W_NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>` },
  ]);
}

// ---- spreadsheets ----
// CSV as rows of cells: quoted cells, doubled quotes and line breaks inside quotes are read as CSV means them. A text
// with tabs and no commas is read as tab-separated.
export function csvRows(text) {
  const s = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n'), sep = !s.includes(',') && s.includes('\t') ? '\t' : ',', rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; }
    else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}
const NUMBER = /^-?(0|[1-9]\d{0,14})(\.\d{1,15})?$/;
const colName = (n) => { let s = ''; for (n++; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
export async function xlsx(csv) {
  const rows = csvRows(csv).slice(0, 20_000).map((r) => r.slice(0, 60)), cols = Math.max(1, ...rows.map((r) => r.length));
  const widths = Array.from({ length: cols }, (_, c) => Math.min(60, Math.max(8, ...rows.slice(0, 400).map((r) => String(r[c] ?? '').length + 2))));
  const S_NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const sheet = HEAD + `<worksheet ${S_NS}><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>`
    + rows.map((r, n) => `<row r="${n + 1}">` + r.map((v, c) => {
      const ref = colName(c) + (n + 1), t = String(v ?? '').trim();
      if (t === '') return '';
      // A number is stored as a number; everything else is stored as text, so nothing a cell holds is ever run as a formula.
      return n > 0 && NUMBER.test(t) ? `<c r="${ref}"><v>${t}</v></c>` : `<c r="${ref}" t="inlineStr"${n === 0 ? ' s="1"' : ''}><is><t xml:space="preserve">${xml(t.slice(0, 32_000))}</t></is></c>`;
    }).join('') + '</row>').join('') + '</sheetData></worksheet>';
  return zip([
    { name: '[Content_Types].xml', data: HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>' },
    { name: '_rels/.rels', data: RELS([['rId1', 'officeDocument', 'xl/workbook.xml']]) },
    { name: 'xl/workbook.xml', data: HEAD + `<workbook ${S_NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: RELS([['rId1', 'worksheet', 'worksheets/sheet1.xml'], ['rId2', 'styles', 'styles.xml']]) },
    { name: 'xl/styles.xml', data: HEAD + `<styleSheet ${S_NS}><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>` },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ]);
}
// A CSV file as it is saved: a cell that a spreadsheet would run as a formula is made plain text first.
const safeCsv = (text) => '﻿' + csvRows(text).map((r) => r.map((c) => { const v = /^[=@\t]|^[+-](?![\d.])/.test(c) ? "'" + c : c; return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(',')).join('\r\n') + '\r\n';

// ---- PDF ----
// The four standard fonts every reader has, so nothing is embedded. They hold Western European letters only: a text in
// another script is refused, with the advice to make a Word file instead.
const HELV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const HELB = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];
const CP1252 = { '€': 128, '‚': 130, 'ƒ': 131, '„': 132, '…': 133, '†': 134, '‡': 135, 'ˆ': 136, '‰': 137, 'Š': 138, '‹': 139, 'Œ': 140, 'Ž': 142, '‘': 145, '’': 146, '“': 147, '”': 148, '•': 149, '–': 150, '—': 151, '˜': 152, '™': 153, 'š': 154, '›': 155, 'œ': 156, 'ž': 158, 'Ÿ': 159 };
const WIDE = { 133: 1000, 151: 1000, 153: 1000, 137: 1000, 140: 1000, 156: 944, 145: 222, 146: 222, 147: 333, 148: 333, 149: 350, 130: 222, 132: 333 };
const PLAIN = { '→': '->', '←': '<-', '↔': '<->', '⇒': '=>', '≤': '<=', '≥': '>=', '≠': '!=', '≈': '~', '−': '-', '‐': '-', '‑': '-', '✓': 'yes', '✔': 'yes', '✗': 'no', '✘': 'no', '′': "'", '″': '"', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', '\t': '    ' };
const ok = (c) => (c >= 32 && c < 127) || (c >= 160 && c <= 255);
// Text as the byte codes of the fonts' character set. `miss` counts characters that set does not have.
function ansi(s) {
  const codes = []; let miss = 0;
  for (const ch of String(s).replace(/\p{Extended_Pictographic}|️|‍/gu, '')) {
    const c = ch.codePointAt(0);
    if (ok(c)) codes.push(c);
    else if (CP1252[ch]) codes.push(CP1252[ch]);
    else if (PLAIN[ch] != null) for (const x of PLAIN[ch]) codes.push(x.charCodeAt(0));
    else {
      const base = ch.normalize('NFKD').replace(/[̀-ͯ]/g, '');
      if (base && [...base].every((x) => ok(x.codePointAt(0)))) for (const x of base) codes.push(x.codePointAt(0));
      else if (c >= 32) { codes.push(63); miss++; }
    }
  }
  return { codes, miss };
}
const widthOf = (c, font) => {
  if (font === 'F4') return 600;
  const t = font === 'F2' ? HELB : HELV;
  if (c < 127) return t[c - 32];
  if (WIDE[c]) return WIDE[c];
  const base = String.fromCharCode(c).normalize('NFD').charCodeAt(0);
  return base >= 32 && base < 127 ? t[base - 32] : 556;
};
const measure = (codes, font, size) => codes.reduce((n, c) => n + widthOf(c, font), 0) * size / 1000;
// How wide a piece of text is in Helvetica, the font a chart is laid out in (src/chart.js).
export const textWidth = (s, size, bold) => measure(ansi(s).codes, bold ? 'F2' : 'F1', size);
const hex = (codes) => '<' + codes.map((c) => c.toString(16).padStart(2, '0')).join('') + '>';
const fontOf = (r) => (r.code ? 'F4' : r.b ? 'F2' : r.i ? 'F3' : 'F1');

export async function pdf(md, title = 'Document', pics = {}) {
  const letters = (String(md).match(/\p{L}/gu) || []).length, lost = ansi(String(md).replace(/[^\p{L}]/gu, '')).miss;
  if (lost > 8 && lost > letters * 0.03) throw new Error('a PDF made here can only hold Western European letters, and this text has others. Make it as format "docx" instead, which holds any script.');
  const PW = 612, PH = 792, L = 66, R = 66, TOP = 70, BOTTOM = 72, WIDTH = PW - L - R;
  const pages = [[]]; let y = PH - TOP;
  const put = (op) => pages[pages.length - 1].push(op);
  const newPage = () => { pages.push([]); y = PH - TOP; };
  const need = (h) => { if (y - h < BOTTOM) newPage(); };
  const n2 = (v) => (Math.round(v * 100) / 100).toString();
  // Words of some runs laid out in lines no wider than `width`. Each line is a list of {codes, font}.
  const wrap = (rs, width, size) => {
    const lines = [[]]; let used = 0;
    const add = (codes, font) => { const line = lines[lines.length - 1], last = line[line.length - 1]; if (last && last.font === font) last.codes.push(...codes); else line.push({ codes: [...codes], font }); used += measure(codes, font, size); };
    for (const r of rs) {
      const font = fontOf(r), tokens = ansi(r.text).codes.reduce((acc, c) => { const sp = c === 32, last = acc[acc.length - 1]; if (last && last.sp === sp) last.codes.push(c); else acc.push({ sp, codes: [c] }); return acc; }, []);
      for (const tok of tokens) {
        const w = measure(tok.codes, font, size);
        if (tok.sp) { if (used > 0 && used + w <= width) add(tok.codes, font); continue; }
        if (used + w <= width) { add(tok.codes, font); continue; }
        if (used > 0) { lines.push([]); used = 0; }
        let rest = tok.codes;
        while (measure(rest, font, size) > width) { let k = 1; while (k < rest.length && measure(rest.slice(0, k + 1), font, size) <= width) k++; add(rest.slice(0, k), font); lines.push([]); used = 0; rest = rest.slice(k); }
        if (rest.length) add(rest, font);
      }
    }
    for (const line of lines) { const last = line[line.length - 1]; if (last) { while (last.codes[last.codes.length - 1] === 32) last.codes.pop(); } }
    return lines.filter((l, i) => l.some((s) => s.codes.length) || i === 0);
  };
  const draw = (line, x, yy, size, grey = 0.1) => { let at = x; for (const s of line) { if (!s.codes.length) continue; put(`BT ${n2(grey)} g /${s.font} ${n2(size)} Tf ${n2(at)} ${n2(yy)} Td ${hex(s.codes)} Tj ET`); at += measure(s.codes, s.font, size); } };
  const flow = (rs, { x = L, width = WIDTH, size = 11, lead = 15.5, grey = 0.1, after = 7 } = {}) => {
    for (const line of wrap(rs, width, size)) { need(lead); y -= lead; draw(line, x, y, size, grey); }
    y -= after;
  };
  // A chart, drawn from its list (src/chart.js) as lines and shapes, so it stays sharp at any size.
  const ink = (c) => { const n = parseInt(String(c).slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255].map((v) => n2(v / 255)).join(' '); };
  const picture = (list) => {
    const s = Math.min(WIDTH / list.w, 1), h = list.h * s; need(h + 12);
    const X = (v) => n2(L + v * s), Y = (v) => n2(y - v * s), path = (pts) => pts.map((p, i) => `${X(p[0])} ${Y(p[1])} ${i ? 'l' : 'm'}`).join(' ');
    for (const it of list.items) {
      const fade = it.opacity != null && it.opacity < 1;
      if (it.t === 'rect') put(`${ink(it.fill)} rg ${X(it.x)} ${Y(it.y + it.h)} ${n2(it.w * s)} ${n2(it.h * s)} re f`);
      else if (it.t === 'line') put(`${ink(it.stroke)} RG ${n2(it.width * s)} w ${X(it.x1)} ${Y(it.y1)} m ${X(it.x2)} ${Y(it.y2)} l S`);
      else if (it.t === 'poly') {
        if (it.fill) put(`q ${fade ? '/G1 gs ' : ''}${ink(it.fill)} rg ${path(it.pts)} h f Q`);
        if (it.stroke) put(`${ink(it.stroke)} RG ${n2(it.width * s)} w 1 j 1 J ${path(it.pts)} ${it.close ? 's' : 'S'}`);
      } else if (it.t === 'circle') {
        const cx = L + it.cx * s, cy = y - it.cy * s, r = it.r * s, k = r * 0.5523;
        put(`q ${fade ? '/G2 gs ' : ''}${ink(it.fill)} rg ${n2(cx + r)} ${n2(cy)} m ${n2(cx + r)} ${n2(cy + k)} ${n2(cx + k)} ${n2(cy + r)} ${n2(cx)} ${n2(cy + r)} c ${n2(cx - k)} ${n2(cy + r)} ${n2(cx - r)} ${n2(cy + k)} ${n2(cx - r)} ${n2(cy)} c ${n2(cx - r)} ${n2(cy - k)} ${n2(cx - k)} ${n2(cy - r)} ${n2(cx)} ${n2(cy - r)} c ${n2(cx + k)} ${n2(cy - r)} ${n2(cx + r)} ${n2(cy - k)} ${n2(cx + r)} ${n2(cy)} c f Q`);
      } else if (it.t === 'text') {
        const codes = ansi(it.text).codes, font = it.bold ? 'F2' : 'F1', size = it.size * s, w = measure(codes, font, size), back = it.anchor === 'end' ? w : it.anchor === 'middle' ? w / 2 : 0;
        const t = -(it.rot || 0) * Math.PI / 180, c = Math.cos(t), sn = Math.sin(t), px = L + it.x * s - back * c, py = y - it.y * s - back * sn;
        put(`BT ${ink(it.fill)} rg /${font} ${n2(size)} Tf ${n2(c)} ${n2(sn)} ${n2(-sn)} ${n2(c)} ${n2(px)} ${n2(py)} Tm ${hex(codes)} Tj ET`);
      }
    }
    put(`0.85 G 0.5 w ${n2(L)} ${n2(y - h)} ${n2(list.w * s)} ${n2(h)} re S`);
    y -= h + 12;
  };
  const all = blocks(md, pics);
  for (const [at, b] of all.entries()) {
    if (b.t === 'pic') { y -= 4; picture(pics[b.id].list); continue; }
    if (b.t === 'h') {
      const size = [20, 15, 12.5][b.level - 1], lead = size * 1.25, next = all[at + 1];
      if (y < PH - TOP) y -= [12, 10, 6][b.level - 1];
      // A heading is never left at the foot of a page with its chart on the next.
      need(lead + 34 + (next?.t === 'pic' ? Math.min(WIDTH / pics[next.id].list.w, 1) * pics[next.id].list.h + 20 : 0));
      flow(runs(b.text).map((r) => ({ ...r, b: true })), { size, lead, after: b.level === 1 ? 8 : 5 });
    } else if (b.t === 'p') flow(runs(b.text));
    else if (b.t === 'quote') flow(runs(b.text).map((r) => ({ ...r, i: true })), { x: L + 16, width: WIDTH - 16, grey: 0.35 });
    else if (b.t === 'li') {
      const x = L + 18 * b.depth, mark = ansi(b.mark).codes, gap = Math.max(14, measure(mark, 'F1', 11) + 5);
      need(15.5); draw([{ codes: mark, font: 'F1' }], x + 2, y - 15.5, 11);
      flow(runs(b.text), { x: x + gap + 2, width: WIDTH - 18 * b.depth - gap - 2, after: 3 });
    } else if (b.t === 'rule') { need(14); y -= 8; put(`0.75 G 0.6 w ${L} ${n2(y)} m ${PW - R} ${n2(y)} l S`); y -= 8; }
    else if (b.t === 'code') {
      const size = 9, lead = 12.2, per = Math.floor((WIDTH - 16) / (0.6 * size));
      const rows = b.lines.flatMap((l) => { const c = ansi(l.replace(/\t/g, '  ')).codes, out = []; for (let i = 0; i < Math.max(1, c.length); i += per) out.push(c.slice(i, i + per)); return out; });
      y -= 2;
      for (const c of rows) { need(lead); y -= lead; put(`0.95 g ${L} ${n2(y - 3.2)} ${WIDTH} ${n2(lead)} re f`); draw([{ codes: c, font: 'F4' }], L + 8, y, size, 0.15); }
      y -= 10;
    } else if (b.t === 'table') {
      const cols = Math.max(...b.rows.map((r) => r.length)), size = 9.5, lead = 12.4, pad = 5;
      const cell = (r, c, n) => runs(r[c] || '').map((x) => (n === 0 ? { ...x, b: true } : x));
      const want = Array.from({ length: cols }, (_, c) => Math.min(230, Math.max(34, ...b.rows.map((r, n) => cell(r, c, n).reduce((w, x) => w + measure(ansi(x.text).codes, fontOf(x), size), 0)))));
      const room = WIDTH - cols * pad * 2, sum = want.reduce((a, v) => a + v, 0), ws = want.map((v) => (sum > room ? v * room / sum : v) + pad * 2);
      y -= 3;
      b.rows.forEach((r, n) => {
        const cells = ws.map((w, c) => wrap(cell(r, c, n), w - pad * 2, size)), h = Math.max(...cells.map((l) => l.length)) * lead + pad * 2 - 2;
        need(h); let x = L;
        cells.forEach((lines, c) => {
          if (n === 0) put(`0.93 g ${n2(x)} ${n2(y - h)} ${n2(ws[c])} ${n2(h)} re f`);
          put(`0.72 G 0.5 w ${n2(x)} ${n2(y - h)} ${n2(ws[c])} ${n2(h)} re S`);
          lines.forEach((line, i) => draw(line, x + pad, y - pad - size + 1.2 - i * lead, size));
          x += ws[c];
        });
        y -= h;
      });
      y -= 12;
    }
  }
  const foot = ansi(String(title).slice(0, 70)).codes;
  pages.forEach((ops, i) => { const txt = [...foot, 32, 32, 183, 32, 32, ...ansi(`${i + 1} / ${pages.length}`).codes]; ops.push(`BT 0.5 g /F1 8.5 Tf ${L} 40 Td ${hex(txt)} Tj ET`); });

  // The file: a catalog, the page tree, four fonts, then a page and its drawing for each page, and the title.
  const objs = [], add = (bodyBytes) => { objs.push(bodyBytes); return objs.length; };
  const text = (s) => latin(s);
  add(text('<< /Type /Catalog /Pages 2 0 R >>'));
  add(null); // the page tree, written once the pages are numbered
  for (const f of ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Courier']) add(text(`<< /Type /Font /Subtype /Type1 /BaseFont /${f} /Encoding /WinAnsiEncoding >>`));
  const kids = [];
  for (const ops of pages) {
    const packed = await squeeze(latin(ops.join('\n')), 'deflate');
    const stream = add(join([text(`<< /Length ${packed.length} /Filter /FlateDecode >>\nstream\n`), packed, text('\nendstream')]));
    kids.push(add(text(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R >> /ExtGState << /G1 << /ca 0.16 >> /G2 << /ca 0.8 >> >> >> /Contents ${stream} 0 R >>`)));
  }
  objs[1] = text(`<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => k + ' 0 R').join(' ')}] >>`);
  const t16 = 'FEFF' + [...String(title).slice(0, 120)].flatMap((ch) => { const u = []; for (let i = 0; i < ch.length; i++) u.push(ch.charCodeAt(i).toString(16).padStart(4, '0')); return u; }).join('');
  const info = add(text(`<< /Title <${t16}> /Producer (Zero Lux) >>`));
  const out = [latin('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')], offsets = []; let at = out[0].length;
  objs.forEach((o, i) => { const chunk = join([text(`${i + 1} 0 obj\n`), o, text('\nendobj\n')]); offsets.push(at); out.push(chunk); at += chunk.length; });
  out.push(text(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${at}\n%%EOF\n`));
  return join(out);
}

// ---- making, keeping and serving ----
// The name a file is saved under: plain letters, digits, dashes and dots, with the format's own extension.
export const fileName = (name, format) => (String(name || '').normalize('NFKD').replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/[\s_]+/g, '-').replace(/-{2,}/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'file') + '.' + format;
// Returns { bytes, type, name }, or throws with words the agent can act on.
export async function makeFile({ name, format, content, pics = {} }) {
  if (!Object.hasOwn(OUT_TYPES, format)) throw new Error('format is one of ' + Object.keys(OUT_TYPES).join(', ') + '.');
  const text = String(content ?? '');
  if (text.trim().length < 2) throw new Error('the file has no content.');
  if (text.length > OUT_CHARS) throw new Error('the file is too long. Keep it under ' + OUT_CHARS + ' characters.');
  if ((format === 'xlsx' || format === 'csv') && !csvRows(text).length) throw new Error('the spreadsheet has no rows. Write the content as CSV text with a header row.');
  const full = fileName(name, format), title = full.replace(/\.[a-z]+$/, '').replace(/-/g, ' ');
  const shown = format === 'pptx' ? await pptx(text, pics) : null; // pics here are what picturesIn found (src/slides.js)
  const bytes = shown ? shown.bytes : format === 'pdf' ? await pdf(text, title, pics) : format === 'docx' ? await docx(text, pics) : format === 'xlsx' ? await xlsx(text) : enc.encode(format === 'csv' ? safeCsv(text) : text);
  if (bytes.length > OUT_MAX) throw new Error(shown && Object.keys(pics).length ? 'the deck came out too large to keep. Leave out a picture, or make it shorter.' : 'the file came out too large to keep. Make it shorter.');
  return { bytes, type: OUT_TYPES[format], name: full, ...(shown ? { slides: shown.slides } : {}) };
}
export async function keepFile(env, runId, agentId, file) {
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  await env.DB.prepare('INSERT INTO outfiles (id, run_id, agent_id, name, type, size, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(id, String(runId || ''), agentId, file.name, file.type, file.bytes.length, file.bytes.buffer.slice(file.bytes.byteOffset, file.bytes.byteOffset + file.bytes.length), new Date().toISOString()).run();
  return 'https://zerolux.fun/api/out/' + id + '/' + file.name;
}
// Take back a file by its address (the agent made it again, corrected).
export async function dropFile(env, url) {
  const id = /\/api\/out\/([0-9a-f]{32})\//.exec(String(url))?.[1];
  if (id) await env.DB.prepare('DELETE FROM outfiles WHERE id = ?').bind(id).run();
}
// The file behind one address, for a part of Zero Lux that sends it on (the Telegram chat): { name, type, bytes } or null.
export async function readFile(env, id) {
  const f = /^[0-9a-f]{32}$/.test(String(id)) ? await env.DB.prepare('SELECT name, type, body FROM outfiles WHERE id = ?').bind(id).first().catch(() => null) : null;
  return f ? { name: f.name, type: f.type, bytes: new Uint8Array(f.body) } : null;
}
// Every file address in an answer, in order, each once.
export const filesIn = (text) => [...new Map([...String(text || '').matchAll(OUT_URL)].map((m) => [m[1], { id: m[1], name: m[2], url: m[0] }])).values()];
// An answer with every file the run made in it: a file the agent made and then forgot to mention is added at the end.
export const withFiles = (output, made) => {
  if (typeof output !== 'string' || !made?.length) return output;
  const missing = made.filter((u) => !output.includes(u));
  return missing.length ? output.replace(/\s+$/, '') + '\n\n' + missing.join('\n') : output;
};
// GET /api/out/<id>/<name>: the file, always as a download. Fixed type, no sniffing, no script.
export async function getFile(env, id) {
  const f = await readFile(env, id);
  if (!f) return new Response('That file is no longer kept.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=60' } });
  return new Response(f.bytes, { status: 200, headers: {
    'content-type': Object.values(OUT_TYPES).includes(f.type) ? f.type : 'application/octet-stream',
    'content-disposition': `attachment; filename="${f.name.replace(/[^A-Za-z0-9._-]/g, '')}"`,
    'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox",
    'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin', 'x-robots-tag': 'noindex',
  } });
}
