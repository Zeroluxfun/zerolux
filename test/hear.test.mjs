// Recordings a customer hands an agent (src/hear.js, src/heartext.js, public/attach.js): how what a speech model heard
// becomes the text an agent reads, how parts join into one file, and what bounds the cost. The speech model is a
// stand-in here, so nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { stamp, long, written, formatOf, secondsOf, costOf, noteOf, HEAR_RATE, AUDIO_SECONDS } from '../src/heartext.js';
import { saveAudio, partKey, partKeyOk } from '../src/hear.js';
import { fileContent } from '../src/filetext.js';
import { cutPoints, wav, isSound } from '../public/attach.js';

const seg = (start, end, text, quiet = 0) => ({ start, end, text, no_speech_prob: quiet });

test('times are written the way a clock shows them', () => {
  assert.equal(stamp(0), '0:00'); assert.equal(stamp(75.9), '1:15'); assert.equal(stamp(3725), '1:02:05'); assert.equal(stamp(-4), '0:00');
  assert.equal(long(45), '45 seconds'); assert.equal(long(754), '13 minutes'); assert.equal(long(3900), '1 hour 5 minutes'); assert.equal(long(7200), '2 hours');
});

test('speech becomes lines that each start with the time, and a pause or half a minute starts a new one', () => {
  const out = { text: 'ignored', segments: [seg(0, 4, ' Good morning. '), seg(4.2, 9, 'Sales rose.'), seg(14, 20, 'Next item.'), seg(20, 41, 'A long stretch.'), seg(41, 52, 'Still going.')] };
  const w = written(out, 600);
  assert.equal(w.lines, '[10:00] Good morning. Sales rose.\n[10:14] Next item. A long stretch.\n[10:41] Still going.');
  assert.equal(w.plain, 'Good morning. Sales rose. Next item. A long stretch. Still going.');
});

test('a stretch the model calls silence is left out, and a silent part is empty', () => {
  assert.equal(written({ text: ' Thank you.', segments: [seg(0, 8, ' Thank you.', 0.97)] }).lines, '');
  assert.equal(written({ text: '', segments: [seg(0, 8, '', 1)] }).plain, '');
  assert.equal(written({ text: 'real words', segments: [seg(0, 2, 'noise', 0.9), seg(2, 5, 'real words', 0.1)] }).lines, '[0:02] real words');
  // A service that gives no times still gives one line.
  assert.equal(written({ text: '  just   text ' }, 61).lines, '[1:01] just text');
});

test('the format comes from the type or the name, and only ours are taken', () => {
  assert.equal(formatOf('audio/mpeg', 'x'), 'mp3'); assert.equal(formatOf('audio/ogg; codecs=opus', ''), 'ogg'); assert.equal(formatOf('', 'Call.M4A'), 'm4a');
  assert.equal(formatOf('application/octet-stream', 'memo.opus'), 'ogg'); assert.equal(formatOf('application/pdf', 'a.pdf'), null); assert.equal(formatOf('', 'notes.txt'), null);
});

test('a part is never counted as less than our own rate, and its length falls back to its size', () => {
  assert.equal(costOf({ usage: { cost: 0.00003326 } }, 10), Math.ceil(10 * HEAR_RATE));
  assert.equal(costOf({ usage: { cost: 0.5 } }, 10), 500_000); assert.equal(costOf({}, 0), 1);
  assert.equal(secondsOf({ usage: { seconds: 9.9 } }), 9.9); assert.equal(secondsOf({ segments: [seg(0, 7.5, 'a')] }), 7.5);
  assert.equal(secondsOf({}, 44 + 32_000 * 3, 'wav'), 3); assert.equal(secondsOf({}, 5000, 'mp3'), 0);
  assert.match(noteOf(754), /^a recording 13 minutes long, written out by a speech model/);
});

function setup(answer) {
  const db = new DatabaseSync(':memory:');
  for (const s of readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/^\s*--.*$/gm, '').replace(/--[^\n]*/g, '').split(';')) { if (s.trim()) try { db.exec(s); } catch {} }
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), first: async () => db.prepare(sql).get(...args) ?? null, run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; } });
  const asked = [], real = globalThis.fetch;
  globalThis.fetch = async (u, o) => { const body = JSON.parse(o.body); asked.push({ url: String(u), model: body.model, format: body.input_audio.format, bytes: Buffer.from(body.input_audio.data, 'base64').length }); return answer(asked.length, body); };
  return { env: { DB: { prepare: (sql) => stmt(sql) }, OPERATOR_KEY: '0x' + '7'.repeat(64), OPENROUTER_KEY: 'k' }, db, asked, done: () => { globalThis.fetch = real; } };
}
const heard = (text, seconds, at = 0) => Response.json({ text, usage: { seconds, cost: seconds * 3.33e-6 }, duration: seconds, segments: [seg(at, seconds, text)] });
const sound = (n = 2000) => new Uint8Array(n).fill(7);

