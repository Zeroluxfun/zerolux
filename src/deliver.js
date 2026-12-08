// Where results go when nobody is on the site to read them.
//
// A standing order or a long job finishes while its customer is away. The result is always kept in their inbox
// (/inbox); this file also sends it to the places they chose, once per credit account:
//
//   a Discord or Slack webhook   they paste its address
//   Telegram                     they press a link that opens the Zero Lux bot, and press Start
//
//   GET  /api/deliver   x-credits                            -> what is set (never the webhook address itself)
//   POST /api/deliver   x-credits, {"webhook": "https://..."|""} | {"telegram": "link"|"unlink"} | {"test": true}
//                       ({"telegram": "link", "agent": 17} also lets the chat talk to agents on that credit: src/chat.js)
//   POST /api/telegram/hook                                  -> Telegram's own notices, proven by a secret header
//
// A message is tried once and never holds up the run that made it: the inbox is the record, this is the nudge.
// Telegram is on only when the bot's token is set (TELEGRAM_BOT_TOKEN). The bot registers itself the first time it is needed.
import { json, allow, clientKey, readJson } from './line.js';
import { sha, isAccount } from './credits.js';
import { safeUrl } from './run.js';
import { filesIn, readFile } from './outfile.js';

const LINK_MINUTES = 30; // how long a Telegram link stays good
const now = () => new Date().toISOString();
const dev = (env) => env.DEV === '1' && /^http:\/\/localhost:\d+$/.test(env.DEV_ORIGIN || '');
const site = (env) => (dev(env) ? env.DEV_ORIGIN : 'https://zerolux.fun');
// A webhook is a public https address. (On a developer's machine only, one on localhost is let through for tests.)
const hookUrl = (env, raw) => { if (dev(env) && /^http:\/\/localhost:\d+\//.test(raw)) return new URL(raw); return safeUrl(raw); };
const cut = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; };
async function who(request) { const secret = request.headers.get('x-credits') || ''; return isAccount(secret) ? sha(secret) : null; }

export const telegramOn = (env) => /^\d+:[\w-]{20,}$/.test(env.TELEGRAM_BOT_TOKEN || '');
const hookSecret = async (env) => (await sha('zerolux telegram hook|' + env.TELEGRAM_BOT_TOKEN)).slice(0, 48);
export async function tg(env, method, body = {}) {
  const res = await fetch(`${(dev(env) && env.TELEGRAM_API) || 'https://api.telegram.org'}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) }).catch(() => null);
  const out = res ? await res.json().catch(() => null) : null;
  return out?.ok ? out.result : null;
}
// Send the files an answer names (the make_file tool) into a chat as documents, at most three. Answers how many went.
export async function tgFiles(env, chat, text) {
  let sent = 0;
  for (const f of filesIn(text).slice(0, 3)) {
    const file = await readFile(env, f.id); if (!file) continue;
    const form = new FormData(); form.set('chat_id', String(chat)); form.set('document', new Blob([file.bytes], { type: file.type.split(';')[0] }), file.name);
    const res = await fetch(`${(dev(env) && env.TELEGRAM_API) || 'https://api.telegram.org'}/bot${env.TELEGRAM_BOT_TOKEN}/sendDocument`, { method: 'POST', body: form, signal: AbortSignal.timeout(20_000) }).catch(() => null);
    const out = res ? await res.json().catch(() => null) : null;
    if (out?.ok) sent++;
  }
  return sent;
}
// A file somebody sent the bot, as bytes, or null when it cannot be had or is over `max` bytes.
export async function tgFile(env, fileId, max) {
  const f = await tg(env, 'getFile', { file_id: fileId });
  if (!f?.file_path || Number(f.file_size) > max) return null;
  const res = await fetch(`${(dev(env) && env.TELEGRAM_API) || 'https://api.telegram.org'}/file/bot${env.TELEGRAM_BOT_TOKEN}/${f.file_path}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!res?.ok) return null;
  const body = new Uint8Array(await res.arrayBuffer().catch(() => new ArrayBuffer(0)));
  return body.length && body.length <= max ? body : null;
}
// The bot's name. The first time, it also tells Telegram where to send what people write to the bot.
let BOT = null;
async function bot(env) {
  if (!telegramOn(env)) return null;
  const key = 'tg:' + (await hookSecret(env)).slice(0, 12);
  if (BOT?.key === key) return BOT.name;
  let name = (await env.DB.prepare('SELECT v FROM settings WHERE k = ?').bind(key).first())?.v;
  if (!name) {
    const me = await tg(env, 'getMe');
    if (!me?.username) return null;
    if (!(await tg(env, 'setWebhook', { url: site(env) + '/api/telegram/hook', secret_token: await hookSecret(env), allowed_updates: ['message'] }))) return null;
    name = me.username;
    await env.DB.prepare('INSERT OR REPLACE INTO settings (k, v) VALUES (?, ?)').bind(key, name).run();
  }
  BOT = { key, name };
  return name;
}

const routeOf = (env, account) => env.DB.prepare('SELECT * FROM routes WHERE account = ?').bind(account).first();
const shape = (env, r) => ({ webhook: r?.webhook ? { host: new URL(r.webhook).hostname } : null, telegram: telegramOn(env) ? { linked: !!r?.tg_chat, chat: !!(r?.tg_chat && r?.tg_spend) } : null });

export async function getDeliver(request, env) {
  const account = await who(request); if (!account) return json({ error: 'Send your credit code in x-credits.' }, 400);
  if (!(await allow(env, 'dv:' + clientKey(request), 3000))) return json({ error: 'Too many requests.' }, 429);
  return json(shape(env, await routeOf(env, account)), 200, { 'cache-control': 'no-store' });
}

export async function setDeliver(request, env) {
  const account = await who(request), body = await readJson(request);
  if (!account || !body) return json({ error: 'Send JSON with your credit code in x-credits.' }, 400);
  if (!(await allow(env, 'dvset:' + clientKey(request), 200))) return json({ error: 'Too many changes for today.' }, 429);
  const more = {};
  if (typeof body.webhook === 'string') {
    const raw = body.webhook.trim().slice(0, 300), u = raw ? hookUrl(env, raw) : null;
    if (raw && !u) return json({ error: 'The webhook has to be a public https address.' }, 400);
    await env.DB.prepare('INSERT INTO routes (account, webhook, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(account) DO UPDATE SET webhook = ?2, updated_at = ?3').bind(account, u ? u.href : null, now()).run();
  } else if (body.telegram === 'link') {
    const name = await bot(env);
    if (!name) return json({ error: 'Telegram is not switched on.' }, 503);
    const code = [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, '0')).join('');
    // With "agent", the chat that opens the link may also talk to agents on this credit, starting with that one (src/chat.js).
    const agent = body.agent == null ? null : Number(body.agent);
    if (agent != null && !(Number.isInteger(agent) && agent >= 0 && agent < 1e9)) return json({ error: '"agent" is an agent\'s number.' }, 400);
    await env.DB.prepare('INSERT INTO routes (account, tg_code, tg_code_at, tg_code_agent, updated_at) VALUES (?1, ?2, ?3, ?4, ?3) ON CONFLICT(account) DO UPDATE SET tg_code = ?2, tg_code_at = ?3, tg_code_agent = ?4, updated_at = ?3').bind(account, code, now(), agent).run();
    more.link = `https://t.me/${name}?start=${code}`; more.minutes = LINK_MINUTES; more.bot = name;
  } else if (body.telegram === 'unlink') {
    await env.DB.prepare('UPDATE routes SET tg_chat = NULL, tg_code = NULL, tg_spend = 0, tg_agent = NULL, tg_last = NULL, updated_at = ? WHERE account = ?').bind(now(), account).run();
  } else if (body.test === true) {
    if (!(await allow(env, 'dvtest:' + account.slice(0, 24), 20))) return json({ error: 'That is enough test messages for today.' }, 429);
    more.sent = await deliver(env, account, { title: 'Zero Lux: a test message', body: 'Results from your standing orders and long jobs will arrive here.', link: site(env) + '/inbox' });
  } else return json({ error: 'Send "webhook", "telegram": "link" or "unlink", or "test": true.' }, 400);
  return json({ ok: true, ...shape(env, await routeOf(env, account)), ...more });
}

