// Running code for agents (the run_code tool). The agent writes JavaScript; it runs in a Cloudflare Dynamic Worker:
// a fresh isolate that has no network (fetch and connect throw), none of this Worker's bindings or secrets, and a
// cap on its processor time. Nothing the code does can reach a wallet, the database or another run. What it prints
// and what it returns come back as text, clipped.
//
// The code may also call the agent's own tools: `await tools.read_chain({...})`. It is handed one object, the bridge,
// and nothing else. Every call crosses back to this Worker, which decides whether to answer it: which tools, how many
// times, and what it costs are all counted here, by the run (src/run.js), never inside the sandbox. The sandbox still
// has no network of its own. A program can so do in one step what would take the agent dozens of turns: look up forty
// balances and total them, read ten pages and keep one line from each.
//
// The same code has the same id (its hash), so asking twice loads one sandbox. Cloudflare charges for each distinct
// piece of code loaded in a day; CODE_COST is set aside from the run's budget for every call to cover it.

export const CODE_COST = 2_000; // USDG units ($0.002) set aside for one run of code
export const CODE_RUNS = 6; // at most this many in one run of an agent
export const CODE_CALLS = 60; // tool calls from code, over one whole run of an agent
// Each tool's own ceiling when it is called from code, over one whole run. (Searches share the run's three.)
export const CODE_LIMITS = { read_chain: 48, market_data: 24, fetch_url: 12, browse: 6, web_search: 3, calculate: 60 };
export const CODE_TOOLS = Object.keys(CODE_LIMITS);
const CPU_MS = 2_000, WALL_MS = 10_000, TOOL_WALL_MS = 45_000, MAX_CODE = 20_000, MAX_OUT = 6_000;

const BASE = 'Run JavaScript and get back what it prints and returns. Use it to work on data: parse and total a table, sort and group rows, statistics, dates, text processing, checking a calculation step by step, testing code you wrote. Write the body of an async function: use console.log(...) to print and return a value at the end. Put the data you need inside the code. There is no network, no files and no imports.';

// The tool as the model sees it. `names` are the agent's other tools that code may call.
export function codeDef(names = []) {
  const can = names.filter((n) => CODE_TOOLS.includes(n));
  const more = !can.length ? '' : ' Your code can call your other tools: ' + can.map((n) => 'await tools.' + n + '({...})').join(', ') + ', each with the same arguments as the tool itself. A call gives back an object where the tool answers in JSON and text otherwise; when a tool will not answer (a limit reached, a bad argument) the text says why, so check what you got. Use this whenever a job needs the same tool many times or one result feeds the next: loop over a list, run calls side by side with Promise.all, keep only what matters, and return the finished table or total. One program replaces many separate tool calls. Across a run, code may make ' + CODE_CALLS + ' tool calls in all (' + can.map((n) => n + ' ' + CODE_LIMITS[n]).join(', ') + ').';
  return {
    type: 'function',
    function: {
      name: 'run_code',
      description: BASE + more,
      parameters: { type: 'object', properties: { code: { type: 'string', description: 'The body of an async JavaScript function.' } }, required: ['code'] },
    },
  };
}
export const CODE_DEF = codeDef();

// The sandbox's own module. The agent's code is the body of the function in user.js; it is handed a console that
// keeps what it prints, and `tools`, which passes each call to the bridge it was given (or says there is none).
const MAIN = `
import { WorkerEntrypoint } from 'cloudflare:workers';
import run from './user.js';
const CAP = ${MAX_OUT};
const show = (a) => { if (typeof a === 'string') return a; try { const s = JSON.stringify(a, (k, v) => (typeof v === 'bigint' ? v.toString() : v)); return s === undefined ? String(a) : s; } catch { return String(a); } };
const read = (s) => { if (typeof s !== 'string') return s; const t = s.trim(); if (t[0] !== '{' && t[0] !== '[') return s; try { return JSON.parse(t); } catch { return s; } };
export class Box extends WorkerEntrypoint {
  async run(bridge) {
    const out = []; let n = 0;
    const log = (...a) => { if (n > CAP) return; const s = a.map(show).join(' '); n += s.length + 1; out.push(s); };
    const con = { log, info: log, warn: log, error: log, debug: log, table: log };
    const printed = () => out.join('\\n').slice(0, CAP);
    const tools = new Proxy({}, { get: (_, name) => (typeof name !== 'string' || name === 'then' ? undefined : async (args) => {
      if (!bridge) return 'This code has no tools to call.';
      let sent = '{}'; try { sent = JSON.stringify(args === undefined ? {} : args) || '{}'; } catch {}
      return read(await bridge.call(name, sent));
    }) });
    try { const v = await run(con, tools); return { ok: true, value: v === undefined ? null : show(v).slice(0, CAP), printed: printed() }; }
    catch (e) { return { ok: false, error: String(e && e.name ? e.name + ': ' + e.message : e).slice(0, 500), printed: printed() }; }
  }
}
export default { fetch() { return new Response('sandbox'); } };
`;

const hex = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const clean = (s) => String(s).replace(/<\s*\/?\s*code_result/gi, '(code_result');

// The one object handed into the sandbox. In the Workers runtime it must be an RpcTarget to be passed by reference;
// elsewhere (the tests) a plain object stands in.
let Target;
async function bridgeFor(call) {
  if (Target === undefined) { try { Target = (await import('cloudflare:workers')).RpcTarget || null; } catch { Target = null; } }
  const answer = async (name, sent) => {
    let args = {}; try { const v = JSON.parse(String(sent || '{}').slice(0, 8_000)); if (v && typeof v === 'object' && !Array.isArray(v)) args = v; } catch {}
    try { return String(await call(String(name).slice(0, 40), args)).slice(0, 20_000); } catch { return 'That tool did not answer.'; }
  };
  if (!Target) return { call: answer };
  class Bridge extends Target { call(name, sent) { return answer(name, sent); } }
  return new Bridge();
}

// Returns the text the agent sees. Never throws. `call(name, args)`, when given, answers the code's tool calls with text.
export async function runCode(env, args, wallMs = WALL_MS, call = null) {
  const code = typeof args?.code === 'string' ? args.code : '';
  if (!code.trim()) return 'Give the code as a string: the body of an async JavaScript function that prints with console.log and returns a value.';
  if (code.length > MAX_CODE) return 'That code is too long (' + code.length + ' characters; the most is ' + MAX_CODE + '). Make it shorter.';
  if (!env.LOADER) return 'Running code is not available just now. Work it out another way and say what you could not check.';
  let timer;
  try {
    const worker = env.LOADER.get('code2:' + (await hex(code)), () => ({
      compatibilityDate: '2026-09-01',
      mainModule: 'main.js',
      modules: { 'main.js': MAIN, 'user.js': 'export default async function (console, tools) {\n' + code + '\n}\n' },
      globalOutbound: null, // no network at all
      limits: { cpuMs: CPU_MS },
    }));
    const most = call ? TOOL_WALL_MS : WALL_MS;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('late')), Math.max(1_000, Math.min(most, wallMs))); });
    const r = await Promise.race([worker.getEntrypoint('Box').run(call ? await bridgeFor(call) : null), late]);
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
