// Slides an agent hands back (make_file with format "pptx"): a PowerPoint deck written from Markdown. Like the Word and
// Excel files (src/outfile.js) it is the zipped XML the format is, built here with no outside service and no library.
//
// How the Markdown is read:
//   # Title            the deck's title slide, with the paragraph under it as the line below the title
//   ## Heading         a new slide with that title. A heading with nothing under it is a section slide.
//   ---                a new slide with no title
//   - points, 1. steps, paragraphs, ### small headings, > quotes, code and tables go on the slide as they are
//   a line that is nothing but the address of a chart or a picture places it on the slide
//
// Nothing here trusts a program to shrink text to fit: every slide is laid out by measuring the words, the text size is
// chosen so the slide holds what it was given, and what still does not fit carries on to the next slide under the same
// title. The letters are measured as Helvetica and set in Arial, which is as wide letter for letter.

import { zip, xml, runs, blocks, textWidth } from './outfile.js';

export const SLIDES_MAX = 60;
export const SLIDE_COLS = 8; // the widest table a slide holds
const EMU = 12700; // one point
const SW = 960, SH = 540, MX = 54, BW = SW - 2 * MX, BOTTOM = 492; // a 16:9 slide, in points
const INK = '1F2933', SOFT = '5B6770', ACCENT = '2563EB', RULE = 'D5D9DE', HEAD = 'F1F3F5';
const FONT = 'Arial', MONO = 'Consolas', LH = 1.2;
const SIZES = [24, 22, 20, 18, 16], CARRY = 16; // body text sizes tried, largest first, and the size of a slide that carries on

// ---- measuring ----
const plain = (s) => runs(String(s ?? '')).map((r) => r.text).join('');
function widthOf(s, size, bold) {
  let latin = '', wide = 0, other = 0;
  for (const ch of String(s)) { const c = ch.codePointAt(0); if (c < 0x250 || (c >= 0x2000 && c < 0x2070)) latin += ch; else if (c >= 0x2e80) wide++; else other++; }
  return textWidth(latin, size, bold) + wide * size + other * size * 0.6;
}
// How many lines a text takes in a box: a little more than its width says, since a line breaks at a word.
const lines = (text, size, width, bold) => Math.max(1, Math.ceil(widthOf(plain(text), size, bold) * 1.08 / Math.max(40, width)));
const indentOf = (it, S) => (it.depth + 1) * 1.15 * S; // a point's mark stands under the title's first letter
function heightOf(it, S, w) {
  if (it.k === 'li') return lines(it.text, S, w - indentOf(it, S)) * S * LH + 0.35 * S;
  if (it.k === 'sub') return lines(it.text, S + 2, w, true) * (S + 2) * LH + 0.35 * S;
  if (it.k === 'quote') return lines(it.text, S, w - S) * S * LH + 0.5 * S;
  if (it.k === 'code') { const cs = 0.8 * S; return Math.max(1, Math.ceil(it.text.length * cs * 0.6 / w)) * cs * LH + (it.last ? 0.5 * S : 0); }
  return lines(it.text, S, w) * S * LH + 0.5 * S;
}

