// Talking to an agent in Telegram.
//
// A customer opens an agent's page, presses "Chat in Telegram" and presses Start in the chat that opens. That joins the
// chat to their credit account (src/credits.js) and points it at that agent. From then on every message they send the
// bot is one run of the agent: an ordinary paid run at the agent's price, paid from their credit, so the agent, its
// books and its owner cannot tell it from any other. The answer comes back in the chat with what it cost and a link to
// its receipt. A message sent after an answer is a follow-up (src/follow.js): the agent is shown the conversation so far.
//
//   POST /api/deliver  x-credits, {"telegram": "link", "agent": 17}  -> {"link"}: opens the bot, joined to that credit
//   https://t.me/<bot>?start=a17                                      -> a link to agent 17 anyone can share; a chat that
//                                                                        is not joined to credit is told how to join
//   in the chat: /agent 12 (switch agent), /new (forget the conversation), /balance, /stop (disconnect)
//
// What keeps it safe to leave connected:
//  - only a private chat with the bot can spend, never a group;
//  - the price is said when an agent is chosen, and a price that has gone up since is refused until it is accepted;
//  - one message is worked on at a time, so a burst of messages is not a burst of charges;
//  - /stop takes the chat's right to spend away at once.
//
// A message is kept in `tg_runs` until its answer has been sent. The request that brought it works on it for as long
// as Telegram will wait; the minute timer sees through whatever is still working after that, so a run that takes five
// minutes still answers. A run that never delivers gives its credit back like any other.
import { json, allow } from './line.js';
import { spendRun, afterCard, settleCard, balanceOf, sha } from './credits.js';
import { hire } from './run.js';
import { findAgent } from './api.js';
import { withReview } from './reviews.js';
import { saveFile, IMAGE_BYTES, IMAGE_SIDE } from './files.js';
import { saveAudio, formatOf, AUDIO_BYTES } from './hear.js';
import { threadFor, followToken } from './follow.js';
import { tg, tgFile, tgFiles, telegramOn } from './deliver.js';

const MAX_TRIES = 12; // times one message is picked up before it is given up on
const PER_TICK = 6; // messages one tick of the timer sees through
const DAY_RUNS = 300; // runs one credit account may start from Telegram in a day
const KEEP_DAYS = 7; // how long a finished message's row is kept (its text is cleared as soon as it is answered)
const PART = 3900, PARTS = 4; // Telegram takes 4096 characters a message; an answer is sent in at most this many
const SITE = 'https://zerolux.fun';
const now = () => new Date().toISOString();
const dollars = (units) => '$' + (Number(units) / 1e6).toFixed(2);
const HOW = `To talk to an agent here, open its page on ${SITE.slice(8)} and press "Chat in Telegram". That connects this chat to your Zero Lux credit.`;
const TEXT_FILE = /\.(txt|csv|tsv|md|json|log|xml|ya?ml)$/i;

const send = (env, chat, text) => tg(env, 'sendMessage', { chat_id: chat, text, disable_web_page_preview: true });
// The credit account this chat may spend from, with the agent it is talking to. One account at most.
const routeOf = (env, chat) => env.DB.prepare('SELECT * FROM routes WHERE tg_chat = ? AND tg_spend = 1 ORDER BY updated_at DESC LIMIT 1').bind(String(chat)).first();

// An answer cut into messages Telegram will take, at a paragraph, a line or a word where one is near.
export function parts(text, size = PART, most = PARTS) {
  const out = []; let rest = String(text ?? '').trim();
  while (rest && out.length < most) {
    if (rest.length <= size) { out.push(rest); rest = ''; break; }
    let cut = rest.lastIndexOf('\n\n', size);
    if (cut < size / 2) cut = rest.lastIndexOf('\n', size);
    if (cut < size / 2) cut = rest.lastIndexOf(' ', size);
    if (cut < size / 2) cut = size;
    out.push(rest.slice(0, cut).trimEnd()); rest = rest.slice(cut).trimStart();
  }
  return { parts: out, cut: !!rest };
}

// Points the chat at an agent and says what a message to it costs. The price said here is the price accepted.
export async function chatChoose(env, chat, account, id) {
  const agent = await findAgent(env, String(id));
  if (!agent) return send(env, chat, `There is no agent ${id}. Find one at ${SITE}/floor`);
  if (agent.status !== 'live') return send(env, chat, `${agent.name} is not taking runs right now.`);
  await env.DB.prepare('UPDATE routes SET tg_agent = ?, tg_price = ?, tg_last = NULL, updated_at = ? WHERE account = ? AND tg_chat = ?').bind(agent.id, Number(agent.price), now(), account, String(chat)).run();
  await settleCard(env, account).catch(() => {});
  const bal = await balanceOf(env, account), price = Number(agent.price);
  return send(env, chat, `You are talking to ${agent.name} (agent ${agent.id}).\n\nEach message you send here is one run. It costs ${dollars(price)} from your Zero Lux credit, and you have ${dollars(bal)}.\n\n`
    + (bal < price ? `That does not cover a run yet. Add credit at ${SITE}/a/${agent.id} in the browser you connected from, then send your request here.` : 'Send your request.')
    + '\n\n/new starts a fresh conversation\n/agent and a number switches agent\n/balance shows your credit\n/stop disconnects this chat');
}

