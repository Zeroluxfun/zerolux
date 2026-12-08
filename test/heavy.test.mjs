// A price above $2: who may charge it, and what a heavy run gets for it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({ resolve(spec, ctx, next) { return spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true } : next(spec, ctx); } });
const { cleanSpec, maxPrice } = await import('../src/line.js');
const { heavy, heavyOpts, HEAVY_FROM, HEAVY_FULL, HEAVY_MOST, LONG_RUN_MS } = await import('../src/run.js');

const raw = (price_usd) => ({ name: 'Deep Research', tagline: 'A long report.', instructions: 'Research the question in depth and write a full report with sources.', model: 'smart', tools: [], price_usd });

test('the price ceiling is $10 on wallet versions 3 and 4, and stays $2 on older ones', () => {
  assert.equal(maxPrice(4), 10_000_000); assert.equal(maxPrice(3), 10_000_000);
  assert.equal(maxPrice(2), 2_000_000); assert.equal(maxPrice(1), 2_000_000);
  assert.equal(cleanSpec(raw(7.5), 'job', 4).price, 7_500_000);
  assert.equal(cleanSpec(raw(25), 'job', 4).price, 10_000_000);
  assert.equal(cleanSpec(raw(7.5), 'job', 2).price, 2_000_000);
  assert.equal(cleanSpec(raw(7.5), 'job').price, 2_000_000); // no version given: the old wallet's rule
});

test('a run is heavier in step with its budget, and only above $2', () => {
  assert.equal(heavy(100_000), 1); assert.equal(heavy(HEAVY_FROM), 1);
  assert.equal(heavy(HEAVY_FULL), HEAVY_MOST); assert.equal(heavy(50_000_000), HEAVY_MOST);
  const mid = heavy((HEAVY_FROM + HEAVY_FULL) / 2);
  assert.ok(mid > 1 && mid < HEAVY_MOST);
});

test('only a try made by the run worker is stretched, and never past the worker\'s fifteen minutes', () => {
  assert.deepEqual(heavyOpts(9_000_000, undefined), { deadlineMs: undefined }); // inside a request
  assert.deepEqual(heavyOpts(9_000_000, 100_000), { deadlineMs: 100_000 });
  assert.deepEqual(heavyOpts(1_000_000, LONG_RUN_MS), { deadlineMs: LONG_RUN_MS, heavy: 1 });
  const top = heavyOpts(9_000_000, LONG_RUN_MS);
  assert.equal(top.deadlineMs, 720_000); assert.equal(Math.round(24 * top.heavy), 58);
  assert.ok(top.deadlineMs + 75_000 < 15 * 60_000); // the answer, then the billing wait, inside one alarm
});