// ---- the Markdown as a deck ----
// A long paragraph as several, cut between sentences, so it can carry on to the next slide.
const pieces = (text, max = 420) => {
  if (text.length <= max) return [text];
  const out = []; let cur = '';
  for (const s of text.split(/(?<=[.!?。])\s+/)) { if (cur && (cur + ' ' + s).length > max) { out.push(cur); cur = s; } else cur = cur ? cur + ' ' + s : s; }
  if (cur) out.push(cur);
  return out;
};
// { cover: { title, sub: [text] } | null, sections: [{ title, body: [item] }] }
// Items: {k:'p'|'sub'|'quote', text} {k:'li', depth, mark, text} {k:'code', text, first, last} {k:'table', rows} {k:'pic', id}
export function deck(md, pics = {}) {
  const all = blocks(md, pics), starts = (b) => !b || b.t === 'rule' || (b.t === 'h' && b.level <= 2);
  let i = 0, cover = null;
  if (all[0]?.t === 'h' && all[0].level === 1) {
    const sub = []; let j = 1;
    while (j < all.length && all[j].t === 'p' && sub.length < 3) sub.push(all[j++].text);
    if (starts(all[j])) { cover = { title: all[0].text, sub }; i = j; } // otherwise the first heading is an ordinary slide
  }
  const sections = []; let cur = null;
  for (; i < all.length; i++) {
    const b = all[i];
    if (b.t === 'h' && b.level <= 2) { cur = { title: b.text, body: [] }; sections.push(cur); continue; }
    if (b.t === 'rule') { cur = null; continue; }
    if (!cur) { cur = { title: '', body: [] }; sections.push(cur); }
    if (b.t === 'h') cur.body.push({ k: 'sub', text: b.text });
    else if (b.t === 'p') for (const text of pieces(b.text)) cur.body.push({ k: 'p', text });
    else if (b.t === 'li') cur.body.push({ k: 'li', depth: b.depth, mark: b.mark, text: b.text });
    else if (b.t === 'quote') cur.body.push({ k: 'quote', text: b.text });
    else if (b.t === 'code') b.lines.forEach((text, n) => cur.body.push({ k: 'code', text, first: n === 0, last: n === b.lines.length - 1 }));
    else if (b.t === 'table') cur.body.push({ k: 'table', rows: b.rows });
    else if (b.t === 'pic') cur.body.push({ k: 'pic', id: b.id });
  }
  return { cover, sections };
}

