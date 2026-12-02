// Proof pages. Whoever paid for a run and got its answer may publish that answer as a public page, and anyone can
// then check that a report they were handed is exactly what the agent delivered.
//
// Nothing is published unless the holder of the answer asks: the request needs the follow-up code that came with the
// answer (src/follow.js), which only they have. Publishing copies the answer out of the run (where it is kept for a day)
// into its own table, where it stays until they take it down. The request itself is never published.
//
// What a proof page proves: the text on it has the fingerprint (SHA-256) the run's public receipt has carried since the
// run finished, so it is the answer that agent gave in that paid run, unaltered. For an agent on wallet version 3 or 4
// the receipt's own fingerprint was also written to the chain by the agent's wallet contract when the run was billed,
// and the page says whether that was found there. What it does not prove: that the answer is right.
//
// A report rarely travels as the exact text. It is copied out of a rendered page or pasted into a document, and loses
// its markup on the way. So each published answer also has a second fingerprint, of its letters and numbers only
// (canon(), the same function the Verify page runs in the browser): case, spacing, punctuation and markup do not
// count, every letter and every digit does.
//
//   POST   /api/runs/:id/publish  {"token": "<the run's follow-up code>"}   -> {url: "/p/<run id>"}
//   DELETE /api/runs/:id/publish  {"token"} or x-build-key                  -> taken down (ours hides it for good)
//   GET    /api/proofs/:id                                                   -> the published answer and its proof
//   GET    /api/proofs?agent=41                                              -> an agent's published answers, newest first
//   GET    /api/verify?canon=<64 hex>                                        -> the published answer with that fingerprint, if any
import { json, readJson } from './line.js';
import { followToken } from './follow.js';
import { getRun } from './api.js';
import { reader } from './chain.js';

const enc = new TextEncoder();
const sha = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const timingSafe = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const RUN_ID = /^0x[0-9a-f]{64}$/, DELIVERED = new Set(['ran', 'billed', 'unpaid']);

// The letters and numbers of a text, in order: lower case, links reduced to their words, a point kept only between
// two digits. public/proof.js has the same function; test/proofs.test.mjs holds the two to the same answers.
export function canon(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase()
    .replace(/!?\[([^\]\n]*)\]\((?:[^()\s]|\([^()\s]*\))*\)/g, '$1')
    .replace(/(\d)[.,](?=\d)/g, '$1\u0001')
    .replace(/[^\p{L}\p{N}\u0001]+/gu, '')
    .replace(/\u0001/g, '.');
}
export const canonHash = (text) => sha(canon(text));

const holds = async (env, id, token) => typeof token === 'string' && /^[0-9a-f]{40}$/.test(token) && timingSafe(token, await followToken(env, id));