test('a recording is kept as a text file with what it cost, and a later part is added to its end', async () => {
  const t = setup((n) => (n === 1 ? heard('First part.', 240) : heard('Second part.', 120)));
  try {
    const a = await saveAudio(t.env, { name: 'meeting.m4a', format: 'm4a', body: sound(), who: 'hear:1.2.3.4' });
    assert.equal(a.kind, 'text'); assert.equal(a.seconds, 240); assert.match(a.id, /^[0-9a-f]{32}$/); assert.ok(await partKeyOk(t.env, a.id, a.key));
    assert.equal(t.asked[0].url, 'https://openrouter.ai/api/v1/audio/transcriptions'); assert.equal(t.asked[0].format, 'm4a'); assert.equal(t.asked[0].bytes, 2000);
    const b = await saveAudio(t.env, { name: 'ignored', format: 'wav', body: sound(), who: 'hear:1.2.3.4', id: a.id });
    assert.equal(b.id, a.id); assert.equal(b.seconds, 360); assert.equal(b.name, 'meeting.m4a');
    const row = t.db.prepare('SELECT * FROM files WHERE id = ?').get(a.id);
    assert.equal(row.text, '[0:00] First part.\n[4:00] Second part.'); assert.equal(row.chars, row.text.length); assert.equal(row.kind, 'text');
    assert.equal(row.cost, Math.ceil(240 * HEAR_RATE) + Math.ceil(120 * HEAR_RATE)); assert.equal(row.secs, 360); assert.equal(row.charged, null);
    assert.match(row.note, /^a recording 6 minutes long/);
    // What was heard is counted for the day, for this visitor and for everybody.
    assert.deepEqual(t.db.prepare('SELECT k, n FROM limits ORDER BY k').all().map((r) => [r.k, r.n]), [['hear:1.2.3.4', 360], ['hear:all', 360]]);
  } finally { t.done(); }
});

test('a key for one recording does not open another, and a recording a run has paid for is closed', async () => {
  const t = setup(() => heard('Words.', 30));
  try {
    const a = await saveAudio(t.env, { name: 'a.mp3', format: 'mp3', body: sound(), who: 'w' });
    assert.equal(await partKeyOk(t.env, 'f'.repeat(32), a.key), false); assert.equal(await partKeyOk(t.env, a.id, 'nope'), false);
    assert.notEqual(await partKey(t.env, a.id), await partKey({ ...t.env, OPERATOR_KEY: '0x' + '8'.repeat(64) }, a.id));
    t.db.prepare("UPDATE files SET charged = '0xrun' WHERE id = ?").run(a.id);
    const late = await saveAudio(t.env, { name: 'a.mp3', format: 'mp3', body: sound(), who: 'w', id: a.id });
    assert.equal(late.status, 404); assert.equal(t.asked.length, 1);
  } finally { t.done(); }
});

test('silence makes no file, and a silent part in the middle keeps the times right', async () => {
  const t = setup((n) => (n === 2 ? heard('After the gap.', 60) : Response.json({ text: '', usage: { seconds: 240 }, segments: [seg(0, 240, '', 1)] })));
  try {
    const none = await saveAudio(t.env, { name: 'q.wav', format: 'wav', body: sound(), who: 'w' });
    assert.deepEqual(none, { empty: true, seconds: 240 }); assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM files').get().n, 0);
    const a = await saveAudio(t.env, { name: 'q.wav', format: 'wav', body: sound(), who: 'w', at: 240 });
    assert.equal(a.seconds, 300); assert.equal(t.db.prepare('SELECT text FROM files').get().text, '[4:00] After the gap.');
    const b = await saveAudio(t.env, { name: 'q.wav', format: 'wav', body: sound(), who: 'w', id: a.id });
    assert.equal(b.empty, true); assert.equal(b.id, a.id); assert.equal(b.seconds, 540); assert.equal(t.db.prepare('SELECT text FROM files').get().text, '[4:00] After the gap.');
  } finally { t.done(); }
});

test('a short voice message is the request itself and keeps nothing; a long one is a file', async () => {
  const t = setup((n) => (n === 1 ? heard('What is the price of gold today?', 4) : heard('word '.repeat(400).trim(), 160)));
  try {
    assert.deepEqual(await saveAudio(t.env, { name: 'voice message.ogg', format: 'ogg', body: sound(), who: 'w', spoken: true }), { said: 'What is the price of gold today?', seconds: 4 });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM files').get().n, 0);
    const big = await saveAudio(t.env, { name: 'voice message.ogg', format: 'ogg', body: sound(), who: 'w', spoken: true });
    assert.match(big.id, /^[0-9a-f]{32}$/); assert.equal(big.said, undefined);
  } finally { t.done(); }
});