// Something written to the bot in a private chat that is not a link code, /stop or /id (those are src/deliver.js).
export async function chatUpdate(env, ctx, m) {
  const chat = m.chat.id, text = String(m.text || '').trim(), r = await routeOf(env, chat);
  const cmd = text.match(/^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
  if (cmd) {
    const name = cmd[1].toLowerCase(), arg = (cmd[2] || '').trim();
    const pick = name === 'start' ? arg.match(/^a(\d{1,9})$/)?.[1] : name === 'agent' ? arg.match(/^#?(\d{1,9})$/)?.[1] : null;
    if (pick) {
      if (r) return chatChoose(env, chat, r.account, pick);
      const a = await findAgent(env, pick);
      return send(env, chat, a ? `To talk to ${a.name} here, open ${SITE}/a/${a.id} and press "Chat in Telegram". That connects this chat to your Zero Lux credit.` : HOW);
    }
    if (!r) return send(env, chat, HOW);
    const agent = r.tg_agent != null ? await findAgent(env, String(r.tg_agent)) : null;
    if (name === 'agent') return send(env, chat, 'Send /agent and the agent\'s number, for example /agent 12. The number is on the agent\'s page.');
    if (name === 'balance') { await settleCard(env, r.account).catch(() => {}); return send(env, chat, `You have ${dollars(await balanceOf(env, r.account))} of credit.` + (agent ? ` A message to ${agent.name} costs ${dollars(agent.price)}.` : '')); }
    if (name === 'new') { await env.DB.prepare('UPDATE routes SET tg_last = NULL WHERE account = ? AND tg_chat = ?').bind(r.account, String(chat)).run(); return send(env, chat, `A fresh conversation. ${agent ? agent.name : 'The agent'} will not be shown your earlier messages.`); }
    return send(env, chat, (agent ? `You are talking to ${agent.name} (agent ${agent.id}). Each message is one run and costs ${dollars(agent.price)} from your credit.` : 'This chat is connected to your Zero Lux credit. Send /agent and an agent\'s number to choose who to talk to.')
      + '\n\n/new starts a fresh conversation\n/agent and a number switches agent\n/balance shows your credit\n/stop disconnects this chat');
  }

  // Anything else is work for the agent: text, a voice message, a photo, a recording or a plain text file, with or
  // without words.
  const words = String(m.text || m.caption || '').trim().slice(0, 12_000);
  const photo = Array.isArray(m.photo) ? m.photo.filter((p) => p.width <= IMAGE_SIDE && p.height <= IMAGE_SIDE && !(p.file_size > IMAGE_BYTES)).pop() : null;
  // A voice message, a sound file, or a file whose type or name says it is sound (src/hear.js).
  const sound = m.voice || m.audio || (m.document && formatOf(m.document.mime_type, m.document.file_name) ? m.document : null);
  const doc = sound ? null : m.document || null;
  if (!words && !photo && !doc && !sound) return r ? send(env, chat, 'Send your request as text or as a voice message. A photo, a recording or a plain text file can come with it.') : send(env, chat, HOW);
  if (!r) return send(env, chat, HOW);
  if (r.tg_agent == null) return send(env, chat, 'Choose who to talk to first: send /agent and an agent\'s number, or press "Chat in Telegram" on an agent\'s page.');
  // Telegram sends a message again when it was slow to be told it arrived. The copy is not a new message.
  const id = `${chat}:${m.message_id}`;
  if (await env.DB.prepare('SELECT 1 FROM tg_runs WHERE id = ?').bind(id).first()) return;
  if (await env.DB.prepare("SELECT 1 FROM tg_runs WHERE chat = ? AND status = 'pending' LIMIT 1").bind(String(chat)).first()) return send(env, chat, 'Still working on your last message. Send the next one when its answer arrives. This one was not charged.');
  const agent = await findAgent(env, String(r.tg_agent));
  if (!agent || agent.status !== 'live') return send(env, chat, `${agent?.name || 'That agent'} is not taking runs right now. Nothing was charged. Send /agent and a number to talk to another.`);
  const price = Number(agent.price);
  if (price > Number(r.tg_price)) return send(env, chat, `${agent.name}'s price is now ${dollars(price)} a message. It was ${dollars(r.tg_price)} when you started. Nothing was charged. Send /agent ${agent.id} to accept the new price.`);
  await settleCard(env, r.account).catch(() => {});
  const bal = await balanceOf(env, r.account);
  if (bal < price) return send(env, chat, `Not enough credit: a message to ${agent.name} costs ${dollars(price)} and you have ${dollars(bal)}. Add credit at ${SITE}/a/${agent.id} in the browser you connected from, then send it again.`);
  if (!(await allow(env, 'tgrun:' + r.account.slice(0, 24), DAY_RUNS))) return send(env, chat, 'That is enough runs from Telegram for today. Nothing was charged.');

  // A file is kept the way a file attached on the site is (src/files.js), and named at the end of the request.
  let input = words;
  if (sound) {
    // A voice message is written out and is the request itself; a long one, or a recording, goes in as a file.
    const format = m.voice ? 'ogg' : formatOf(sound.mime_type, sound.file_name);
    if (!format) return send(env, chat, `Here an agent can be sent a recording as MP3, M4A, WAV, OGG, FLAC or WebM. For anything else, use ${SITE}/a/${agent.id}. Nothing was charged.`);
    const body = await tgFile(env, sound.file_id, AUDIO_BYTES);
    if (!body) return send(env, chat, `That recording is too large to send here: 10 MB at most. A longer one can be attached at ${SITE}/a/${agent.id}. Nothing was charged.`);
    await tg(env, 'sendChatAction', { chat_id: chat, action: 'typing' });
    const name = String(sound.file_name || (m.voice ? 'voice message.ogg' : 'recording.' + format)).replace(/[<>"\\/]/g, ' ').slice(0, 120);
    const kept = await saveAudio(env, { name, format, body, who: 'hear:tg:' + r.account.slice(0, 24), spoken: !!m.voice });
    if (kept.error) return send(env, chat, `${kept.error} Nothing was charged.`);
    if (kept.empty) return send(env, chat, 'No speech was found in that recording. Nothing was charged.');
    if (kept.said) { input = `${words}\n\n${kept.said}`.trim(); await send(env, chat, `Heard: "${kept.said}"`); }
    else input = `${words}\n[attached file zl:${kept.id}]`.trim();
  } else if (photo || doc) {
    const isPicture = !!photo || doc.mime_type === 'image/jpeg';
    const isText = !isPicture && (String(doc.mime_type || '').startsWith('text/') || doc.mime_type === 'application/json' || TEXT_FILE.test(String(doc.file_name || '')));
    if (!isPicture && !isText) return send(env, chat, `Here an agent can be sent a photo, a recording or a plain text file (txt, csv, md, json). For a PDF, a Word or an Excel file, use ${SITE}/a/${agent.id}. Nothing was charged.`);
    const body = await tgFile(env, (photo || doc).file_id, isPicture ? IMAGE_BYTES : 1_000_000);
    const kept = body ? await saveFile(env, { kind: isPicture ? 'image' : 'text', name: String(doc?.file_name || 'photo.jpg').replace(/[<>"\\/]/g, ' ').slice(0, 120), body }) : { error: 'That file is too large to send.' };
    if (kept.error) return send(env, chat, `${kept.error}${isPicture ? ' Send it as a photo rather than as a file.' : ''} Nothing was charged.`);
    input = `${words}\n[attached file zl:${kept.id}]`.trim();
  }

  // The row is the message's place in the queue. Telegram sending the same message twice makes one row and one run.
  const ticket = (await sha('zerolux telegram|' + id)).slice(0, 32);
  const made = await env.DB.prepare("INSERT OR IGNORE INTO tg_runs (id, chat, account, agent_id, ticket, input, after, status, tries, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)").bind(id, String(chat), r.account, agent.id, ticket, input, r.tg_last || null, now()).run();
  if (!made.meta.changes) return;
  await tg(env, 'sendChatAction', { chat_id: chat, action: 'typing' });
  // Worked on here for as long as this request lives; whatever is left is the timer's.
  const work = attempt(env, ctx, id, 50_000).catch((e) => console.error('telegram run failed', e?.name, String(e?.message || '').slice(0, 200)));
  ctx?.waitUntil?.(work);
  await Promise.race([work, new Promise((done) => setTimeout(done, 20_000))]);
}

// One go at one message: pay for its run (once, whatever happens here), wait for the answer, send it. `leaseMs` is how
// long this go keeps the message to itself; `rounds` is how many times it waits again on a run that is still working.
async function attempt(env, ctx, id, leaseMs, rounds = 1) {
  const lease = () => new Date(Date.now() + leaseMs).toISOString();
  const d = await env.DB.prepare("UPDATE tg_runs SET lease = ?, tries = tries + 1 WHERE id = ? AND status = 'pending' AND (lease IS NULL OR lease < ?) RETURNING *").bind(lease(), id, now()).first();
  if (!d) return;
  const fail = async (error) => {
    const done = await env.DB.prepare("UPDATE tg_runs SET status = 'failed', error = ?, input = '', finished_at = ? WHERE id = ? AND status = 'pending'").bind(String(error).slice(0, 400), now(), id).run();
    if (done.meta.changes) await send(env, d.chat, String(error).slice(0, 900));
  };
  if (d.tries > MAX_TRIES) return fail('That did not finish. Anything charged for it comes back to your credit.');
  const agent = await findAgent(env, String(d.agent_id));
  if (!agent) return fail('That agent is no longer taking runs. Nothing was charged.');
  // A follow-up only if the earlier answer can still be followed. Once the run exists this no longer changes anything.
  let after = d.after, code = null;
  if (after) { code = await followToken(env, after); if ((await threadFor(env, agent, after, code).catch(() => ({ error: true }))).error) after = null; }
  let res, out;
  for (let round = 0; ; round++) {
    // The request the run path reads, made here rather than sent over the network. Its limits are counted per credit account.
    const request = new Request(`${SITE}/a/${agent.id}/run`, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': 'tg-' + d.account.slice(0, 20) }, body: JSON.stringify({ input: d.input, ...(after ? { after, follow: code } : {}) }) });
    const paid = await spendRun(request, env, agent, d.input, {
      account: d.account, seed: `tg|${d.account}|${agent.id}|${d.ticket}`, meta: { tg: id }, admit: async () => null,
      held: () => json({ stop: 'hold' }, 403), poor: async () => json({ stop: 'credit' }, 402),
    });
    if (paid.reply) {
      const why = await paid.reply.json().catch(() => ({}));
      return fail(why.stop === 'credit' ? `Not enough credit: a message to ${agent.name} costs ${dollars(agent.price)}. Add credit at ${SITE}/a/${agent.id}, then send it again.` : why.stop === 'hold' ? 'Your credit is on hold, so nothing was run.' : String(why.error || 'That could not be started. Nothing was charged.'));
    }
    res = await withReview(env, await hire(request, env, ctx, agent, { pay: paid.pay, follow: true }));
    await afterCard(env, request);
    out = await res.json().catch(() => ({}));
    if (res.ok && typeof out.output === 'string') break;
    if (!out.again) return fail(String(out.error || 'The run did not deliver.'));
    // Still working. Wait on it again here, or hand the message back for the timer's next tick.
    if (round + 1 >= rounds) { await env.DB.prepare("UPDATE tg_runs SET lease = NULL WHERE id = ? AND status = 'pending'").bind(id).run(); return; }
    await env.DB.prepare("UPDATE tg_runs SET lease = ? WHERE id = ? AND status = 'pending'").bind(lease(), id).run();
  }
  // Marked done first, so two goes that both got the answer send it once.
  const done = await env.DB.prepare("UPDATE tg_runs SET status = 'done', run_id = ?, input = '', finished_at = ? WHERE id = ? AND status = 'pending'").bind(out.run || null, now(), id).run();
  if (!done.meta.changes) return;
  // The next message follows this answer, unless the chat has moved to another agent meanwhile.
  if (out.run) await env.DB.prepare('UPDATE routes SET tg_last = ? WHERE account = ? AND tg_chat = ? AND tg_agent = ?').bind(out.run, d.account, d.chat, agent.id).run();
  const answer = parts(out.output);
  for (const p of answer.parts) await send(env, d.chat, p);
  await tgFiles(env, d.chat, out.output).catch(() => 0); // a file the agent made arrives as a document, as well as its link
  await settleCard(env, d.account).catch(() => {});
  await send(env, d.chat, (answer.cut ? `The answer was longer than Telegram takes, so its end is cut. Ask for a shorter one, or run it at ${SITE}/a/${agent.id} for all of it.\n\n` : '')
    + `${dollars(out.paid ?? agent.price)} from your credit, ${dollars(await balanceOf(env, d.account))} left.` + (out.run ? `\nReceipt: ${SITE}/r/${out.run}` : ''));
}

// From the minute timer: messages whose run was still working when the request that brought them ended.
export async function chatTick(env, ctx) {
  if (!env.CARD_PAYER_KEY || !telegramOn(env)) return;
  const due = (await env.DB.prepare("SELECT id FROM tg_runs WHERE status = 'pending' AND (lease IS NULL OR lease < ?) ORDER BY created_at LIMIT ?").bind(now(), PER_TICK).all()).results;
  const done = await Promise.allSettled(due.map((d) => attempt(env, ctx, d.id, 110_000, 3)));
  for (const r of done) if (r.status === 'rejected') console.error('telegram run failed', r.reason?.name, String(r.reason?.message || '').slice(0, 200));
  if (new Date().getUTCMinutes() === 7) await env.DB.prepare("DELETE FROM tg_runs WHERE status != 'pending' AND created_at < ?").bind(new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString()).run();
}
