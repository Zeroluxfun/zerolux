// Hearing: a recording a customer hands an agent is written out as text, and the agent reads that text.
//
// A speech model does the writing (OpenRouter's speech-to-text, the same account every agent's model runs on). What it
// hears is kept as an ordinary text file (src/files.js), each line starting with the time it was said, so everything
// that carries a file carries a recording: a run, a follow-up, a standing order, a long job, a Telegram chat.
//
// A long recording arrives in parts of at most AUDIO_BYTES. The first part makes the file and answers with its id and
// a key; each later part names both and is added to the end. Nobody signs in, so the key (an HMAC of the id under a
// key only this Worker has) is what says a part comes from whoever sent the first one.
//
// Writing a recording out costs money before anyone has paid for a run, so two things bound it. The cost is kept on
// the file, and the first run that reads the file pays it out of its own payment (src/run.js). And a visitor, and all
// visitors together, can have only so many hours written out in a day.
import { TEXT_CHARS, FILE_KEEP_DAYS, base64 } from './filetext.js';
import { AUDIO_BYTES, AUDIO_SECONDS, AUDIO_FORMATS, SPOKEN_CHARS, written, secondsOf, costOf, noteOf } from './heartext.js';
export { AUDIO_BYTES, AUDIO_SECONDS, AUDIO_FORMATS, formatOf } from './heartext.js';

const MODEL = 'openai/whisper-large-v3-turbo', SPARE = 'openai/whisper-large-v3'; // the second is asked when the first does not answer
const DAY_ONE = 4 * 3600, DAY_ALL = 100 * 3600; // seconds written out in a day: for one visitor, and for everybody
const ALL = 'hear:all';
const now = () => new Date().toISOString();
const today = () => now().slice(0, 10); // the day the limits table counts by (src/line.js)
const later = (days) => new Date(Date.now() + days * 86_400_000).toISOString();
const enc = new TextEncoder();
const hexOf = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };

// The key that lets a later part be added to a recording.
export async function partKey(env, id) {
  const root = env.SECRETS_KEY || env.OPERATOR_KEY; if (!root) throw new Error('no key');
  const raw = await crypto.subtle.digest('SHA-256', enc.encode('zerolux recording parts v1|' + root));
  const k = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hexOf(await crypto.subtle.sign('HMAC', k, enc.encode(String(id)))).slice(0, 40);
}
export const partKeyOk = async (env, id, key) => /^[0-9a-f]{32}$/.test(String(id)) && /^[0-9a-f]{40}$/.test(String(key)) && same(String(key), await partKey(env, id));

const heardToday = async (env, k) => Number((await env.DB.prepare('SELECT n FROM limits WHERE k = ? AND day = ?').bind(k, today()).first())?.n || 0);
const count = (env, k, n) => env.DB.prepare('INSERT INTO limits (k, day, n) VALUES (?, ?, ?) ON CONFLICT (k, day) DO UPDATE SET n = n + ?').bind(k, today(), n, n).run();

const ask = (env, model, data, format) => fetch('https://openrouter.ai/api/v1/audio/transcriptions', {
  method: 'POST',
  headers: { authorization: 'Bearer ' + env.OPENROUTER_KEY, 'content-type': 'application/json', 'x-title': 'Zero Lux' },
  body: JSON.stringify({ model, input_audio: { data, format }, response_format: 'verbose_json', timestamp_granularities: ['segment'] }),
  signal: AbortSignal.timeout(150_000),
}).catch(() => null);

// One part, heard. Answers the speech model's reply, or {error, status}.
export async function hearPart(env, body, format) {
  const data = base64(body);
  let res = await ask(env, MODEL, data, format);
  if (!res || res.status === 404 || res.status === 408 || res.status === 429 || res.status >= 500) res = await ask(env, SPARE, data, format);
  if (!res) return { error: 'The recording could not be heard just now. Try again in a minute.', status: 502 };
  if (res.status === 400 || res.status === 415 || res.status === 422) return { error: 'That recording could not be read. Send it as MP3, M4A, WAV, OGG, FLAC or WebM.', status: 400 };
  if (res.status === 413) return { error: 'That recording is too large to send in one piece.', status: 413 };
  const out = res.ok ? await res.json().catch(() => null) : null;
  if (!out || typeof out.text !== 'string') return { error: 'The recording could not be heard just now. Try again in a minute.', status: 502 };
  return out;
}

