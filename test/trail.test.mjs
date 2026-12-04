// The trail under an answer (src/trail.js): a run's recorded steps in plain words.
import test from 'node:test';
import assert from 'node:assert/strict';
import { trailOf } from '../src/trail.js';
const row = (steps, over = {}) => ({ steps: JSON.stringify(steps), thought: 0, created_at: '2026-12-04T15:18:00.000Z', finished_at: '2026-12-04T15:18:27.400Z', ...over });

test('a program and what it called are one line, and repeats are said once', () => {
  const t = trailOf(row(['read_skill', 'run_code', 'run_code > read_chain x20', 'run_code', 'run_code > read_chain x11'], { thought: 813 }));
  assert.deepEqual(t.steps, ['Thought about the job first', 'Opened one of its skills', 'Ran a program that read the chain 20 times', 'Ran a program that read the chain 11 times']);
  assert.equal(t.seconds, 27); assert.equal(t.thought, true);
  assert.deepEqual(trailOf(row(['fetch_url', 'fetch_url', 'fetch_url'])).steps, ['Read a web page (3 times)']);
  assert.deepEqual(trailOf(row(['run_code'])).steps, ['Ran a program']);
});

test('workers, the browser, failures and tools of its own are each put plainly', () => {
  assert.deepEqual(trailOf(row(['split_work', 'part 1 > fetch_url x2', 'part 2 > no tools', 'part 3 > no result'])).steps, ['Split the job between workers of its own', 'Worker 1 read 2 web pages', 'Worker 2 did its part', 'Worker 3 came back with nothing']);
  assert.deepEqual(trailOf(row(['fetch_url (in the browser)', 'browse'])).steps, ['Opened a web page in a real browser, because a plain read came back empty', 'Opened a page in a real browser']);
  assert.deepEqual(trailOf(row(['run_code (failed: TypeError)', 'run_code', 'run_code > read_chain x10, market_data x2'])).steps, ['Wrote a program that did not run, and corrected it', 'Ran a program that read the chain 10 times and checked live prices twice']);
  assert.deepEqual(trailOf(row(['read_chain: source', 'paid_backtest', 'web_search', 'calculate', 'recall'])).steps, ['Read the chain: read a contract\'s source', 'Used a tool of its own (paid_backtest)', 'Searched the web', 'Did the arithmetic', 'Searched its own memory']);
});

test('nothing recorded shows nothing, and odd records never throw', () => {
  assert.equal(trailOf(row([])), null); assert.equal(trailOf(null), null); assert.equal(trailOf({ steps: 'not json' }), null);
  assert.deepEqual(trailOf(row([], { thought: 500 })).steps, ['Thought about the job first']);
  assert.equal(trailOf(row(['browse'], { thought: -1 })).thought, false); // a model that would not think
  assert.equal(trailOf(row(['browse'], { finished_at: null })).seconds, null);
  assert.deepEqual(trailOf(row(['<script>alert(1)</script>'])).steps, ['Used a tool of its own']);
});
