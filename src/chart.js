// Charts (the make_chart tool): a line, area, bar, stacked bar, pie or scatter chart drawn from the exact numbers the
// agent passes. Nothing here is a picture model: the chart is laid out by this code, so a bar is as tall as its number
// and a label says what was sent. No outside service is called and a chart costs nothing beyond the run's own words.
//
// A chart is first a drawing list: {w, h, items}, where an item is a rect, a line, a poly (an open or closed run of
// points), a circle or a text. That one list is written three ways: as SVG (svgOf, below), which src/raster.js turns
// into the PNG the customer sees at /api/images/<id>; as drawing commands inside a PDF (src/outfile.js); and as that
// same PNG placed in a Word file. The numbers a chart was drawn from are kept in D1 (the charts table) for as long as
// its picture is, so a file made later in the run can draw it again.

import { textWidth, xml } from './outfile.js';

export const CHART_MAX = 4; // charts one run may make
export const CHART_KINDS = ['line', 'area', 'bar', 'stacked_bar', 'pie', 'scatter'];
const MAX_SERIES = 8, MAX_POINTS = 400, MAX_BARS = 40, MAX_BAR_MARKS = 160, MAX_SLICES = 12;
export const CHART_URL = /https:\/\/zerolux\.fun\/api\/images\/([0-9a-f]{32})(?![0-9a-f])/g;

export const CHART_DEF = {
  type: 'function',
  function: {
    name: 'make_chart',
    description: 'Draw a chart from exact numbers and get its web address back. The chart is drawn from the numbers you pass and nothing else, so pass real figures you have, never estimates made up to fill a chart. kind "line" or "area": values along "labels" in order (dates, months, steps), up to ' + MAX_POINTS + ' points. kind "bar": one bar for each label and series, side by side. kind "stacked_bar": the series stacked on each label. kind "pie": one series, one slice for each label, at most ' + MAX_SLICES + ' slices. kind "scatter": each series is "points", a list of [x, y] pairs, and "labels" is left out. Every series has a "name" and, except for scatter, "values" with one number for each label (null where there is no figure). Give the unit with "prefix" (such as "$") or "suffix" (such as "%" or "ms"), and say where the numbers came from in "note". Put the address you get on a line of its own in your answer where the chart belongs. To place the chart in a PDF or Word file made with make_file, put the address on a line of its own in that file\'s content. At most ' + CHART_MAX + ' charts a run.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: CHART_KINDS },
        title: { type: 'string', description: 'What the chart shows, in a few words.' },
        labels: { type: 'array', items: { type: 'string' }, description: 'The names along the bottom, or the names of the slices of a pie.' },
        series: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, values: { type: 'array', items: { type: ['number', 'null'] } }, points: { type: 'array', items: { type: 'array', items: { type: 'number' } } } } } },
        x_title: { type: 'string' }, y_title: { type: 'string' },
        prefix: { type: 'string' }, suffix: { type: 'string' },
        note: { type: 'string', description: 'A short line under the chart: the source of the numbers, or the date they are from.' },
      },
      required: ['kind', 'title', 'series'],
    },
  },
};

// ---- what was asked for, made safe ----
const str = (v, max) => String(v ?? '').replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, '').replace(/\s+/g, ' ').trim().slice(0, max);
// The letters the chart's font holds. Words in another script would come out as empty boxes, so they are refused.
const OTHER_SCRIPT = /[^\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}\p{Script=Inherited}]/u;
const drawable = (spec) => {
  const words = [spec.title, spec.x_title, spec.y_title, spec.prefix, spec.suffix, spec.note, ...(spec.labels || []), ...spec.series.map((s) => s.name)];
  if (words.some((w) => OTHER_SCRIPT.test(w))) throw new Error('the words on a chart (title, labels, names, note) can be drawn in Latin, Greek and Cyrillic letters only. Write them in one of those, and give the original words in your answer.');
  return spec;
};
const BIG = 1e15;
// A number as sent: a number, or text such as "1,250.5", "$12" or "8%". Anything else is NaN.
export const num = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) && Math.abs(v) <= BIG ? v : NaN;
  if (typeof v !== 'string') return NaN;
  const t = v.replace(/[\s,$€£%]/g, '');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return NaN;
  const n = Number(t); return Number.isFinite(n) && Math.abs(n) <= BIG ? n : NaN;
};
const empty = (v) => v == null || v === '';