test('what cannot be heard is refused before or after the speech model, with a reason', async () => {
  let t = setup(() => Response.json({ error: { message: 'Invalid or unsupported audio file.' } }, { status: 400 }));
  try {
    assert.equal((await saveAudio(t.env, { name: 'x.aac', format: 'aac', body: sound(), who: 'w' })).status, 400);
    assert.equal((await saveAudio(t.env, { name: 'x.mp3', format: 'mp3', body: new Uint8Array(0), who: 'w' })).status, 400);
    assert.equal((await saveAudio(t.env, { name: 'x.mp3', format: 'mp3', body: new Uint8Array(10_000_001), who: 'w' })).status, 413);
    assert.equal(t.asked.length, 0);
    const bad = await saveAudio(t.env, { name: 'x.mp3', format: 'mp3', body: sound(), who: 'w' });
    assert.equal(bad.status, 400); assert.match(bad.error, /could not be read/); assert.equal(t.asked.length, 1);
    assert.equal((await saveAudio(t.env, { name: 'x.mp3', format: 'mp3', body: sound(), who: 'w', id: 'a'.repeat(32) })).status, 404);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM limits').get().n, 0);
  } finally { t.done(); }
  // The first model not answering sends the part to the second.
  t = setup((n) => (n === 1 ? new Response('down', { status: 503 }) : heard('Second model.', 5)));
  try {
    const a = await saveAudio(t.env, { name: 'x.mp3', format: 'mp3', body: sound(), who: 'w' });
    assert.equal(a.seconds, 5); assert.deepEqual(t.asked.map((x) => x.model), ['openai/whisper-large-v3-turbo', 'openai/whisper-large-v3']);
  } finally { t.done(); }
});

test('a visitor, and everybody together, can have only so much written out in a day', async () => {
  const t = setup(() => heard('Words.', 3600));
  try {
    for (let i = 0; i < 4; i++) assert.ok((await saveAudio(t.env, { name: 'h.mp3', format: 'mp3', body: sound(), who: 'hear:one' })).id);
    const more = await saveAudio(t.env, { name: 'h.mp3', format: 'mp3', body: sound(), who: 'hear:one' });
    assert.equal(more.status, 429); assert.equal(t.asked.length, 4);
    assert.ok((await saveAudio(t.env, { name: 'h.mp3', format: 'mp3', body: sound(), who: 'hear:two' })).id);
    t.db.prepare("UPDATE limits SET n = ? WHERE k = 'hear:all'").run(100 * 3600);
    assert.equal((await saveAudio(t.env, { name: 'h.mp3', format: 'mp3', body: sound(), who: 'hear:three' })).status, 429);
    // And a recording stops being written out at its limit.
    const a = t.db.prepare('SELECT id FROM files LIMIT 1').get();
    t.db.prepare('DELETE FROM limits').run(); t.db.prepare('UPDATE files SET secs = ? WHERE id = ?').run(AUDIO_SECONDS, a.id);
    assert.equal((await saveAudio(t.env, { name: 'h.mp3', format: 'mp3', body: sound(), who: 'hear:four', id: a.id })).status, 413);
  } finally { t.done(); }
});

test('a run that cannot pay for a recording is told it was left out', () => {
  const out = fileContent({ text: 'Sum up the call', files: [{ name: 'call.m4a', kind: 'text', text: '[0:00] hello', dear: true }] }, 10_000);
  assert.ok(out.includes('The recording "call.m4a" was left out') && !out.includes('hello'));
});

test('the browser cuts a long recording at quiet moments and writes each part as a WAV file', () => {
  const rate = 1000, pcm = new Float32Array(rate * 25).fill(0.5);
  pcm.fill(0, 8200, 8700); pcm.fill(0, 17_400, 17_900); // two quiet moments
  const cuts = cutPoints(pcm, rate, 10, 3);
  assert.equal(cuts.length, 3); assert.equal(cuts.at(-1), pcm.length);
  assert.ok(cuts[0] > 8200 && cuts[0] < 8700, 'first cut in the first quiet moment: ' + cuts[0]); assert.ok(cuts[1] > 17_400 && cuts[1] < 17_900, 'second cut in the second: ' + cuts[1]);
  assert.deepEqual(cutPoints(new Float32Array(rate * 4), rate, 10, 3), [rate * 4]);
  const w = new DataView(wav(new Float32Array([0, 1, -1, 0.5]), 16_000));
  assert.equal(w.byteLength, 52); assert.equal(w.getUint32(24, true), 16_000); assert.equal(w.getUint16(22, true), 1); assert.equal(w.getUint32(40, true), 8);
  assert.deepEqual([44, 46, 48, 50].map((o) => w.getInt16(o, true)), [0, 32767, -32768, 16383]);
  assert.ok(isSound({ name: 'memo.m4a', type: '' }) && isSound({ name: 'x', type: 'audio/mpeg' }) && isSound({ name: 'clip.mp4', type: 'video/mp4' }) && !isSound({ name: 'a.pdf', type: 'application/pdf' }) && !isSound({ name: 'p.png', type: 'image/png' }));
});
