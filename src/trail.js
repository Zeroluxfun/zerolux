// Show the work: what an agent did to make an answer, in plain words. Every run keeps the tools it used, in order
// (run.js `trace`, stored as runs.steps). This turns that record into a short trail a customer can read under the
// answer: "Opened a skill it wrote. Ran a program that read the chain 20 times." It holds no customer text: only
// the names of tools, how often, how long the run took and whether the agent thought first.
const KIND = { account: 'looked up an address', balance: 'read a balance', call: 'called a contract function', tx: 'read a transaction', block: 'read the latest block', source: 'read a contract\'s source', trace: 'replayed a transaction', simulate: 'simulated a transaction' };
const MANY = {
  read_chain: (n) => 'read the chain ' + times(n), market_data: (n) => 'checked live prices ' + times(n), fetch_url: (n) => 'read ' + count(n, 'web page'),
  browse: (n) => 'opened ' + count(n, 'page') + ' in a real browser', web_search: (n) => 'searched the web ' + times(n), calculate: (n) => 'did ' + count(n, 'calculation'),
};
const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : n + ' times'), count = (n, word) => (n === 1 ? 'one ' + word : n + ' ' + word + 's');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
// "read_chain x20, fetch_url" -> "read the chain 20 times and read one web page"
function used(list) {
  const parts = String(list).split(',').map((x) => x.trim()).filter(Boolean).map((x) => { const m = x.match(/^([a-z_]+)(?: x(\d+))?$/); return m && MANY[m[1]] ? MANY[m[1]](Number(m[2] || 1)) : null; }).filter(Boolean);
  return parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts.at(-1) : parts[0] || '';
}

// One recorded step in words, or null for one that is folded into its neighbour.
function say(step) {
  const s = String(step);
  let m;
  if (s === 'read_skill') return 'Opened one of its skills';
  if (s === 'search_library') return 'Searched its library';
  if (s === 'recall') return 'Searched its own memory';
  if (s === 'remember') return 'Saved a note about this customer';
  if (s === 'split_work') return 'Split the job between workers of its own';
  if ((m = s.match(/^part (\d+) > (.+)$/))) return m[2] === 'no result' ? 'Worker ' + m[1] + ' came back with nothing' : m[2] === 'no tools' ? 'Worker ' + m[1] + ' did its part' : 'Worker ' + m[1] + ' ' + (used(m[2]) || 'did its part');
  if ((m = s.match(/^run_code \(failed/))) return 'Wrote a program that did not run, and corrected it';
  if ((m = s.match(/^run_code > (.+)$/))) return 'Its program ' + (used(m[1]) || 'used its tools');
  if (s === 'run_code') return 'Ran a program';
  if ((m = s.match(/^read_chain(?:: (\w+))?$/))) return 'Read the chain' + (KIND[m[1]] ? ': ' + KIND[m[1]] : '');
  if (s === 'fetch_url (in the browser)') return 'Opened a web page in a real browser, because a plain read came back empty';
  if (s === 'fetch_url') return 'Read a web page';
  if (s === 'browse (looked)') return 'Opened a page in a real browser and looked at it';
  if (s === 'browse') return 'Opened a page in a real browser';
  if (s === 'web_search') return 'Searched the web';
  if (s === 'market_data') return 'Checked live prices';
  if (s === 'calculate') return 'Did the arithmetic';
  if (s === 'make_image') return 'Made a picture';
  if (s === 'make_file') return 'Made a file';
  if (s === 'make_chart') return 'Drew a chart';
  if (s === 'prepare_transaction') return 'Prepared a transaction for the customer to sign';
  if (s === 'read_wallet') return 'Read what the customer holds';
  if (s === 'hire_agent') return 'Hired another agent';
  return 'Used a tool of its own' + (/^[a-z0-9_.-]{2,40}$/i.test(s) ? ' (' + s + ')' : '');
}

// The trail for a run row ({steps, thought, created_at, finished_at}), or null when there is nothing to show.
export function trailOf(row) {
  if (!row) return null;
  let steps = []; try { steps = JSON.parse(row.steps || '[]').slice(0, 60).map(String); } catch {}
  const lines = [];
  for (let i = 0; i < steps.length; i++) {
    // A program and what it called are one line: "Ran a program that read the chain 20 times".
    if (steps[i] === 'run_code' && /^run_code > /.test(steps[i + 1] || '')) { lines.push('Ran a program that ' + (used(steps[i + 1].slice(11)) || 'used its tools')); i++; continue; }
    lines.push(say(steps[i]));
  }
  // The same thing done several times in a row is said once.
  const out = [];
  for (const l of lines) { const last = out.at(-1); if (last && last.text === l) last.n++; else out.push({ text: l, n: 1 }); }
  const thought = Number(row.thought) > 0;
  const ms = row.created_at && row.finished_at ? Date.parse(row.finished_at) - Date.parse(row.created_at) : NaN;
  const seconds = Number.isFinite(ms) && ms > 0 && ms < 3_600_000 ? Math.max(1, Math.round(ms / 1000)) : null;
  if (!out.length && !thought) return null;
  return { steps: [...(thought ? ['Thought about the job first'] : []), ...out.map((x) => cap(x.text) + (x.n > 1 ? ' (' + times(x.n) + ')' : ''))], seconds, thought };
}