// The chart as it will be drawn, or an error whose words tell the agent what to change.
export function cleanChart(a) {
  const kind = String(a?.kind || '').toLowerCase().trim().replace(/[\s-]+/g, '_');
  if (!CHART_KINDS.includes(kind)) throw new Error('kind is one of ' + CHART_KINDS.join(', ') + '.');
  const spec = { kind, title: str(a.title, 120), x_title: str(a.x_title, 60), y_title: str(a.y_title, 60), prefix: str(a.prefix, 4), suffix: str(a.suffix, 8), note: str(a.note, 160) };
  if (!spec.title) throw new Error('give the chart a title that says what it shows.');
  const raw = Array.isArray(a.series) ? a.series.filter((s) => s && typeof s === 'object') : [];
  if (!raw.length) throw new Error('"series" is a list with at least one {name, values}.');
  if (raw.length > MAX_SERIES) throw new Error('a chart holds at most ' + MAX_SERIES + ' series. Draw fewer, or make two charts.');
  if (kind === 'scatter') {
    spec.series = raw.map((s, i) => {
      const pts = Array.isArray(s.points) ? s.points : [];
      if (!pts.length) throw new Error('series ' + (i + 1) + ' has no "points". For a scatter chart each series is {name, points: [[x, y], ...]}.');
      if (pts.length > MAX_POINTS) throw new Error('series ' + (i + 1) + ' has ' + pts.length + ' points and a chart holds ' + MAX_POINTS + ' a series.');
      return { name: str(s.name, 40), points: pts.map((p, n) => {
        const x = num(Array.isArray(p) ? p[0] : p?.x), y = num(Array.isArray(p) ? p[1] : p?.y);
        if (Number.isNaN(x) || Number.isNaN(y)) throw new Error('point ' + (n + 1) + ' of series ' + (i + 1) + ' is not a pair of numbers.');
        return [x, y];
      }) };
    });
    return drawable(spec);
  }
  spec.labels = (Array.isArray(a.labels) ? a.labels : []).map((l) => str(l, 60));
  const n = spec.labels.length;
  if (!n) throw new Error('"labels" is the list of names along the bottom, one for each value.');
  if (spec.labels.some((l) => !l)) throw new Error('one of the labels is empty.');
  if (kind === 'pie') {
    if (raw.length > 1) throw new Error('a pie chart has one series. For several, use "stacked_bar".');
    if (n > MAX_SLICES) throw new Error('a pie chart holds at most ' + MAX_SLICES + ' slices. Add the smallest together as "Other", or use a bar chart.');
  } else if (kind === 'line' || kind === 'area') {
    if (n > MAX_POINTS) throw new Error('a chart holds ' + MAX_POINTS + ' points along the bottom and this has ' + n + '. Send fewer: every second or third one, or weekly figures for daily ones.');
  } else {
    if (n > MAX_BARS) throw new Error('a bar chart holds ' + MAX_BARS + ' labels and this has ' + n + '. Use a line chart, or fewer labels.');
    if (kind === 'bar' && n * raw.length > MAX_BAR_MARKS) throw new Error('that is ' + n * raw.length + ' bars, more than can be read. Use fewer labels or series, or a line chart.');
  }
  spec.series = raw.map((s, i) => {
    const vals = Array.isArray(s.values) ? s.values : [];
    if (vals.length !== n) throw new Error('series ' + (i + 1) + (s.name ? ' ("' + str(s.name, 40) + '")' : '') + ' has ' + vals.length + ' values and there are ' + n + ' labels. They must match, one value for each label; use null where there is no figure.');
    return { name: str(s.name, 40), values: vals.map((v, k) => {
      if (empty(v)) return null;
      const x = num(v);
      if (Number.isNaN(x)) throw new Error('value ' + (k + 1) + ' of series ' + (i + 1) + ' is not a number: ' + str(v, 30) + '.');
      if ((kind === 'pie' || kind === 'stacked_bar') && x < 0) throw new Error('a ' + (kind === 'pie' ? 'pie' : 'stacked bar') + ' chart cannot show a negative number (' + spec.labels[k] + '). Use "bar".');
      return x;
    }) };
  });
  if (!spec.series.some((s) => s.values.some((v) => v != null))) throw new Error('every value is empty. A chart needs numbers.');
  if (kind === 'pie' && !(spec.series[0].values.reduce((t, v) => t + (v || 0), 0) > 0)) throw new Error('the slices of a pie must add up to more than nothing.');
  return drawable(spec);
}