// ---- laying a slide out ----
// A table at one text size: how wide each column is and how tall each row.
function tableAt(rows, T, w) {
  const cols = Math.max(...rows.map((r) => r.length));
  const want = Array.from({ length: cols }, (_, c) => Math.min(w * 0.5, Math.max(48, ...rows.map((r, n) => widthOf(plain(r[c] || ''), T, n === 0) + 18))));
  const sum = want.reduce((a, b) => a + b, 0), widths = want.map((x) => x * w / sum);
  const heights = rows.map((r, n) => Math.max(...Array.from({ length: cols }, (_, c) => lines(r[c] || '', T, widths[c] - 16, n === 0))) * T * LH + 12);
  return { cols, widths, heights };
}
// The items of one slide's body set down a region from top to bottom: an array of pages, each an array of shapes.
function flow(items, S, x, w, top, bottom, pics) {
  const pages = [[]]; let y = top, box = null;
  const page = () => pages[pages.length - 1];
  const next = () => { pages.push([]); y = top; box = null; };
  for (const it of items) {
    if (it.k === 'pic') {
      const p = pics[it.id], least = p.chart ? 300 : 190; // a chart's own lettering is unreadable any smaller
      if (y > top && bottom - y - 10 < least) next();
      const at = y > top ? y + 10 : y, k = Math.min(w / p.w, (bottom - at) / p.h), pw = p.w * k, ph = p.h * k;
      page().push({ k: 'pic', id: it.id, x: x + (w - pw) / 2, y: at, w: pw, h: ph }); y = at + ph + 10; box = null;
      continue;
    }
    if (it.k === 'table') {
      const rows = it.rows.map((r) => r.map((c) => String(c ?? '')));
      if (Math.max(...rows.map((r) => r.length)) > SLIDE_COLS) throw new Error('a table on a slide holds at most ' + SLIDE_COLS + ' columns. Show fewer columns, or put the whole table in an xlsx file.');
      const sum = (a) => a.reduce((p, q) => p + q, 0), put = (rs, T, m, at) => { page().push({ k: 'table', x, y: at, w, size: T, rows: rs, widths: m.widths, heights: m.heights }); y = at + sum(m.heights) + 12; box = null; };
      const fit = (room, sizes) => { for (const T of sizes) { const m = tableAt(rows, T, w); if (sum(m.heights) <= room) return [T, m]; } return null; };
      let at = y > top ? y + 6 : y, got = fit(bottom - at, [14, 12, 11]);
      if (!got && y > top) { next(); at = top; got = fit(bottom - top, [14, 12, 11, 10]); }
      if (got) { put(rows, got[0], got[1], at); continue; }
      // Too long for one slide: it carries on, with the column names again at the top of each.
      const T = 11, m = tableAt(rows, T, w); let from = 1;
      while (from < rows.length) {
        let to = from, h = m.heights[0];
        while (to < rows.length && (to === from || h + m.heights[to] <= bottom - top)) h += m.heights[to++];
        put([rows[0], ...rows.slice(from, to)], T, { widths: m.widths, heights: [m.heights[0], ...m.heights.slice(from, to)] }, top);
        from = to; if (from < rows.length) next();
      }
      continue;
    }
    const h = heightOf(it, S, w), n = items.indexOf(it);
    // What must stay with this item: the rest of a block of code that fits on one slide, and the text under a small heading.
    let kept = h;
    if (it.k === 'code' && it.first) { for (let j = n + 1; j < items.length && items[j].k === 'code' && !items[j].first; j++) kept += heightOf(items[j], S, w); if (kept > bottom - top) kept = h; }
    else if (it.k === 'sub' && items[n + 1] && items[n + 1].k !== 'pic' && items[n + 1].k !== 'table') kept += heightOf(items[n + 1], S, w);
    if (y > top && y + kept > bottom) next();
    if (!box) { box = { k: 'text', x, y, w, h: 0, size: S, paras: [] }; page().push(box); }
    box.paras.push(it); box.h += h; y += h;
  }
  return pages;
}
// A title's size and height: the largest size at which it takes two lines or fewer.
function titleAt(text, sizes, most = 2) {
  for (const size of sizes) { const n = lines(text, size, BW, true); if (n <= most || size === sizes[sizes.length - 1]) return { size, h: Math.min(n, most + 2) * size * 1.15 }; }
}
// A slide that is only a title: the cover, or a section. The bar, the title and the lines under it, centred as one.
function opener(title, sub, sizes) {
  const t = titleAt(title, sizes, 3), under = sub.map((text) => ({ k: 'p', text })), uh = under.reduce((n, it) => n + heightOf(it, 20, BW), 0);
  const top = Math.max(40, (SH - (22 + t.h + (uh ? 14 + uh : 0))) / 2 - 8), shapes = [{ k: 'bar', x: MX, y: top, w: 64, h: 6 }, { k: 'title', x: MX, y: top + 22, w: BW, h: t.h, size: t.size, text: title }];
  if (uh) shapes.push({ k: 'text', x: MX, y: top + 22 + t.h + 14, w: BW, h: uh, size: 20, color: SOFT, paras: under });
  return shapes;
}
// One section as its slides.
function slidesOf(sec, pics) {
  if (!sec.body.length) return [opener(sec.title, [], [36, 32, 28])];
  const t = sec.title ? titleAt(sec.title, [30, 26, 22]) : null, top = t ? 38 + t.h + 18 : 46;
  const head = t ? [{ k: 'title', x: MX, y: 38, w: BW, h: t.h, size: t.size, text: sec.title }] : [];
  const shown = sec.body.filter((it) => it.k === 'pic'), words = sec.body.filter((it) => it.k !== 'pic');
  // One picture that is not a chart, and words with no table: the words on the left, the picture on the right.
  if (shown.length === 1 && !pics[shown[0].id].chart && words.length && !words.some((it) => it.k === 'table')) {
    const p = pics[shown[0].id], half = BW * 0.48, k = Math.min(half / p.w, (BOTTOM - top) / p.h);
    for (const S of SIZES) {
      const pages = flow(words, S, MX, half, top, BOTTOM, pics);
      if (pages.length === 1) return [[...head, ...pages[0], { k: 'pic', id: shown[0].id, x: MX + BW - half + (half - p.w * k) / 2, y: top, w: p.w * k, h: p.h * k }]];
    }
  }
  for (const S of SIZES) { const pages = flow(sec.body, S, MX, BW, top, BOTTOM, pics); if (pages.length === 1) return [[...head, ...pages[0]]]; }
  return flow(sec.body, CARRY, MX, BW, top, BOTTOM, pics).map((page) => [...head, ...page]);
}
// The whole deck as slides, each an array of shapes with their places in points. Throws with words the agent can act on.
export function plan(md, pics = {}) {
  const d = deck(md, pics), out = [];
  if (d.cover) out.push(opener(d.cover.title, d.cover.sub, [44, 38, 32, 28]));
  for (const sec of d.sections) out.push(...slidesOf(sec, pics));
  if (!out.length) throw new Error('the deck has no slides. Write the deck\'s title as a "# " heading and each slide as a "## " heading with its points under it.');
  if (out.length > SLIDES_MAX) throw new Error('the deck came out at ' + out.length + ' slides and the most is ' + SLIDES_MAX + '. Say less on each slide, or make fewer slides.');
  out.forEach((shapes, n) => { if (n > 0 || !d.cover) shapes.push({ k: 'num', x: SW - MX - 80, y: 508, w: 80, h: 14, text: String(n + 1) }); });
  return out;
}

