// Follow-ups. Whoever paid for a run and got its answer may reply to it: a new paid run of the same agent that is
// shown the earlier exchange, so "make it shorter" or "now do the second one" means something.
//
// There are no sign-ins, so the right to follow a run up is handed over with its answer: the reply to a delivered run
// carries `follow: { token, until }` (an HMAC of the run's id under a key only this Worker has). A follow-up is the
// ordinary request with two more fields:
//
//   POST /a/:id/run  {"input": "...", "after": "<the earlier run's id>", "follow": "<its follow token>"}
//
// It costs the agent's price, like any run, and is admitted, billed and refunded like any run. What changes is what
// the agent reads: the last two exchanges of the conversation come before the new request. A run's request and its
// answer are kept for a day and then cleared together, so a run can be followed up for a day. What the agent is shown
// is fixed when the follow-up is admitted and kept on its row (`thread`), so sending the request again for the same
// payment always gets the same conversation, whatever has been cleared since.
//
// The public receipt of a run still fingerprints only its own request (`input_hash`), and names the run it followed.

const enc = new TextEncoder();
const hexOf = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const DELIVERED = new Set(['ran', 'billed', 'unpaid']);
export const FOLLOW_MS = 24 * 3600_000;
const TURNS = 2, ASKED_CHARS = 1_500, ANSWER_CHARS = 5_000;

export async function followToken(env, run) {
  const root = env.SECRETS_KEY || env.OPERATOR_KEY; if (!root) throw new Error('no key');
  const raw = await crypto.subtle.digest('SHA-256', enc.encode('zerolux follow-ups v1|' + root));
  const k = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hexOf(await crypto.subtle.sign('HMAC', k, enc.encode(String(run).toLowerCase()))).slice(0, 40);
}
const timingSafe = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
// A file named in an earlier request is not attached again: only the new request's own files are read (src/files.js).
const MARK = /\n?\[attached file zl:[0-9a-f]{32}\]/g;
const clip = (s, n) => { const t = String(s).replace(MARK, ''); return t.length > n ? t.slice(0, n) + ' [the rest is cut]' : t; };
const ROW = 'SELECT id, agent_id, status, parent, asked, output, follows, finished_at FROM runs WHERE id = ?';

// What the agent reads before the new request: the earlier exchanges, oldest first.
export function compose(turns) {
  return 'Earlier in this conversation with the same customer. It is background for the new request, which comes after it.\n\n'
    + turns.map((t) => `The customer asked:\n${clip(t.asked, ASKED_CHARS)}\n\nYou answered:\n${clip(t.output, ANSWER_CHARS)}`).join('\n\n')
    + '\n\nThe customer\'s new request:\n';
}

// The conversation a follow-up belongs to. Returns { follows, before } or { error }.
export async function threadFor(env, agent, after, token) {
  const id = String(after ?? '').toLowerCase(), code = String(token ?? '');
  if (!/^0x[0-9a-f]{64}$/.test(id) || !/^[0-9a-f]{40}$/.test(code)) return { error: 'A follow-up needs "after" (the earlier run\'s id) and "follow" (the code that came with its answer).' };
  if (!timingSafe(code, await followToken(env, id))) return { error: 'Only whoever received an answer can follow it up. The follow-up code comes with the answer.' };
  const r = await env.DB.prepare(ROW).bind(id).first();
  if (!r || r.parent) return { error: 'There is no run with that id to follow up.' };
  if (r.agent_id !== agent.id) return { error: 'That run was another agent\'s. A follow-up goes to the agent that gave the answer.' };
  if (!DELIVERED.has(r.status) || r.output == null || r.asked == null || !(Date.parse(r.finished_at) + FOLLOW_MS > Date.now())) return { error: 'That answer is no longer kept, so it cannot be followed up. An answer can be followed up for a day. Send the request on its own.' };
  const turns = [r];
  for (let prev = r.follows; prev && turns.length < TURNS;) {
    const p = await env.DB.prepare(ROW).bind(prev).first();
    if (!p || p.agent_id !== agent.id || p.output == null || p.asked == null) break;
    turns.unshift(p); prev = p.follows;
  }
  return { follows: r.id, before: compose(turns) };
}

// What the reply to a delivered run says about following it up, or null when it cannot be.
export async function followOf(env, r) {
  if (!r || r.parent || !DELIVERED.has(r.status) || r.asked == null || !r.finished_at) return null;
  const until = Date.parse(r.finished_at) + FOLLOW_MS;
  return until > Date.now() ? { token: await followToken(env, r.id), until: new Date(until).toISOString() } : null;
}
