// The status page's data. GET /api/status says whether each part is working right now, how the five-minute check
// has gone on each of the last 90 days, and lists the latest payments. Everything in it is already public: payments
// are on chain and every paid run has a public receipt. It never includes what a customer asked or what an agent
// answered. Who paid is labelled wherever it can be told, so Zero Lux's own test payments and free samples are
// never shown as customers.
import { reader, EXPLORER } from './chain.js';
import { json } from './line.js';
import { cardOn, cardPayer } from './credits.js';

const CHECK_MIN = 5; // the scheduled check runs this often (wrangler.jsonc)
const KEEP_DAYS = 90;
const FRESH_MS = 10_000; // one answer serves every visitor for ten seconds
const CHAIN_MS = 60_000; // the chain is asked at most once a minute
const SLOW_RUN_S = 15 * 60, SLOW_BILL_S = 60 * 60, LATE_CHECK_S = (2 * CHECK_MIN + 1) * 60;
const PAID = "('ran', 'billed', 'unpaid')";
const SOLD = "('ran', 'billed', 'unpaid', 'refunding', 'refunded', 'forfeit', 'failed')";
const SHOWN = "('paid', 'running', 'ran', 'billed', 'unpaid', 'refunding', 'refunded', 'forfeit', 'failed')";
const SAMPLE = "(SELECT 1 FROM credit_events e WHERE e.id = 'run:' || r.id AND e.meta LIKE '%\"sample\":1%')";

const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const iso = (ms) => new Date(ms).toISOString();
const age = (t, now) => (t ? Math.max(0, Math.round((now - Date.parse(t)) / 1000)) : null);
const within = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('slow')), ms))]);

let CHAIN = { at: 0, v: null }, ANSWER = { at: 0, v: null };

// The newest block, as the chain itself reports it. One plain read, kept for a minute.
async function chain(env, fresh) {
  if (!fresh && CHAIN.v && Date.now() - CHAIN.at < CHAIN_MS) return CHAIN.v;
  const t = Date.now();
  let v;
  try {
    const b = await within(reader(env).getBlock(), 5000);
    v = { ok: true, block: Number(b.number), block_at: iso(Number(b.timestamp) * 1000), ms: Date.now() - t };
  } catch { v = { ok: false }; }
  CHAIN = { at: Date.now(), v };
  return v;
}

// The scheduled check, every five minutes: it writes to the database and reads the chain, and counts the day's
// checks that got an answer from both. Those counts are the uptime record; nothing is kept past 90 days.
export async function beat(env) {
  const now = Date.now(), d = day(now), c = await chain(env, true);
  const bump = (k) => env.DB.prepare("INSERT INTO settings (k, v) VALUES (?, '1') ON CONFLICT (k) DO UPDATE SET v = CAST(v AS INTEGER) + 1").bind(k);
  await env.DB.batch([
    bump('beat:d:' + d), ...(c.ok ? [bump('beat:c:' + d)] : []),
    env.DB.prepare("INSERT OR IGNORE INTO settings (k, v) VALUES ('beat:first', ?)").bind(iso(now)),
    env.DB.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES ('beat:last', ?)").bind(iso(now)),
    env.DB.prepare("DELETE FROM settings WHERE (k LIKE 'beat:d:%' AND k < ?) OR (k LIKE 'beat:c:%' AND k < ?)").bind('beat:d:' + day(now - KEEP_DAYS * 86_400_000), 'beat:c:' + day(now - KEEP_DAYS * 86_400_000)),
  ]);
  return c;
}

// One entry per day for the last 90, oldest first. `up` is the share of that day's five-minute checks that reached
// both the database and the chain; null on a day before the record began.
export function uptimeDays(beats, now) {
  const first = beats.get('beat:first') ? Date.parse(beats.get('beat:first')) : null;
  return Array.from({ length: KEEP_DAYS }, (_, i) => {
    const d = day(now - (KEEP_DAYS - 1 - i) * 86_400_000), start = Date.parse(d + 'T00:00:00Z'), end = Math.min(start + 86_400_000, now);
    if (first == null || end <= first) return { day: d, up: null, checks: 0, expected: 0 };
    const expected = Math.max(1, Math.floor((end - Math.max(start, first)) / (CHECK_MIN * 60_000)));
    const ok = Math.min(expected, Number(beats.get('beat:c:' + d) || 0));
    return { day: d, up: Math.round((ok / expected) * 1000) / 10, checks: ok, expected };
  });
}

