// Running code for agents (the run_code tool). The agent writes JavaScript; it runs in a Cloudflare Dynamic Worker:
// a fresh isolate that has no network (fetch and connect throw), none of this Worker's bindings or secrets, and a
// cap on its processor time. Nothing the code does can reach a wallet, the database or another run. What it prints
// and what it returns come back as text, clipped.
//
// The same code has the same id (its hash), so asking twice loads one sandbox. Cloudflare charges for each distinct
// piece of code loaded in a day; CODE_COST is set aside from the run's budget for every call to cover it.

export const CODE_COST = 2_000; // USDG units ($0.002) set aside for one run of code
export const CODE_RUNS = 6; // at most this many in one run of an agent
const CPU_MS = 2_000, WALL_MS = 10_000, MAX_CODE = 20_000, MAX_OUT = 6_000;

export const CODE_DEF = {
  type: 'function',
  function: {
    name: 'run_code',
    description: 'Run JavaScript and get back what it prints and returns. Use it to work on data: parse and total a table, sort and group rows, statistics, dates, text processing, checking a calculation step by step, testing code you wrote. Write the body of an async function: use console.log(...) to print and return a value at the end. Put the data you need inside the code. There is no network, no files and no imports; it has about two seconds of processor time. Up to ' + CODE_RUNS + ' a run.',
    parameters: { type: 'object', properties: { code: { type: 'string', description: 'The body of an async JavaScript function.' } }, required: ['code'] },
  },
};

// The sandbox's own module. The agent's code is the body of the function in user.js and is handed a console that keeps what it prints.
const MAIN = `
import run from './user.js';
const CAP = ${MAX_OUT};
const show = (a) => { if (typeof a === 'string') return a; try { const s = JSON.stringify(a, (k, v) => (typeof v === 'bigint' ? v.toString() : v)); return s === undefined ? String(a) : s; } catch { return String(a); } };
export default {
  async fetch() {
    const out = []; let n = 0;
    const log = (...a) => { if (n > CAP) return; const s = a.map(show).join(' '); n += s.length + 1; out.push(s); };
    const con = { log, info: log, warn: log, error: log, debug: log, table: log };
    const printed = () => out.join('\\n').slice(0, CAP);
    try { const v = await run(con); return Response.json({ ok: true, value: v === undefined ? null : show(v).slice(0, CAP), printed: printed() }); }
    catch (e) { return Response.json({ ok: false, error: String(e && e.name ? e.name + ': ' + e.message : e).slice(0, 500), printed: printed() }); }
  },
};
`;

const hex = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const clean = (s) => String(s).replace(/<\s*\/?\s*code_result/gi, '(code_result');

// Returns the text the agent sees. Never throws.
export async function runCode(env, args, wallMs = WALL_MS) {
  const code = typeof args?.code === 'string' ? args.code : '';
  if (!code.trim()) return 'Give the code as a string: the body of an async JavaScript function that prints with console.log and returns a value.';
  if (code.length > MAX_CODE) return 'That code is too long (' + code.length + ' characters; the most is ' + MAX_CODE + '). Make it shorter.';
  if (!env.LOADER) return 'Running code is not available just now. Work it out another way and say what you could not check.';
  let timer;
  try {
    const worker = env.LOADER.get('code:' + (await hex(code)), () => ({
      compatibilityDate: '2026-09-01',
      mainModule: 'main.js',
      modules: { 'main.js': MAIN, 'user.js': 'export default async function (console) {\n' + code + '\n}\n' },
      globalOutbound: null, // no network at all
      limits: { cpuMs: CPU_MS },
    }));
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('late')), Math.max(1_000, Math.min(WALL_MS, wallMs))); });
    const res = await Promise.race([worker.getEntrypoint().fetch('https://sandbox.invalid/'), late]);
    const r = await res.json();
    const parts = [];
    if (r.printed) parts.push('Printed:\n' + r.printed);
    parts.push(r.ok ? 'Returned: ' + (r.value === null ? '(nothing)' : r.value) : 'It stopped with an error: ' + r.error);
    return '<code_result>\n' + clean(parts.join('\n')).slice(0, MAX_OUT + 700) + '\n</code_result>';
  } catch (e) {
    const m = String(e?.message || e);
    if (m === 'late') return 'The code did not finish in time and was stopped. Make it do less.';
    // A mistake in the code itself (it would not load), or it used up its processor time or memory.
    return '<code_result>\nThe code did not run: ' + clean(m).slice(0, 500) + '\n</code_result>\nFix it and run it again, or work it out another way.';
  } finally { clearTimeout(timer); }
}