// Send one message to wherever this account asked for. `own` is a webhook set on one standing order, used instead of
// the account's. Answers what got through; never throws.
export async function deliver(env, account, msg, own = null) {
  const sent = { webhook: false, telegram: false };
  try {
    const r = await routeOf(env, account), u = own || r?.webhook ? hookUrl(env, own || r.webhook) : null;
    if (u) {
      // Discord reads "content" and Slack reads "text". Discord takes 2000 characters at most.
      const text = `${cut(msg.title, 120)}\n\n${cut(msg.body, 1600)}\n\n${msg.link}`;
      const res = await fetch(u.href, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: text, text }), redirect: 'manual', signal: AbortSignal.timeout(8000) }).catch(() => null);
      sent.webhook = !!res?.ok;
    }
    if (r?.tg_chat && telegramOn(env)) sent.telegram = !!(await tg(env, 'sendMessage', { chat_id: r.tg_chat, text: `${cut(msg.title, 120)}\n\n${cut(msg.body, 3600)}\n\n${msg.link}`, disable_web_page_preview: true }));
    if (sent.telegram) await tgFiles(env, r.tg_chat, msg.body).catch(() => 0); // files the answer hands over follow it into the chat
  } catch (e) { console.error('delivery failed', e?.name, String(e?.message || '').slice(0, 200)); }
  return sent;
}

