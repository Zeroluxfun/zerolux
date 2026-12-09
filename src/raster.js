// A chart's SVG (src/chart.js) as a PNG picture. This runs inside the Worker: resvg compiled to WebAssembly, with the
// two Liberation Sans fonts bundled beside it (src/fonts, under the SIL Open Font License), which are as wide letter
// for letter as the Helvetica a chart is laid out in. No outside service is called.
//
// It is loaded only when a chart is drawn (run.js imports it at that moment), so nothing else pays for it.

import { initWasm, Resvg } from '@resvg/resvg-wasm';
import wasm from '@resvg/resvg-wasm/index_bg.wasm';
import regular from './fonts/LiberationSans-Regular.ttf';
import bold from './fonts/LiberationSans-Bold.ttf';

let ready = null;
export async function pngOf(svg, width = 1600) {
  ready ||= initWasm(wasm);
  await ready;
  const draw = new Resvg(svg, { fitTo: { mode: 'width', value: width }, background: '#ffffff', font: { fontBuffers: [new Uint8Array(regular), new Uint8Array(bold)], loadSystemFonts: false, defaultFontFamily: 'Liberation Sans', sansSerifFamily: 'Liberation Sans' } });
  try { const pic = draw.render(); try { return pic.asPng(); } finally { pic.free(); } } finally { draw.free(); }
}