export async function publish(request, env, runId) {
  const id = String(runId).toLowerCase(), body = (await readJson(request)) || {};
  if (!RUN_ID.test(id) || !(await holds(env, id, body.token))) return json({ error: 'Only whoever received an answer can publish it. Send the follow-up code that came with the answer as "token".' }, 403);
  const old = await env.DB.prepare('SELECT hidden FROM proofs WHERE run_id = ?').bind(id).first();
  if (old) return old.hidden ? json({ error: 'This answer was taken down by Zero Lux and cannot be published again.' }, 403) : json({ ok: true, url: '/p/' + id, already: true });
  const r = await env.DB.prepare('SELECT id, agent_id, status, parent, output, output_hash, steps FROM runs WHERE id = ?').bind(id).first();
  if (!r || r.parent || !DELIVERED.has(r.status)) return json({ error: 'There is no delivered run with that id to publish.' }, 404);
  if (r.output == null) return json({ error: 'That answer is no longer kept, so it cannot be published now. An answer can be published for a day after it is given.' }, 410);
  // The text that is published is checked against the receipt's fingerprint first, so a page can never carry anything else.
  if (!r.output_hash || r.output_hash !== 'sha256:' + (await sha(r.output))) return json({ error: 'This answer does not match its receipt, so it was not published.' }, 409);
  if (canon(r.output).length < 40) return json({ error: 'This answer is too short to publish as a report.' }, 400);
  await env.DB.prepare('INSERT OR IGNORE INTO proofs (run_id, agent_id, output, output_hash, canon_hash, steps, published_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, r.agent_id, r.output, r.output_hash, await canonHash(r.output), r.steps || null, new Date().toISOString()).run();
  return json({ ok: true, url: '/p/' + id });
}

export async function unpublish(request, env, runId) {
  const id = String(runId).toLowerCase(), body = (await readJson(request)) || {};
  if (!RUN_ID.test(id)) return json({ error: 'not found' }, 404);
  // Zero Lux can hide one (abuse, private details): it stays hidden, and cannot be published again.
  if (env.BUILD_KEY && request.headers.get('x-build-key') === env.BUILD_KEY) { await env.DB.prepare('UPDATE proofs SET hidden = 1, output = \'\' WHERE run_id = ?').bind(id).run(); return json({ ok: true, hidden: id }); }
  if (!(await holds(env, id, body.token))) return json({ error: 'Only whoever published an answer can take it down.' }, 403);
  await env.DB.prepare('DELETE FROM proofs WHERE run_id = ? AND hidden = 0').bind(id).run();
  return json({ ok: true, removed: id });
}

// Whether the receipt's fingerprint is in the transaction that billed the run. Looked up once, then remembered.
async function onChain(env, row, receipt) {
  if (!receipt.receipt_hash || !receipt.charge_tx) return { anchored: false };
  if (!row.chain_ok) {
    try {
      const rc = await reader(env).getTransactionReceipt({ hash: receipt.charge_tx }), want = receipt.receipt_hash.slice(2).toLowerCase();
      if (rc.logs.some((l) => String(l.data).toLowerCase().includes(want) || l.topics.some((t) => String(t).toLowerCase().includes(want)))) { row.chain_ok = 1; await env.DB.prepare('UPDATE proofs SET chain_ok = 1 WHERE run_id = ?').bind(row.run_id).run(); }
    } catch { /* the chain did not answer: say "not checked yet", never "found" */ }
  }
  return { anchored: true, found: !!row.chain_ok, tx: receipt.charge_tx, receipt_hash: receipt.receipt_hash };
}

export async function proofOf(env, runId) {
  const id = String(runId).toLowerCase(); if (!RUN_ID.test(id)) return null;
  const row = await env.DB.prepare('SELECT * FROM proofs WHERE run_id = ? AND hidden = 0').bind(id).first().catch(() => null); if (!row) return null;
  const receipt = await getRun(env, id); if (!receipt) return null;
  let steps = []; try { steps = JSON.parse(row.steps || '[]').slice(0, 60).map(String); } catch {}
  return { run: id, url: '/p/' + id, published_at: row.published_at, agent: { id: receipt.agent.id, name: receipt.agent.name, revision: receipt.agent.revision ?? null },
    output: row.output, output_hash: row.output_hash, canon_hash: row.canon_hash, steps,
    receipt: { paid: receipt.paid, payer: receipt.payer, payment_tx: receipt.payment_tx, charge_tx: receipt.charge_tx || null, model: receipt.model || null, created_at: receipt.created_at, finished_at: receipt.finished_at, status: receipt.status, follows: receipt.follows || null },
    chain: await onChain(env, row, receipt),
    note: 'This page shows that the text is the answer this agent gave in this paid run, unaltered. It does not show that the answer is right.' };
}

export async function proofsOfAgent(env, agentId) {
  const n = Number(agentId); if (!Number.isInteger(n) || n < 0) return [];
  try { return (await env.DB.prepare('SELECT run_id, published_at, substr(output, 1, 160) AS head FROM proofs WHERE agent_id = ? AND hidden = 0 ORDER BY published_at DESC LIMIT 10').bind(n).all()).results.map((r) => ({ run: r.run_id, url: '/p/' + r.run_id, published_at: r.published_at, head: String(r.head).replace(/[#*_`>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) })); }
  catch { return []; }
}

export async function verifyCanon(env, hex) {
  const h = String(hex || '').toLowerCase(); if (!/^[0-9a-f]{64}$/.test(h)) return json({ error: 'Send "canon": the 64-character fingerprint the Verify page computes.' }, 400);
  const row = await env.DB.prepare('SELECT run_id, agent_id, published_at FROM proofs WHERE canon_hash = ? AND hidden = 0 ORDER BY published_at LIMIT 1').bind(h).first().catch(() => null);
  if (!row) return json({ match: null });
  const a = await env.DB.prepare('SELECT name FROM agents WHERE id = ?').bind(row.agent_id).first();
  return json({ match: { run: row.run_id, url: '/p/' + row.run_id, published_at: row.published_at, agent: { id: row.agent_id, name: a?.name || null } } });
}