// ---- numbers as words ----
const group = (digits) => digits.replace(/\B(?=(\d{3})+$)/g, ',');
const tail = (spec) => (spec.suffix ? (/^[A-Za-z]{2,}/.test(spec.suffix) ? ' ' : '') + spec.suffix : '');
const written = (v, dec, tag, spec, trim) => {
  let s = Math.abs(v).toFixed(dec); if (trim && dec) s = s.replace(/\.?0+$/, '');
  const [a, b] = s.split('.');
  return (v < 0 && Number(s) !== 0 ? '-' : '') + spec.prefix + group(a) + (b ? '.' + b : '') + tag + tail(spec);
};
// A figure in full, as it is written beside a bar or a slice.
// Money keeps its cents (1,320.40); other figures lose trailing zeros.
export const figure = (v, spec) => { const a = Math.abs(v); return written(v, Number.isInteger(v) ? 0 : a >= 1 ? 2 : a >= 0.01 ? 4 : 6, '', spec, !(a >= 1 && /^[$€£¥]/.test(spec.prefix))); };
// How the marks along an axis are written: short (12k, 1.5M), with as many decimals as the step between them needs.
function marker(ticks, step, spec) {
  const big = Math.max(...ticks.map(Math.abs));
  const [div, tag] = big >= 1e12 ? [1e12, 'T'] : big >= 1e9 ? [1e9, 'B'] : big >= 1e6 ? [1e6, 'M'] : big >= 1e4 ? [1e3, 'k'] : [1, ''];
  const s = step / div; let dec = 0; while (dec < 6 && Math.abs(s * 10 ** dec - Math.round(s * 10 ** dec)) > 1e-7) dec++;
  return (v) => (v === 0 ? written(0, 0, '', spec, false) : written(v / div, dec, tag, spec, false));
}
// Round marks that cover lo..hi: {lo, hi, step, ticks}.
export function axis(lo, hi, zero) {
  if (zero) { lo = Math.min(0, lo); hi = Math.max(0, hi); }
  if (lo === hi) { const pad = Math.abs(lo) / 2 || 1; hi += pad; if (!zero || lo !== 0) lo -= pad; }
  const rough = (hi - lo) / 5, mag = 10 ** Math.floor(Math.log10(rough)), f = rough / mag, step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
  const from = Math.floor(lo / step + 1e-9), to = Math.ceil(hi / step - 1e-9), ticks = [];
  for (let k = from; k <= to; k++) ticks.push(Number((k * step).toPrecision(12)));
  return { lo: ticks[0], hi: ticks[ticks.length - 1], step, ticks };
}

// ---- the drawing ----
const W = 800, H = 500, PAD = 32;
const COLORS = ['#2f6fde', '#f28e2b', '#2ca58d', '#e15759', '#8e6bbf', '#c9a227', '#4fb0c6', '#9c755f', '#d37295', '#59a14f', '#86909c', '#b6992d'];
const INK = '#1f2933', SOFT = '#5b6770', GRID = '#e3e6ea', AXIS = '#9aa3ab';
// Text cut to a width, ending in "…" when it had to be.
export const fit = (text, width, size, bold) => {
  let s = String(text); if (textWidth(s, size, bold) <= width) return s;
  while (s.length > 1 && textWidth(s + '…', size, bold) > width) s = s.slice(0, -1);
  return s.replace(/\s+$/, '') + '…';
};
const dark = (hex) => { const n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) < 150; };
const r1 = (v) => Math.round(v * 10) / 10;