async function build(env) {
  const now = Date.now(), all = (sql, ...a) => env.DB.prepare(sql).bind(...a).all().then((r) => r.results);
  const d30 = iso(now - 30 * 86_400_000), d1 = iso(now - 86_400_000);
  let db = true, q;
  const c = await chain(env);
  try {
    q = await Promise.all([
      all(`SELECT r.id, r.agent_id, a.name, a.owner, r.payer, r.paid, r.status, r.created_at, r.pay_tx, r.parent, ${SAMPLE} AS sample FROM runs r JOIN agents a ON a.id = r.agent_id WHERE r.status IN ${SHOWN} ORDER BY r.created_at DESC LIMIT 60`),
      all("SELECT t.run, t.agent_id, a.name, t.tool, t.host, t.pay_to, t.amount, t.status, t.tx, t.at FROM tool_payments t JOIN agents a ON a.id = t.agent_id WHERE t.status IN ('delivered', 'not delivered') ORDER BY t.id DESC LIMIT 20"),
      all(`SELECT payer, agent_id, sample, sub, COUNT(*) AS n, SUM(paid) AS paid, SUM(created_at >= ?1) AS n24, SUM(CASE WHEN created_at >= ?1 THEN paid ELSE 0 END) AS paid24 FROM (SELECT r.payer, r.agent_id, r.paid, r.created_at, r.parent IS NOT NULL AS sub, COALESCE(${SAMPLE}, 0) AS sample FROM runs r WHERE r.status IN ${PAID}) GROUP BY payer, agent_id, sample, sub`, d1),
      all(`SELECT status, COUNT(*) AS n FROM runs WHERE status IN ${SOLD} AND created_at >= ? GROUP BY status`, d30),
      all(`SELECT CAST(ROUND((julianday(finished_at) - julianday(created_at)) * 86400) AS INTEGER) AS s FROM runs WHERE status IN ${PAID} AND finished_at IS NOT NULL AND created_at >= ? ORDER BY s LIMIT 5000`, d30),
      all(`SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n, SUM(paid) AS paid FROM runs WHERE status IN ${PAID} AND created_at >= ? GROUP BY day`, day(now - 29 * 86_400_000)),
      all("SELECT COUNT(*) AS n, MIN(COALESCE(paid_at, created_at)) AS oldest FROM runs WHERE status IN ('paid', 'running')"),
      all("SELECT COUNT(*) AS n, MIN(finished_at) AS oldest FROM runs WHERE status IN ('ran', 'refunding')"),
      all('SELECT id, owner, wallet FROM agents'),
      all("SELECT k, v FROM settings WHERE k LIKE 'beat:%'"),
    ]);
  } catch (e) { console.error('status read failed', e?.name); db = false; }
  const [runs, tools, groups, outcomes, times, daily, work, bill, agents, beatRows] = q || [[], [], [], [], [], [], [{}], [{}], [], []];

  // Who a payer is, where that can be told.
  const house = String(env.HOUSE_PAYERS || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
  let card = null; try { card = cardOn(env) ? cardPayer(env).address.toLowerCase() : null; } catch {}
  const byWallet = new Map(agents.map((a) => [String(a.wallet).toLowerCase(), a])), ownerOf = new Map(agents.map((a) => [a.id, String(a.owner).toLowerCase()]));
  const names = new Map(runs.map((r) => [r.agent_id, r.name]));
  const kind = (payer, agentId, sample, sub) => {
    const p = String(payer).toLowerCase(), a = byWallet.get(p);
    return sample ? 'sample' : a || sub ? 'agent' : p === card ? 'card' : house.includes(p) ? 'zerolux' : p === ownerOf.get(agentId) ? 'owner' : 'customer';
  };

  const by = {}; let n = 0, paid = 0n, n24 = 0, paid24 = 0n; const payers = new Set();
  for (const g of groups) {
    const k = kind(g.payer, g.agent_id, g.sample, g.sub), b = (by[k] ||= { payments: 0, paid: 0n });
    b.payments += g.n; b.paid += BigInt(g.paid || 0); n += g.n; paid += BigInt(g.paid || 0); n24 += g.n24 || 0; paid24 += BigInt(g.paid24 || 0);
    if (k === 'customer' || k === 'card' || k === 'agent') payers.add(String(g.payer).toLowerCase());
  }
  const count = (...s) => outcomes.filter((o) => s.includes(o.status)).reduce((t, o) => t + o.n, 0);
  const at = (f) => (times.length ? times[Math.min(times.length - 1, Math.floor(times.length * f))].s : null);
  const byDay = new Map(daily.map((x) => [x.day, x]));

  const outcome = (s) => (['paid', 'running'].includes(s) ? 'working' : ['refunding', 'refunded'].includes(s) ? 'refunded' : ['forfeit', 'failed'].includes(s) ? 'kept' : 'delivered');
  const feed = [
    ...runs.map((r) => {
      const k = kind(r.payer, r.agent_id, r.sample, !!r.parent), from = byWallet.get(String(r.payer).toLowerCase());
      return { type: 'run', run: r.id, at: r.created_at, agent_id: r.agent_id, agent: r.name, payer: r.payer, kind: k, ...(k === 'agent' && from ? { payer_agent_id: from.id } : {}),
        paid: String(r.paid), outcome: outcome(r.status), payment_tx: r.pay_tx || null, has_receipt: !['paid', 'running', 'forfeit', 'failed'].includes(r.status) };
    }),
    // What agents paid to outside paid tools during a run (x402). The money left Zero Lux for another seller.
    ...tools.map((t) => ({ type: 'tool', run: t.run, at: t.at, agent_id: t.agent_id, agent: t.name, tool: t.tool, host: t.host, pay_to: t.pay_to, kind: 'tool',
      paid: String(t.amount), outcome: t.status === 'delivered' ? 'delivered' : 'kept', payment_tx: t.tx || null, has_receipt: true })),
  ].sort((x, y) => (x.at < y.at ? 1 : -1)).slice(0, 60);

  const beats = new Map(beatRows.map((x) => [x.k, x.v])), days = uptimeDays(beats, now), kept = days.filter((x) => x.up != null);
  const span = (list) => { const e = list.reduce((t, x) => t + x.expected, 0); return e ? Math.round((list.reduce((t, x) => t + x.checks, 0) / e) * 10000) / 100 : null; };
  const lastBeat = age(beats.get('beat:last'), now), workAge = age(work[0]?.oldest, now), billAge = age(bill[0]?.oldest, now);
  const mins = (s) => (s < 90 ? s + ' s' : s < 5400 ? Math.round(s / 60) + ' min' : Math.round(s / 3600) + ' h');
  const checks = [
    { id: 'site', name: 'Site and API', state: 'ok', detail: 'Answering.' },
    { id: 'database', name: 'Database', state: db ? 'ok' : 'down', detail: db ? 'Answering.' : 'Not answering.' },
    { id: 'chain', name: 'Robinhood Chain', state: c.ok ? 'ok' : 'down', detail: c.ok ? `Block ${c.block.toLocaleString('en-US')}, read in ${c.ms} ms.` : 'Our connection to the chain is not answering.', ...(c.ok ? { block: c.block, block_at: c.block_at } : {}) },
    { id: 'runs', name: 'Paid runs', state: !db ? 'unknown' : workAge != null && workAge > SLOW_RUN_S ? 'degraded' : 'ok',
      detail: !db ? 'Not known.' : !work[0]?.n ? 'Nothing waiting.' : `${work[0].n} in progress, the oldest for ${mins(workAge)}.`, waiting: work[0]?.n || 0 },
    { id: 'billing', name: 'Billing and refunds', state: !db ? 'unknown' : billAge != null && billAge > SLOW_BILL_S ? 'degraded' : 'ok',
      detail: !db ? 'Not known.' : !bill[0]?.n ? 'Nothing waiting.' : `${bill[0].n} waiting to settle on chain, the oldest for ${mins(billAge)}.`, waiting: bill[0]?.n || 0 },
    { id: 'check', name: 'Five-minute check', state: lastBeat == null ? 'unknown' : lastBeat > LATE_CHECK_S ? 'degraded' : 'ok',
      detail: lastBeat == null ? 'No check recorded yet.' : `Last ran ${mins(lastBeat)} ago.`, last_at: beats.get('beat:last') || null },
  ];
  const state = checks.some((x) => x.state === 'down') ? 'down' : checks.some((x) => x.state === 'degraded') ? 'degraded' : 'ok';
  return {
    state, at: iso(now), checks,
    uptime: { since: beats.get('beat:first') || null, last_30_days: span(kept.slice(-30)), last_90_days: span(kept), days,
      note: `A check runs every ${CHECK_MIN} minutes. It counts as up when it wrote to the database and read the chain. Days before the record began have no figure.` },
    totals: { payments: n, paid: String(paid), payments_24h: n24, paid_24h: String(paid24), payers: payers.size, agents: agents.length,
      by_payer: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, { payments: v.payments, paid: String(v.paid) }])) },
    last_30_days: { delivered: count('ran', 'billed', 'unpaid'), refunded: count('refunding', 'refunded'), kept: count('forfeit', 'failed'), median_seconds: at(0.5), p90_seconds: at(0.9),
      daily: Array.from({ length: 30 }, (_, i) => { const d = day(now - (29 - i) * 86_400_000); return { day: d, payments: byDay.get(d)?.n || 0, paid: String(byDay.get(d)?.paid || 0) }; }) },
    feed, explorer: EXPLORER,
    note: 'Amounts are USDG units (six decimals). `kind` says who paid: customer, card (a card customer, paid through Zero Lux\'s card wallet), agent (another agent hiring this one), owner (the agent\'s own owner), zerolux (a Zero Lux test wallet), sample (a free sample), tool (an agent paying an outside paid tool). `totals` and `last_30_days` count delivered runs only; `payers` counts distinct outside payers, and every card customer pays through one wallet, so they count as one. `outcome`: working, delivered, refunded, or kept (paid, nothing delivered, the payment stayed).',
  };
}

export async function status(env) {
  if (!ANSWER.v || Date.now() - ANSWER.at > FRESH_MS) ANSWER = { at: Date.now(), v: await build(env) };
  return json(ANSWER.v, 200, { 'cache-control': 'public, max-age=10' });
}
export const _reset = () => { CHAIN = { at: 0, v: null }; ANSWER = { at: 0, v: null }; };
