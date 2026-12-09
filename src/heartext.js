// Recordings a customer hands an agent: the parts with no outside dependencies, so they can be tested on their own.
// How a speech model's answer becomes the text an agent reads, and what a recording is counted as. See src/hear.js.
export const AUDIO_BYTES = 10_000_000; // one part of a recording, as it is sent
export const AUDIO_SECONDS = 3 * 3600; // the longest recording that is written out
export const AUDIO_FORMATS = ['wav', 'mp3', 'm4a', 'ogg', 'flac', 'webm'];
export const HEAR_RATE = 3.4; // USDG units a second of sound: the least a part is counted as
export const SPOKEN_CHARS = 1_500; // a voice message this short is the request itself, not a file
const PARA = 30, PAUSE = 2; // a line of the written text runs about this many seconds, or ends at a pause this long
const QUIET = 0.8; // a stretch the model itself calls this likely to hold no speech is left out

const TYPES = {
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/vnd.wave': 'wav', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/ogg': 'ogg', 'audio/opus': 'ogg', 'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/webm': 'webm',
};
const ENDS = { wav: 'wav', mp3: 'mp3', m4a: 'm4a', ogg: 'ogg', oga: 'ogg', opus: 'ogg', flac: 'flac', webm: 'webm' };
// The format a recording is sent to the speech model as, from its type or its name. null when it is not one of ours.
export function formatOf(type, name) {
  const t = String(type || '').toLowerCase().split(';')[0].trim();
  return TYPES[t] || ENDS[String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]] || null;
}

// 75 -> "1:15", 3725 -> "1:02:05".
export function stamp(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), two = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}
// 45 -> "45 seconds", 754 -> "13 minutes", 3900 -> "1 hour 5 minutes".
export function long(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s < 90) return s + (s === 1 ? ' second' : ' seconds');
  const m = Math.round(s / 60), h = Math.floor(m / 60), r = m % 60;
  return h ? `${h} ${h === 1 ? 'hour' : 'hours'}` + (r ? ` ${r} ${r === 1 ? 'minute' : 'minutes'}` : '') : `${m} minutes`;
}

// What the speech model heard, as the text an agent reads: one line for about half a minute of speech, each starting
// with the time it was said. `at` is where this part begins in the whole recording, in seconds. `plain` is the same
// words with no times. Both are empty when nothing was said.
export function written(out, at = 0) {
  const tidy = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const all = Array.isArray(out?.segments) ? out.segments : [];
  const segs = all.map((s) => ({ start: Number(s.start) || 0, end: Number(s.end) || 0, text: tidy(s.text), quiet: Number(s.no_speech_prob) > QUIET })).filter((s) => s.text && !s.quiet);
  if (!segs.length) {
    const whole = all.length ? '' : tidy(out?.text);
    return whole ? { lines: `[${stamp(at)}] ${whole}`, plain: whole } : { lines: '', plain: '' };
  }
  const paras = []; let cur = null;
  for (const s of segs) {
    if (!cur || s.start - cur.end >= PAUSE || s.end - cur.start > PARA) { cur = { start: s.start, end: s.end, text: s.text }; paras.push(cur); }
    else { cur.text += ' ' + s.text; cur.end = s.end; }
  }
  return { lines: paras.map((p) => `[${stamp(at + p.start)}] ${p.text}`).join('\n'), plain: segs.map((s) => s.text).join(' ') };
}

// How long the part was, in seconds: what the service says, or its last word, or (for the plain sound a browser sends,
// 16,000 samples a second of two bytes each) its size.
export function secondsOf(out, bytes = 0, format = '') {
  const said = [Number(out?.usage?.seconds), Number(out?.duration), Number(out?.segments?.at?.(-1)?.end)].find((n) => Number.isFinite(n) && n > 0);
  return said || (format === 'wav' ? Math.max(0, bytes - 44) / 32_000 : 0);
}
// What writing the part out cost, in USDG units: what the service charged, and never less than our own rate.
export function costOf(out, seconds) {
  const said = Math.ceil(Number(out?.usage?.cost) * 1e6), ours = Math.ceil(seconds * HEAR_RATE);
  return Math.max(1, ours, Number.isFinite(said) && said > 0 ? said : 0);
}
// What the agent is told about the file, beside its name.
export const noteOf = (seconds) => `a recording ${long(seconds)} long, written out by a speech model: names and figures may be misheard, and speakers are not told apart`;