export function chartList(spec) {
  const items = [{ t: 'rect', x: 0, y: 0, w: W, h: H, fill: '#ffffff' }];
  const text = (x, y, s, o = {}) => items.push({ t: 'text', x: r1(x), y: r1(y), text: String(s), size: o.size || 12, anchor: o.anchor || 'start', bold: !!o.bold, fill: o.fill || SOFT, rot: o.rot || 0 });
  const rect = (x, y, w, h, fill) => { if (w > 0 && h > 0) items.push({ t: 'rect', x: r1(x), y: r1(y), w: r1(w), h: r1(h), fill }); };
  const line = (x1, y1, x2, y2, stroke, width = 1) => items.push({ t: 'line', x1: r1(x1), y1: r1(y1), x2: r1(x2), y2: r1(y2), stroke, width });
  text(PAD, 44, fit(spec.title, W - 2 * PAD, 20, true), { size: 20, bold: true, fill: INK });
  let top = 60, bottom = H - 16;
  if (spec.note) { text(PAD, H - 14, fit(spec.note, W - 2 * PAD, 11), { size: 11 }); bottom = H - 36; }

  if (spec.kind === 'pie') {
    const vals = spec.series[0].values.map((v) => v || 0), total = vals.reduce((a, v) => a + v, 0);
    const r = Math.min(160, (bottom - top) / 2 - 8), cx = PAD + 8 + r, cy = top + (bottom - top) / 2;
    let at = -Math.PI / 2;
    vals.forEach((v, i) => {
      const sweep = v / total * Math.PI * 2; if (sweep <= 0) return;
      const steps = Math.max(2, Math.ceil(sweep / (Math.PI / 60))), pts = sweep >= Math.PI * 2 - 1e-9 ? [] : [[r1(cx), r1(cy)]];
      for (let k = 0; k <= steps; k++) { const t = at + sweep * k / steps; pts.push([r1(cx + r * Math.cos(t)), r1(cy + r * Math.sin(t))]); }
      items.push({ t: 'poly', pts, close: true, fill: COLORS[i % COLORS.length], stroke: '#ffffff', width: 1.5 });
      if (v / total >= 0.05) { const mid = at + sweep / 2; text(cx + r * 0.66 * Math.cos(mid), cy + r * 0.66 * Math.sin(mid) + 4.5, (v / total * 100).toFixed(v / total >= 0.1 ? 0 : 1) + '%', { size: 13, bold: true, anchor: 'middle', fill: dark(COLORS[i % COLORS.length]) ? '#ffffff' : INK }); }
      at += sweep;
    });
    const lx = cx + r + 44, row = Math.min(26, (bottom - top) / vals.length); let y = cy - (row * vals.length) / 2 + row / 2;
    vals.forEach((v, i) => {
      const amount = figure(v, spec) + '  (' + (v / total * 100).toFixed(1) + '%)', aw = textWidth(amount, 13, false);
      rect(lx, y - 6, 12, 12, COLORS[i % COLORS.length]);
      text(lx + 20, y + 4.5, fit(spec.labels[i], W - PAD - aw - 14 - (lx + 20), 13), { size: 13, fill: INK });
      text(W - PAD, y + 4.5, amount, { size: 13, anchor: 'end' });
      y += row;
    });
    return { w: W, h: H, items };
  }

  // The key: one swatch and name for each series, when there is more than one or the one has a name.
  if (spec.series.length > 1 || spec.series[0].name) {
    let x = PAD, y = top + 12;
    spec.series.forEach((s, i) => {
      const name = fit(s.name || 'Series ' + (i + 1), 220, 13), w = 18 + textWidth(name, 13, false) + 20;
      if (x + w - 20 > W - PAD && x > PAD) { x = PAD; y += 20; }
      rect(x, y - 10, 12, 12, COLORS[i % COLORS.length]); text(x + 18, y, name, { size: 13, fill: INK });
      x += w;
    });
    top = y + 10;
  }
  if (spec.x_title) { text(W / 2, bottom - 2, fit(spec.x_title, W - 2 * PAD, 12), { anchor: 'middle' }); bottom -= 22; }

  const scatter = spec.kind === 'scatter', stacked = spec.kind === 'stacked_bar', bars = spec.kind === 'bar' || stacked;
  const n = scatter ? 0 : spec.labels.length;
  // What the upright axis has to cover.
  let ys;
  if (scatter) ys = spec.series.flatMap((s) => s.points.map((p) => p[1]));
  else if (stacked) ys = spec.labels.map((_, i) => spec.series.reduce((t, s) => t + (s.values[i] || 0), 0));
  else ys = spec.series.flatMap((s) => s.values.filter((v) => v != null));
  const yLo = Math.min(...ys), yHi = Math.max(...ys);
  const Y = axis(yLo, yHi, bars || spec.kind === 'area' || (spec.kind === 'line' && yLo >= 0 && yLo <= yHi * 0.5)), yMark = marker(Y.ticks, Y.step, spec);
  const yWords = Y.ticks.map(yMark), left = PAD + Math.max(...yWords.map((s) => textWidth(s, 12, false))) + 10 + (spec.y_title ? 22 : 0), right = W - PAD;
  const marks = bars ? n * (stacked ? 1 : spec.series.length) : 0, showFigures = bars && marks <= 14;

  // The marks along the bottom.
  let X = null, band = 0, labels = [], turned = false, labelRoom = 22;
  if (scatter) {
    const xs = spec.series.flatMap((s) => s.points.map((p) => p[0]));
    X = axis(Math.min(...xs), Math.max(...xs), false);
  } else {
    band = (right - left) / n;
    const widest = Math.max(...spec.labels.map((l) => textWidth(fit(l, 190, 12), 12, false)));
    if (widest + 10 <= band) labels = spec.labels.map((l, i) => ({ i, s: fit(l, 190, 12) }));
    else if (bars && n <= 26) {
      turned = true; labels = spec.labels.map((l, i) => ({ i, s: fit(l, 150, 12) }));
      labelRoom = Math.max(...labels.map((l) => textWidth(l.s, 12, false))) * Math.sin(35 * Math.PI / 180) + 22;
    } else {
      const every = Math.ceil((Math.min(widest, 110) + 14) / band);
      labels = spec.labels.map((l, i) => ({ i, s: fit(l, 110, 12) })).filter((l) => l.i % every === 0);
    }
  }
  // Figures written over the bars need room above them, and under them where a bar goes below nothing.
  const pt = top + (showFigures ? 22 : 12), pb = bottom - labelRoom - (showFigures && yLo < 0 ? 16 : 0);
  const y = (v) => pb - (v - Y.lo) / (Y.hi - Y.lo) * (pb - pt);
  const x = scatter ? (v) => left + 10 + (v - X.lo) / (X.hi - X.lo) * (right - left - 20) : (i) => left + band * (i + 0.5);

  Y.ticks.forEach((v, k) => { line(left, y(v), right, y(v), GRID); text(left - 8, y(v) + 4, yWords[k], { anchor: 'end' }); });
  const floor = y(Math.min(Math.max(0, Y.lo), Y.hi));
  if (spec.y_title) text(PAD + 10, (pt + pb) / 2, fit(spec.y_title, pb - pt, 12), { anchor: 'middle', rot: -90 });
  if (scatter) {
    const xMark = marker(X.ticks, X.step, { prefix: '', suffix: '' });
    X.ticks.forEach((v) => { line(x(v), pb, x(v), pb + 5, AXIS); text(x(v), pb + 19, xMark(v), { anchor: 'middle' }); });
  } else for (const l of labels) {
    const cx = x(l.i);
    if (turned) text(cx + 4, pb + 15, l.s, { anchor: 'end', rot: -35 });
    else { const half = textWidth(l.s, 12, false) / 2; if (cx + half > W - 6) text(W - 6, pb + 18, l.s, { anchor: 'end' }); else text(cx, pb + 18, l.s, { anchor: 'middle' }); }
  }

  if (bars) {
    const wide = band * (n > 20 ? 0.8 : 0.7), each = stacked ? wide : wide / spec.series.length, gap = !stacked && spec.series.length > 1 && each > 6 ? 1 : 0;
    for (let i = 0; i < n; i++) {
      const x0 = x(i) - wide / 2; let up = 0;
      spec.series.forEach((s, k) => {
        const v = s.values[i]; if (v == null) return;
        const a = stacked ? up : 0, b = stacked ? up + v : v, bx = stacked ? x0 : x0 + each * k;
        rect(bx, Math.min(y(a), y(b)), each - gap, Math.abs(y(a) - y(b)), COLORS[k % COLORS.length]);
        if (stacked) up = b;
        else if (showFigures) { const s2 = figure(v, spec); if (textWidth(s2, 11, false) <= each + (band - wide) - 2) text(bx + (each - gap) / 2, v < 0 ? y(v) + 14 : y(v) - 5, s2, { size: 11, anchor: 'middle', fill: INK }); }
      });
      if (stacked && showFigures && spec.series.some((s) => s.values[i] != null)) { const s2 = figure(up, spec); if (textWidth(s2, 11, false) <= band - 2) text(x(i), y(up) - 5, s2, { size: 11, anchor: 'middle', fill: INK }); }
    }
  } else if (scatter) {
    spec.series.forEach((s, k) => { for (const p of s.points) items.push({ t: 'circle', cx: r1(x(p[0])), cy: r1(y(p[1])), r: s.points.length > 150 ? 2.5 : 4, fill: COLORS[k % COLORS.length], opacity: 0.8 }); });
  } else {
    const runsOf = (vals) => { const out = []; let cur = []; vals.forEach((v, i) => { if (v == null) { if (cur.length) out.push(cur); cur = []; } else cur.push([r1(x(i)), r1(y(v))]); }); if (cur.length) out.push(cur); return out; };
    const all = spec.series.map((s) => runsOf(s.values));
    if (spec.kind === 'area') all.forEach((rs, k) => { for (const pts of rs) if (pts.length > 1) items.push({ t: 'poly', pts: [[pts[0][0], r1(floor)], ...pts, [pts[pts.length - 1][0], r1(floor)]], close: true, fill: COLORS[k % COLORS.length], opacity: 0.16 }); });
    all.forEach((rs, k) => {
      const c = COLORS[k % COLORS.length];
      for (const pts of rs) {
        if (pts.length > 1) items.push({ t: 'poly', pts, stroke: c, width: 2.5 });
        if (pts.length === 1 || n <= 30) for (const p of pts) items.push({ t: 'circle', cx: p[0], cy: p[1], r: 3.5, fill: c });
      }
    });
  }
  line(left, floor, right, floor, AXIS, 1.2);
  return { w: W, h: H, items };
}