// What people write to the bot. "/start <code>" from the link on the inbox page joins that chat to the account.
// Zero Lux's own notices (the low-wallet alert) go to one chat, named by its id in ALERT_TELEGRAM_CHAT. Sending the bot
// /id shows a chat's id. The timer calls telegramReady so the bot is listening before anyone has connected an inbox.
export const alertChat = (env) => (telegramOn(env) && /^-?\d{4,20}$/.test(String(env.ALERT_TELEGRAM_CHAT || '')) ? String(env.ALERT_TELEGRAM_CHAT) : null);
export const telegramReady = (env) => bot(env);
export async function telegramAlert(env, text) { const chat = alertChat(env); return chat ? !!(await tg(env, 'sendMessage', { chat_id: chat, text, disable_web_page_preview: true })) : false; }

// `talk` is src/chat.js (handed in by the Worker, since that file reads from files that read this one): what a private
// chat may say to an agent. Without it the bot only connects and disconnects chats.
export async function telegramHook(request, env, ctx = null, talk = null) {
  if (!telegramOn(env) || request.headers.get('x-telegram-bot-api-secret-token') !== (await hookSecret(env))) return json({ error: 'not found' }, 404);
  const m = (await readJson(request, 60_000))?.message, chat = m?.chat?.id, text = String(m?.text || '').trim(), priv = m?.chat?.type === 'private';
  if (chat == null) return json({ ok: true });
  const say = (t) => tg(env, 'sendMessage', { chat_id: chat, text: t, disable_web_page_preview: true });
  const start = text.match(/^\/start(?:@\w+)?(?:\s+(\S+))?$/), code = /^[0-9a-f]{24}$/.test(start?.[1] || '') ? start[1] : null;
  if (code) {
    const since = new Date(Date.now() - LINK_MINUTES * 60_000).toISOString();
    const row = await env.DB.prepare('SELECT account, tg_code_agent FROM routes WHERE tg_code = ? AND tg_code_at > ?').bind(code, since).first();
    if (!row) await say('That link has expired. Go back to the page it came from and press the button again.');
    else if (row.tg_code_agent == null) {
      await env.DB.prepare('UPDATE routes SET tg_chat = ?, tg_code = NULL, updated_at = ? WHERE account = ? AND tg_code = ?').bind(String(chat), now(), row.account, code).run();
      await say('Connected. Results from your Zero Lux standing orders and long jobs will arrive here. Send /stop to disconnect.');
    } else if (!priv || !talk) await say('Talking to an agent works in a private chat with this bot, not in a group. Open the link from a private chat.');
    else {
      // A link made on an agent's page: this chat may spend that credit on runs, and no other credit.
      await env.DB.prepare('UPDATE routes SET tg_spend = 0, tg_agent = NULL, tg_last = NULL WHERE tg_chat = ? AND account != ?').bind(String(chat), row.account).run();
      await env.DB.prepare('UPDATE routes SET tg_chat = ?, tg_spend = 1, tg_code = NULL, tg_code_agent = NULL, updated_at = ? WHERE account = ? AND tg_code = ?').bind(String(chat), now(), row.account, code).run();
      await talk.chatChoose(env, chat, row.account, row.tg_code_agent);
    }
  } else if (/^\/stop(@\w+)?$/.test(text)) {
    await env.DB.prepare('UPDATE routes SET tg_chat = NULL, tg_spend = 0, tg_agent = NULL, tg_last = NULL, updated_at = ? WHERE tg_chat = ?').bind(now(), String(chat)).run();
    await say('Disconnected. Nothing more will be sent here, and this chat can no longer spend your credit.');
  } else if (/^\/id(@\w+)?$/.test(text)) { await say(`This chat's id is ${chat}`);
  } else if (priv && talk) await talk.chatUpdate(env, ctx, m).catch((e) => console.error('telegram chat failed', e?.name, String(e?.message || '').slice(0, 200)));
  else if (start) await say('To connect this chat, open zerolux.fun/inbox and press Connect Telegram.');
  return json({ ok: true });
}
