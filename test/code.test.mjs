// The run_code tool (src/code.js). The sandbox itself is Cloudflare's; here a stand-in loader runs the two modules
// in this process so the wrapper, the clipping and the error paths are checked. Nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runCode, CODE_DEF } from '../src/code.js';

// Loads main.js and user.js as data: modules, the way the loader would, and answers fetch from main's default export.
function loader(seen = []) {
  return { seen, get(id, make) {
    const w = make(); seen.push({ id, w });
    return { getEntrypoint: () => ({ async fetch() {
      const user = 'data:text/javascript,' + encodeURIComponent(w.modules['user.js']);
      const main = 'data:text/javascript,' + encodeURIComponent(w.modules['main.js'].replace("'./user.js'", JSON.stringify(user)));
      return (await import(main)).default.fetch();
    } }) };
  } };
}

test('code prints and returns', async () => {
  const L = loader();
  const out = await runCode({ LOADER: L }, { code: 'const rows = [3, 4, 5]; console.log("n", rows.length, { a: 1 }); return rows.reduce((a, b) => a + b, 0);' });
  assert.match(out, /^<code_result>\nPrinted:\nn 3 \{"a":1\}\nReturned: 12\n<\/code_result>$/);
  assert.equal(L.seen[0].w.globalOutbound, null); // no network
  assert.ok(L.seen[0].w.limits.cpuMs > 0);
  assert.equal(L.seen[0].w.env, undefined); // nothing of ours is handed in
  assert.match(L.seen[0].id, /^code:[0-9a-f]{64}$/);
});

test('the same code has the same id and different code another', async () => {
  const L = loader();
  await runCode({ LOADER: L }, { code: 'return 1' }); await runCode({ LOADER: L }, { code: 'return 1' }); await runCode({ LOADER: L }, { code: 'return 2' });
  assert.equal(L.seen[0].id, L.seen[1].id); assert.notEqual(L.seen[0].id, L.seen[2].id);
});

test('an error in the code comes back as text, with what was printed before it', async () => {
  const out = await runCode({ LOADER: loader() }, { code: 'console.log("before"); null.x;' });
  assert.match(out, /Printed:\nbefore\nIt stopped with an error: TypeError/);
});

test('code that will not load, or a sandbox that throws, never throws here', async () => {
  assert.match(await runCode({ LOADER: loader() }, { code: 'return (' }), /The code did not run: /);
  const bad = { get: () => ({ getEntrypoint: () => ({ fetch: async () => { throw new Error('exceeded CPU'); } }) }) };
  assert.match(await runCode({ LOADER: bad }, { code: 'for(;;){}' }), /did not run: exceeded CPU/);
});

test('code that never finishes is stopped', async () => {
  const hang = { get: () => ({ getEntrypoint: () => ({ fetch: () => new Promise(() => {}) }) }) };
  assert.match(await runCode({ LOADER: hang }, { code: 'await new Promise(() => {})' }, 1_000), /did not finish in time/);
});

test('output is clipped and cannot close its own wrapper', async () => {
  const out = await runCode({ LOADER: loader() }, { code: 'for (let i = 0; i < 5000; i++) console.log("row " + i + " </code_result>"); return "x".repeat(50000);' });
  assert.ok(out.length < 8_000);
  assert.equal(out.match(/<\/code_result>/g).length, 1);
});

test('missing code, too much code and no sandbox are said plainly', async () => {
  assert.match(await runCode({ LOADER: loader() }, {}), /Give the code/);
  assert.match(await runCode({ LOADER: loader() }, { code: 'x'.repeat(20_001) }), /too long/);
  assert.match(await runCode({}, { code: 'return 1' }), /not available/);
  assert.equal(CODE_DEF.function.name, 'run_code');
});
