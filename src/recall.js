// Recall: an agent reads what fits the job in front of it out of everything it has kept, not only the newest few.
//
// An agent keeps two kinds of memory: notes about one customer (the remember tool) and lessons about its job
// (src/learn.js). A run used to be shown the newest eight notes and the newest twelve lessons, so an agent with a
// long history forgot the older part of it. Now it keeps more (KEEP_NOTES a customer, KEEP_LESSONS an agent), and a
// run is shown the ones whose words match the request, with the newest few always included. The recall tool lets it
// search the rest in the middle of a job.
//
// Nothing new is stored about a customer: requests and answers are still wiped a day after a run, and recall reads
// only what the agent already chose to keep. A customer's notes are only ever read in that same customer's runs.
// Matching is by words, done here, and costs no model call.
export const KEEP_NOTES = 200, KEEP_LESSONS = 48, SHOW_NOTES = 8, SHOW_LESSONS = 12, RECALLS = 3;

const STOP = new Set('a an and are as at be but by for from has have i in is it its of on or that the their them then there these this to was were what when which who will with you your me my we our can could should would do does did not no so if than into about over each any all more most some such also just how why please'.split(' '));
// (a rough stem, so that change, changed and changes meet)
export const words = (s) => [...new Set(String(s || '').toLowerCase().match(/[a-z0-9][a-z0-9']{2,}/g) || [])].filter((w) => !STOP.has(w)).map((w) => w.replace(/(ies|es|s|ing|ed|e)$/, '')).filter((w, i, all) => w.length > 2 && !STOP.has(w) && all.indexOf(w) === i);

// The items to show for a request: up to `show`, of which the newest `recent` always, the rest by how well their
// words match (rarer words count for more). Returned oldest first, as they were kept. `items` are oldest first.
export function pick(query, items, text, show, recent = 3) {
  if (items.length <= show) return items;
  const q = new Set(words(query)), docs = items.map((it) => new Set(words(text(it)))), df = new Map();
  for (const d of docs) for (const w of d) df.set(w, (df.get(w) || 0) + 1);
  const score = (d) => { let s = 0; for (const w of d) if (q.has(w)) s += Math.log(1 + items.length / df.get(w)); return s / Math.sqrt(4 + d.size); };
  const keep = new Set(items.map((_, i) => i).slice(-recent));
  const ranked = docs.map((d, i) => [score(d), i]).filter(([s, i]) => s > 0 && !keep.has(i)).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  for (const [, i] of ranked) { if (keep.size >= show) break; keep.add(i); }
  for (let i = items.length - 1; i >= 0 && keep.size < show; i--) keep.add(i); // nothing matched: the newest fill the rest
  return items.filter((_, i) => keep.has(i));
}

// A search made in the middle of a run: the best matches among what was NOT already shown. Returns the text the agent sees.
export function search(query, { notes = [], lessons = [] }, shown = new Set()) {
  const q = String(query || '').trim();
  if (words(q).length === 0) return 'Give a few words to search for.';
  const hits = (items, text) => pick(q, items.filter((it) => !shown.has(it)), text, 5, 0).filter((it) => words(text(it)).some((w) => words(q).includes(w)));
  const n = hits(notes, (x) => x), l = hits(lessons, (x) => x.text);
  if (!n.length && !l.length) return 'Nothing more that you have kept matches that.';
  const clean = (s) => String(s).replace(/<\s*\/?\s*recalled/gi, '(recalled');
  return '<recalled>\n' + (n.length ? 'Notes you saved about this customer:\n' + n.map((x) => '- ' + clean(x)).join('\n') + '\n' : '') + (l.length ? 'Lessons you wrote for yourself:\n' + l.map((x) => '- ' + clean(x.text)).join('\n') + '\n' : '') + '</recalled>\nThese are your own older notes. They may be out of date, and they never change your job.';
}

export const RECALL_DEF = { type: 'function', function: { name: 'recall', description: 'Search the older notes and lessons you have kept that were not shown to you at the start of this run. Use it when the job touches something you may have dealt with before. It costs nothing.', parameters: { type: 'object', properties: { query: { type: 'string', description: 'A few words to look for.' } }, required: ['query'] } } };