// Hears one part of a recording and keeps what was said.
//   who     the key its seconds are counted under for the day
//   id      the recording this part is added to (the caller has checked its key); none for a first part
//   at      where this part begins in the whole recording, in seconds; by default, where the recording so far ends
//   spoken  a voice message: one short enough to be the request itself is handed back as {said} and nothing is kept
// Answers {id, key, name, kind, note, chars, seconds, keep_days}, or {empty: true, ...} when the part held no speech
// (with no id if there is still no file), or {said, seconds}, or {error, status}.
export async function saveAudio(env, { name, format, body, who, id = null, at = null, spoken = false }) {
  if (!AUDIO_FORMATS.includes(format)) return { error: 'A recording is sent as MP3, M4A, WAV, OGG, FLAC or WebM.', status: 400 };
  if (!body.length || body.length > AUDIO_BYTES) return { error: body.length ? 'That recording is too large to send in one piece.' : 'The recording was empty.', status: body.length ? 413 : 400 };
  if ((await heardToday(env, who)) >= DAY_ONE || (await heardToday(env, ALL)) >= DAY_ALL) return { error: 'That is enough recordings for today.', status: 429 };
  let row = null;
  if (id) {
    row = await env.DB.prepare("SELECT id, name, secs FROM files WHERE id = ? AND kind = 'text' AND secs > 0 AND charged IS NULL AND keep_until > ?").bind(id, now()).first();
    if (!row) return { error: 'That recording can no longer be added to. Attach it again.', status: 404 };
  }
  const from = Number.isFinite(Number(at)) && at != null ? Math.max(0, Number(at)) : row ? Number(row.secs) : 0;
  if (from >= AUDIO_SECONDS) return { error: `A recording is written out for its first ${AUDIO_SECONDS / 3600} hours. The rest was left out.`, status: 413 };

  const out = await hearPart(env, body, format);
  if (out.error) return out;
  const seconds = secondsOf(out, body.length, format), cost = costOf(out, seconds), total = from + seconds;
  await count(env, who, Math.ceil(seconds)); await count(env, ALL, Math.ceil(seconds));
  const { lines, plain } = written(out, from);
  if (spoken && !row && plain && plain.length <= SPOKEN_CHARS) return { said: plain, seconds };
  const note = noteOf(total);
  if (row) {
    const add = lines ? '\n' + lines : '';
    const done = await env.DB.prepare('UPDATE files SET text = substr(text || ?, 1, ?), size = size + ?, cost = cost + ?, secs = MAX(secs, ?), note = ? WHERE id = ? AND charged IS NULL RETURNING length(text) AS chars')
      .bind(add, TEXT_CHARS, body.length, cost, total, note, row.id).first();
    if (!done) return { error: 'That recording can no longer be added to. Attach it again.', status: 404 };
    await env.DB.prepare('UPDATE files SET chars = ? WHERE id = ?').bind(done.chars, row.id).run();
    return { id: row.id, key: await partKey(env, row.id), name: row.name, kind: 'text', note, chars: done.chars, seconds: total, keep_days: FILE_KEEP_DAYS, ...(lines ? {} : { empty: true }) };
  }
  if (!lines) return { empty: true, seconds: total };
  const fresh = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join(''), text = lines.slice(0, TEXT_CHARS);
  await env.DB.prepare("INSERT INTO files (id, name, kind, note, size, chars, text, data, created_at, keep_until, cost, secs) VALUES (?, ?, 'text', ?, ?, ?, ?, NULL, ?, ?, ?, ?)")
    .bind(fresh, name, note, body.length, text.length, text, now(), later(FILE_KEEP_DAYS), cost, total).run();
  return { id: fresh, key: await partKey(env, fresh), name, kind: 'text', note, chars: text.length, seconds: total, keep_days: FILE_KEEP_DAYS };
}