// ---- the drawing as SVG ----
export function svgOf(list) {
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${list.w}" height="${list.h}" viewBox="0 0 ${list.w} ${list.h}" font-family="Liberation Sans, Arial, Helvetica, sans-serif">`];
  for (const it of list.items) {
    const fade = it.opacity != null && it.opacity < 1 ? ` fill-opacity="${it.opacity}"` : '';
    if (it.t === 'rect') out.push(`<rect x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" fill="${it.fill}"/>`);
    else if (it.t === 'line') out.push(`<line x1="${it.x1}" y1="${it.y1}" x2="${it.x2}" y2="${it.y2}" stroke="${it.stroke}" stroke-width="${it.width}"/>`);
    else if (it.t === 'circle') out.push(`<circle cx="${it.cx}" cy="${it.cy}" r="${it.r}" fill="${it.fill}"${fade}/>`);
    else if (it.t === 'poly') out.push(`<${it.close ? 'polygon' : 'polyline'} points="${it.pts.map((p) => p.join(',')).join(' ')}" fill="${it.fill || 'none'}"${fade}${it.stroke ? ` stroke="${it.stroke}" stroke-width="${it.width}" stroke-linejoin="round" stroke-linecap="round"` : ''}/>`);
    else if (it.t === 'text') out.push(`<text x="${it.x}" y="${it.y}" font-size="${it.size}"${it.bold ? ' font-weight="700"' : ''} fill="${it.fill}"${it.anchor !== 'start' ? ` text-anchor="${it.anchor}"` : ''}${it.rot ? ` transform="rotate(${it.rot} ${it.x} ${it.y})"` : ''}>${xml(it.text)}</text>`);
  }
  out.push('</svg>');
  return out.join('');
}