// ---- the XML ----
const E = (pt) => Math.round(pt * EMU);
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const rels = (pairs) => HEADER + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + pairs.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}${type}" Target="${target}"/>`).join('') + '</Relationships>';
const xfrm = (o, tag = 'a') => `<${tag}:xfrm><a:off x="${E(o.x)}" y="${E(o.y)}"/><a:ext cx="${E(o.w)}" cy="${E(o.h)}"/></${tag}:xfrm>`;
const fill = (hex) => `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`;
const rPr = (size, o = {}) => `<a:rPr sz="${Math.round(size * 100)}" b="${o.b ? 1 : 0}" i="${o.i ? 1 : 0}" dirty="0">${fill(o.color || INK)}<a:latin typeface="${o.code ? MONO : FONT}"/><a:cs typeface="${o.code ? MONO : FONT}"/></a:rPr>`;
const run = (r, size, o = {}) => `<a:r>${rPr(r.code ? size * 0.9 : size, { ...o, b: o.b || r.b, i: o.i || r.i, code: o.code || r.code })}<a:t>${xml(r.text)}</a:t></a:r>`;
// One paragraph: `pPr` is its attributes, `inner` what stands inside its properties after the spacing.
const para = (text, size, o = {}, pPr = '', after = 0, inner = '<a:buNone/>') => `<a:p><a:pPr${pPr}><a:lnSpc><a:spcPct val="100000"/></a:lnSpc><a:spcBef><a:spcPts val="0"/></a:spcBef><a:spcAft><a:spcPts val="${Math.round(after * 100)}"/></a:spcAft>${inner}</a:pPr>${(o.raw ? [{ text }] : runs(String(text ?? ''))).map((r) => run(r, size, o)).join('')}</a:p>`;
function paraOf(it, S, color) {
  if (it.k === 'li') {
    const left = E(indentOf(it, S)), hang = E(1.15 * S), n = /^\d+/.exec(it.mark)?.[0];
    const mark = n ? `<a:buFont typeface="${FONT}"/><a:buAutoNum type="arabicPeriod" startAt="${Math.min(32767, Math.max(1, Number(n)))}"/>` : `<a:buFont typeface="${FONT}"/><a:buChar char="•"/>`;
    return para(it.text, S, { color }, ` marL="${left}" indent="-${hang}"`, 0.35 * S, mark);
  }
  if (it.k === 'sub') return para(it.text, S + 2, { b: true, color }, ' marL="0" indent="0"', 0.35 * S);
  if (it.k === 'quote') return para(it.text, S, { i: true, color: SOFT }, ` marL="${E(S)}" indent="0"`, 0.5 * S);
  if (it.k === 'code') return para(it.text || ' ', 0.8 * S, { code: true, raw: true, color }, ' marL="0" indent="0"', it.last ? 0.5 * S : 0);
  return para(it.text, S, { color }, ' marL="0" indent="0"', 0.5 * S);
}
const BODY_PR = '<a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="t"><a:normAutofit/></a:bodyPr><a:lstStyle/>';
const box = (id, name, o, body) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name} ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(o)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody>${BODY_PR}${body}</p:txBody></p:sp>`;
const NUMBER = /^[-+(]?[$€£¥]?\d[\d,.]*\)?\s?[%a-zA-Z]{0,3}$/;
function shapeXml(s, id, relOf, pics) {
  if (s.k === 'title') return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Title ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(s)}</p:spPr><p:txBody>${BODY_PR}${para(s.text, s.size, { b: true }, ' algn="l"')}</p:txBody></p:sp>`;
  if (s.k === 'bar') return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Bar ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(s)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill(ACCENT)}<a:ln><a:noFill/></a:ln></p:spPr></p:sp>`;
  if (s.k === 'num') return box(id, 'Number', s, para(s.text, 10, { color: SOFT }, ' algn="r"'));
  if (s.k === 'text') return box(id, 'Text', s, s.paras.map((it) => paraOf(it, s.size, s.color)).join(''));
  if (s.k === 'pic') return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}" descr="${xml(pics[s.id].title || 'Picture')}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${relOf(s.id)}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(s)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
  // A table: the column names on a grey row, a hairline under every row, figures set to the right.
  const cols = s.widths.length, none = (k) => `<a:${k} w="0"><a:noFill/></a:${k}>`;
  const right = Array.from({ length: cols }, (_, c) => { const held = s.rows.slice(1).map((r) => plain(r[c] || '').trim()).filter(Boolean); return held.length > 0 && held.every((v) => NUMBER.test(v)); }); // a column of figures, its name included
  const cell = (text, n, c) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${para(text, s.size, { b: n === 0 }, right[c] ? ' algn="r"' : ' algn="l"')}</a:txBody><a:tcPr marL="${E(8)}" marR="${E(8)}" marT="${E(6)}" marB="${E(6)}" anchor="ctr">${none('lnL')}${none('lnR')}${none('lnT')}<a:lnB w="9525">${fill(RULE)}</a:lnB>${n === 0 ? fill(HEAD) : '<a:noFill/>'}</a:tcPr></a:tc>`;
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${xfrm({ ...s, h: s.heights.reduce((a, b) => a + b, 0) }, 'p')}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${s.widths.map((w) => `<a:gridCol w="${E(w)}"/>`).join('')}</a:tblGrid>`
    + s.rows.map((r, n) => `<a:tr h="${E(s.heights[n])}">${Array.from({ length: cols }, (_, c) => cell(r[c] || '', n, c)).join('')}</a:tr>`).join('') + '</a:tbl></a:graphicData></a:graphic></p:graphicFrame>';
}
const TREE = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const TITLE_PH = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm({ x: MX, y: 38, w: BW, h: 40 })}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr vert="horz" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="t"><a:normAutofit/></a:bodyPr><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Title</a:t></a:r></a:p></p:txBody></p:sp>`;
const level = (size, bold) => `<a:lvl1pPr marL="0" indent="0" algn="l"><a:buNone/><a:defRPr sz="${size}" b="${bold}" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr>`;
const THEME = (() => {
  const three = (s) => s.repeat(3), colour = (k, v) => `<a:${k}><a:srgbClr val="${v}"/></a:${k}>`, face = `<a:latin typeface="${FONT}"/><a:ea typeface=""/><a:cs typeface=""/>`;
  return HEADER + '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Plain"><a:themeElements><a:clrScheme name="Plain">'
    + colour('dk1', INK) + colour('lt1', 'FFFFFF') + colour('dk2', SOFT) + colour('lt2', HEAD) + colour('accent1', ACCENT) + colour('accent2', '0F9D8A') + colour('accent3', 'D97706') + colour('accent4', 'DC2626') + colour('accent5', '7C3AED') + colour('accent6', '4B5563') + colour('hlink', ACCENT) + colour('folHlink', '7C3AED')
    + `</a:clrScheme><a:fontScheme name="Plain"><a:majorFont>${face}</a:majorFont><a:minorFont>${face}</a:minorFont></a:fontScheme><a:fmtScheme name="Plain"><a:fillStyleLst>${three('<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>')}</a:fillStyleLst><a:lnStyleLst>${[6350, 12700, 19050].map((w) => `<a:ln w="${w}" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>`).join('')}</a:lnStyleLst><a:effectStyleLst>${three('<a:effectStyle><a:effectLst/></a:effectStyle>')}</a:effectStyleLst><a:bgFillStyleLst>${three('<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>')}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
})();

// Returns { bytes, slides }. `pics` is what picturesIn found: { id: { bytes, ext, w, h, title, chart } }.
export async function pptx(md, pics = {}) {
  const slides = plan(md, pics), media = []; // the pictures placed so far, each once in the file
  const parts = slides.map((shapes, n) => {
    const mine = []; // this slide's pictures, in the order its relationships name them
    const relOf = (id) => { let g = media.indexOf(id); if (g < 0) { media.push(id); g = media.length - 1; } let at = mine.indexOf(g); if (at < 0) { mine.push(g); at = mine.length - 1; } return 'rId' + (at + 2); };
    const body = shapes.map((s, i) => shapeXml(s, i + 2, relOf, pics)).join('');
    return [
      { name: `ppt/slides/slide${n + 1}.xml`, data: HEADER + `<p:sld ${NS}><p:cSld><p:spTree>${TREE}${body}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>` },
      { name: `ppt/slides/_rels/slide${n + 1}.xml.rels`, data: rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ...mine.map((g, i) => ['rId' + (i + 2), 'image', `../media/image${g + 1}.${pics[media[g]].ext}`])]) },
    ];
  }).flat();
  const kinds = new Set(media.map((id) => pics[id].ext)), P = 'application/vnd.openxmlformats-officedocument.presentationml.';
  const bytes = await zip([
    { name: '[Content_Types].xml', data: HEADER + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' + (kinds.has('png') ? '<Default Extension="png" ContentType="image/png"/>' : '') + (kinds.has('jpeg') ? '<Default Extension="jpeg" ContentType="image/jpeg"/>' : '')
      + `<Override PartName="/ppt/presentation.xml" ContentType="${P}presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${P}slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${P}slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>`
      + slides.map((_, n) => `<Override PartName="/ppt/slides/slide${n + 1}.xml" ContentType="${P}slide+xml"/>`).join('') + '</Types>' },
    { name: '_rels/.rels', data: rels([['rId1', 'officeDocument', 'ppt/presentation.xml']]) },
    { name: 'ppt/presentation.xml', data: HEADER + `<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, n) => `<p:sldId id="${256 + n}" r:id="rId${n + 3}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${E(SW)}" cy="${E(SH)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>` },
    { name: 'ppt/_rels/presentation.xml.rels', data: rels([['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'theme', 'theme/theme1.xml'], ...slides.map((_, n) => ['rId' + (n + 3), 'slide', `slides/slide${n + 1}.xml`])]) },
    { name: 'ppt/slideMasters/slideMaster1.xml', data: HEADER + `<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${TREE}${TITLE_PH}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle>${level(2800, 1)}</p:titleStyle><p:bodyStyle>${level(2000, 0)}</p:bodyStyle><p:otherStyle>${level(1800, 0)}</p:otherStyle></p:txStyles></p:sldMaster>` },
    { name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels', data: rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']]) },
    { name: 'ppt/slideLayouts/slideLayout1.xml', data: HEADER + `<p:sldLayout ${NS} type="titleOnly" preserve="1"><p:cSld name="Title Only"><p:spTree>${TREE}${TITLE_PH}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>` },
    { name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', data: rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]) },
    { name: 'ppt/theme/theme1.xml', data: THEME },
    ...media.map((id, g) => ({ name: `ppt/media/image${g + 1}.${pics[id].ext}`, data: pics[id].bytes })),
    ...parts,
  ]);
  return { bytes, slides: slides.length };
}

// ---- the pictures a deck names ----
// A PNG's or a JPEG's size, read from its own header: { ext, w, h }, or null for anything else.
export function sizeOf(b) {
  const u16 = (i) => (b[i] << 8) | b[i + 1];
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) { const w = u16(16) * 65536 + u16(18), h = u16(20) * 65536 + u16(22); return w > 0 && h > 0 ? { ext: 'png', w, h } : null; }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd9)) { i += 2; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) { const h = u16(i + 5), w = u16(i + 7); return w > 0 && h > 0 ? { ext: 'jpeg', w, h } : null; }
      i += 2 + u16(i + 2);
    }
  }
  return null;
}
// Every chart and picture a deck's text names by its address, read from where this run's pictures are kept.
export async function picturesIn(env, text) {
  const ids = [...new Set([...String(text || '').matchAll(/https:\/\/zerolux\.fun\/api\/images\/([0-9a-f]{32})/g)].map((m) => m[1]))].slice(0, 12), out = {};
  for (const id of ids) {
    const row = await env.DB.prepare('SELECT i.body AS body, c.spec AS spec FROM images i LEFT JOIN charts c ON c.id = i.id WHERE i.id = ?').bind(id).first().catch(() => null);
    if (!row) continue;
    const bytes = new Uint8Array(row.body), size = sizeOf(bytes);
    if (!size) continue; // a kind of picture a slide cannot hold is left as its address
    let title = ''; try { title = row.spec ? String(JSON.parse(row.spec).title || '') : ''; } catch { /* a chart with no readable title is shown all the same */ }
    out[id] = { bytes, ...size, title, chart: !!row.spec };
  }
  return out;
}