// What the agent is told it drew, so it can describe the chart truthfully.
export function chartSaid(spec) {
  if (spec.kind === 'scatter') return `a scatter chart "${spec.title}" with ${spec.series.reduce((t, s) => t + s.points.length, 0)} points in ${spec.series.length} series`;
  if (spec.kind === 'pie') return `a pie chart "${spec.title}" with ${spec.labels.length} slices`;
  return `a ${spec.kind.replace('_', ' ')} chart "${spec.title}" with ${spec.series.length} series over ${spec.labels.length} labels`;
}

// ---- keeping ----
// The picture goes in the images table, so its address is a picture's address and every page that shows a picture
// shows a chart. What it was drawn from goes in the charts table under the same id.
export async function keepChart(env, runId, agentId, spec, png) {
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join(''), now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO images (id, run_id, agent_id, body, type, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, String(runId || ''), agentId, png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength), 'image/png', now),
    env.DB.prepare('INSERT INTO charts (id, run_id, agent_id, spec, created_at) VALUES (?, ?, ?, ?, ?)').bind(id, String(runId || ''), agentId, JSON.stringify(spec), now),
  ]);
  return 'https://zerolux.fun/api/images/' + id;
}
// The charts a file's text names, ready to be placed in it: { <id>: { list, png, title } }.
export async function chartsIn(env, text) {
  const ids = [...new Set([...String(text || '').matchAll(CHART_URL)].map((m) => m[1]))].slice(0, 12), out = {};
  for (const id of ids) {
    const row = await env.DB.prepare('SELECT c.spec AS spec, i.body AS body FROM charts c JOIN images i ON i.id = c.id WHERE c.id = ?').bind(id).first().catch(() => null);
    if (!row) continue;
    try { const spec = JSON.parse(row.spec); out[id] = { list: chartList(spec), png: new Uint8Array(row.body), title: spec.title }; } catch { /* a chart that cannot be read is left as its address */ }
  }
  return out;
}
