// Read side: the floor (every agent with its on-chain record), one agent,
// the ERC-8004 card, and what a browser wallet needs to act on a wallet.
import { JOB_STEPS, MAX_JOBS, JOB_KEEP_DAYS } from './jobs.js';
import { keccak256 as _k, concat as _c, getAddress, toFunctionSelector } from 'viem';
import { reader, walletAbi, wallet3Abi, usdgAbi, registryAbi, factoryOf, operatorAddress, USDG, CHAIN_ID, EXPLORER, IDENTITY } from './chain.js';
import { lessonsOf } from './learn.js';
import { ownSkills } from './ownskills.js';
import { LIB_DOCS, LIB_DOC_CHARS, LIB_CHARS } from './library.js';
import { trailOf } from './trail.js';
import { scoreOf, scoresFor } from './tests.js';
import { json, MODELS, TOOLS, TOOL_FLOOR, MAX_PRICE, maxPrice, modelsFor, newAgentVersion } from './line.js';
import { RATES, NETWORK_COST, networkCost, RECEIPT_FORMULA, RUN_SPEC, budgetFor } from './run.js';
import { telegramOn } from './deliver.js';
import { copyOff } from './templates-api.js';
import { readFrom, TEMPLATES } from './templates.js';
import { fileRoom, MAX_FILES, TEXT_CHARS, IMAGE_ROOM, FILE_KEEP_DAYS } from './files.js';
import { AUDIO_BYTES, AUDIO_SECONDS, AUDIO_FORMATS, HEAR_RATE } from './heartext.js';
import { storedHash } from './revise.js';
import { publicConnections } from './connect.js';
import { publicPaid, paidBy } from './paytools.js';
import { luxConfig, wholeTokens } from './burn.js';
import { lockConfig } from './lock.js';
import { cardConfig, cardOn, cardPayer } from './credits.js';
import { tempoConfig } from './tempo.js';
import { profiles, photoPath } from './profile-api.js';
import { samplesFor } from './samples.js';
import { WATCH_COINS } from './tools.js';
import { WATCH_STOCKS } from './stocks.js';
import { ratings, latestReviews } from './reviews.js';
import { verifiedOnly, receiptTap } from './tap-api.js';
import { takeRateBps, takePart, takeCharged, takeFrom } from './take.js';
import { FEE as LIMIT_STOCKS, MAX_TIMES, DAYS_ONE, DAYS_MANY } from './limit.js';

const address = (a) => String(a.wallet).toLowerCase();
const FRESH_MS = 60_000; // chain figures are re-read at most once a minute per agent

// One multicall for up to 40 wallets; everything a page shows about money.
async function refresh(env, rows) {
  const stale = rows.filter((a) => !a.stats_at || Date.now() - Date.parse(a.stats_at) > FRESH_MS).slice(0, 40);
  if (!stale.length) return;
  const c = reader(env);
  // A version 3 wallet keeps more books of its own: who paid it from outside, what it gave back, and who meters it.
  const V3_BOOKS = ['externalIncome', 'insiderIncome', 'payerCount', 'topPayerPaid', 'totalRefunded', 'customOperator', 'operator', 'payableCount', 'markupBps'];
  const width = (a) => 10 + (a.v >= 3 ? V3_BOOKS.length : 0);
  const calls = stale.flatMap((a) => {
    const address = getAddress(a.wallet);
    return [
      { address, abi: walletAbi, functionName: 'income' },
      { address, abi: walletAbi, functionName: 'totalCharged' },
      { address, abi: walletAbi, functionName: 'owner' },
      { address, abi: walletAbi, functionName: 'paused' },
      { address, abi: walletAbi, functionName: 'lien' },
      { address, abi: walletAbi, functionName: 'lienUnpaid' },
      { address, abi: walletAbi, functionName: 'withdrawable' },
      { address, abi: walletAbi, functionName: 'unsettled' },
      { address: USDG, abi: usdgAbi, functionName: 'balanceOf', args: [address] },
      // the payment wallet the identity registry holds for this agent, if it has an identity
      { address: IDENTITY, abi: registryAbi, functionName: 'getAgentWallet', args: [BigInt(a.identity_id || 0)] },
      ...(a.v >= 3 ? V3_BOOKS.map((functionName) => ({ address, abi: functionName === 'markupBps' ? walletAbi : wallet3Abi, functionName })) : []),
    ];
  });
  let out;
  try { out = await c.multicall({ contracts: calls, allowFailure: true }); } catch { return; }
  const at = new Date().toISOString();
  const writes = [], fresh = [];
  const lists = []; // version 3 wallets whose owner lets their runs pay other agents: the list is read below
  let at0 = 0;
  stale.forEach((a) => {
    const r = out.slice(at0, at0 + width(a)); at0 += width(a);
    if (r.slice(0, 9).some((x) => x.status !== 'success')) return;
    const [income, charged, owner, paused, lien, lienUnpaid, withdrawable, unsettled, balance] = r.map((x) => x.result);
    const named = r[9].status === 'success' && !!a.identity_id && String(r[9].result).toLowerCase() === address(a);
    const stats = {
      income: income.toString(), charged: charged.toString(), profit: (income - charged).toString(), balance: balance.toString(),
      withdrawable: withdrawable.toString(), unsettled: unsettled.toString(), paused, named,
      lien: /^0x0{40}$/i.test(lien[0]) ? null : { payee: lien[0], bps: lien[1], cap: lien[2].toString(), paid: lien[3].toString(), unpaid: lienUnpaid.toString() },
    };
    if (a.v >= 3 && r.slice(10).every((x) => x.status === 'success')) {
      const [externalIncome, insiderIncome, payerCount, topPayerPaid, totalRefunded, customOperator, operator, payableCount, markupBps] = r.slice(10).map((x) => x.result);
      stats.markupBps = Number(markupBps); // this wallet's own fee rate: lower than the standard one if it was built by a wallet with $LUX locked
      if (payableCount > 0n) lists.push({ a, stats, n: Number(payableCount > 12n ? 12n : payableCount) }); else stats.payable = [];
      // Counted by the wallet contract itself as payments arrive through `pay`, net of refunds. customOperator is null while the factory's meter runs the wallet.
      Object.assign(stats, { externalIncome: externalIncome.toString(), insiderIncome: insiderIncome.toString(), payerCount: Number(payerCount), topPayerPaid: topPayerPaid.toString(), totalRefunded: totalRefunded.toString(), customOperator: /^0x0{40}$/i.test(customOperator) ? null : customOperator, operator });
    }
    let was = {}; try { was = JSON.parse(a.stats || '{}').payable_seen || {}; } catch {}
    a.stats = JSON.stringify(stats); a.stats_at = at; a.owner = owner;
    fresh.push({ a, stats, owner, was });
  });
  // The wallets each of those may pay (at most 12 are read), in one more multicall, only when some wallet has a list.
  if (lists.length) {
    const got = await c.multicall({ contracts: lists.flatMap(({ a, n }) => Array.from({ length: n }, (_, i) => ({ address: getAddress(a.wallet), abi: wallet3Abi, functionName: 'payableAt', args: [BigInt(i)] }))), allowFailure: true }).catch(() => null);
    let k = 0;
    for (const l of lists) { const part = got ? got.slice(k, k + l.n) : []; k += l.n; l.stats.payable = part.filter((x) => x.status === 'success').map((x) => String(x.result).toLowerCase()); l.a.stats = JSON.stringify(l.stats); }
  }
  // When each wallet on a list was first seen on it. A run may only hire agents that had been on the list, and so in
  // the terms customers read, for a while before its payment came in (see mayHire in run.js); a wallet that has just
  // appeared starts its wait now, and a list that could not be read keeps no times at all.
  for (const f of fresh) if (Array.isArray(f.stats.payable)) { f.stats.payable_seen = Object.fromEntries(f.stats.payable.map((w) => [w, f.was[w] || at])); f.a.stats = JSON.stringify(f.stats); }
  for (const { a, owner } of fresh) writes.push(env.DB.prepare('UPDATE agents SET stats = ?, stats_at = ?, owner = ? WHERE id = ?').bind(a.stats, at, owner, a.id));
  if (writes.length) await env.DB.batch(writes);
}

// A version 3 agent whose wallet is metered by someone other than us cannot be hired here: it is shown as 'self-run', not 'live'.
export const selfRun = (env, a, stats) => a.v >= 3 && !!stats?.operator && String(stats.operator).toLowerCase() !== operatorAddress(env).toLowerCase();

// An agent's fee rate from the figures last read off its wallet, else the standard rate.
const feeOf = (env, stats) => { try { const m = (typeof stats === 'string' ? JSON.parse(stats || '{}') : stats || {}).markupBps; return Number.isInteger(m) && m >= 0 && m <= Number(env.MARKUP_BPS) ? m : Number(env.MARKUP_BPS); } catch { return Number(env.MARKUP_BPS); } };

function view(env, a, full) {
  const spec = JSON.parse(a.spec), stats = a.stats ? JSON.parse(a.stats) : null;
  if (a.status === 'live' && selfRun(env, a, stats)) a = { ...a, status: 'self-run' };
  const v = {
    id: a.id, name: a.name, tagline: a.profile?.tagline || spec.tagline, price: String(a.price), model: MODELS[spec.model]?.label, tools: spec.tools,
    wallet: a.wallet, owner: a.owner, status: a.status, identity: a.identity_id, created_at: a.created_at, version: a.v || 1,
    runs: a.runs ?? 0, stats, stats_at: a.stats_at, customers: a.customers || null,
    // How many versions this agent has had. Its owner can change what it does (src/revise.js); 1 means it is as built.
    revision: a.rev || 1,
    // How many outside tool servers its owner has connected (src/connect.js); the page for one agent lists them under `connections`.
    connected: (spec.connections || []).length,
    // The fee on top of each run's cost, in basis points, as this agent's wallet contract holds it; `fee_discount` when it is below the standard rate.
    fee_bps: feeOf(env, a.stats), fee_discount: feeOf(env, a.stats) < Number(env.MARKUP_BPS),
    // The share of each delivered run's price this agent pays Zero Lux, in basis points (src/take.js); 0 for an agent built before that fee began.
    price_fee_bps: takeRateBps(env, a, feeOf(env, a.stats)),
    // Agents hiring agents: who this one may pay during a run (its owner's on-chain list), whom it has paid and who has paid it (billed sub-runs only).
    can_hire: a.can_hire || [], can_hire_agents: a.can_hire_agents || [], hires: a.hires || [], hired_by: a.hired_by || [],
    // Featured: someone burned $LUX to put this agent at the top of the market until this time (see src/feature.js).
    featured_until: a.featured_until || null, featured: !!a.featured_until && Date.parse(a.featured_until) > Date.now(),
  };
  // The profile its owner set (src/profile-api.js): a picture, and links. `built_tagline` is the line it was built with.
  // What paying customers made of it (src/reviews.js), and whether a visitor can try it once for free right now (src/samples.js).
  v.rating = a.rating || { count: 0, average: null }; v.free_sample = !!a.sample?.available;
  // Files: about how many characters of attached text one run of this agent can read (src/files.js). A picture counts as IMAGE_ROOM.
  v.file_chars = RATES[spec.model] ? fileRoom(Number(budgetFor(a.v || 1, BigInt(a.price), BigInt(feeOf(env, a.stats)))) - networkCost(a.v || 1) - Number(takePart(BigInt(a.price), takeRateBps(env, a, feeOf(env, a.stats)), feeOf(env, a.stats))), RATES[spec.model].in) : 0;
  if (full) v.sample = a.sample ? { on: a.sample.on, per_day: a.sample.per_day, used_today: a.sample.used_today, funded: a.sample.funded } : null;
  v.photo = photoPath(a.id, a.profile); v.links = { x: a.profile?.x || null, site: a.profile?.site || null };
  if (a.lux_burned != null) v.lux_burned = a.lux_burned;
  if (full) v.built_tagline = spec.tagline || null;
  // Starting a new agent from this one (src/templates-api.js): whether its owner allows it, and what this one was started from.
  // Verified agents only (src/tap-api.js): its owner takes work only by a request a verified agent signed.
  if (full) v.verified_only = !!a.tap_only;
  if (full) { v.copyable = a.status === 'live' && !a.copy_off; v.copy_allowed = !a.copy_off; v.started_from = readFrom(spec.from); }
  // Each connection: its name, address, the fingerprint of its key if it has one (never the key), and the tools it gives the agent.
  if (full) v.connections = publicConnections(spec);
  // Paid tools (src/paytools.js): endpoints it may pay per call out of a run's budget, with the owner's ceiling for each.
  v.paid_tools_count = (spec.paid || []).length;
  if (full) v.paid_tools = publicPaid(spec);
  // Skills its owner gave it (src/skills.js): each one's name and when it is used; one agent's page also carries what each says.
  // Whether it keeps lessons from its own runs (src/learn.js); one agent's page also carries the lessons themselves.
  v.learns = !!spec.learn;
  // The harness: learning, and the code tool where the agent has something for code to read with and is priced to
  // afford it. `upgrade` says what its owner could still switch on (the page offers it in one click); `harness` that nothing is left.
  const canCode = !spec.tools.includes('run_code') && a.price >= 100_000 && spec.tools.some((t) => ['read_chain', 'market_data', 'fetch_url', 'web_search', 'calculate'].includes(t));
  const canBrowse = spec.tools.includes('fetch_url') && !spec.tools.includes('browse'); // a real browser it can also look with (src/browse.js)
  if (canCode || canBrowse || !spec.learn) v.upgrade = { code: canCode, browse: canBrowse, learn: !spec.learn, smart: spec.model !== 'fast' };
  else v.harness = true;
  // Its library (src/library.js): the documents it answers from, by name, size and fingerprint. Their text is never served.
  v.library = (spec.library || []).map((d) => ({ name: d.name, chars: d.chars, passages: d.passages, sha256: d.sha256 }));
  v.skills = (spec.skills || []).map((k) => ({ name: k.name, description: k.description, ...(full ? { body: k.body } : {}) }));
  if (full) Object.assign(v, { job: spec.job, instructions: spec.instructions, input_hint: spec.input_hint, model_key: spec.model, create_tx: a.create_tx,
    // `spec_hash` is the fingerprint of the version that is live now; `built_spec_hash` the one the factory contract recorded when the agent was made.
    spec_hash: storedHash(a.spec), built_spec_hash: a.spec_hash, revised_at: a.revised_at || null, revisions: `/api/agents/${a.id}/revisions` });
  return v;
}

// Who has paid each agent. An owner can pay their own agent to make its income look bigger, so the books say how
// much came from the owner, from whoever holds a pledge, and from Zero Lux's own test wallets, and how concentrated the rest is.
const PAID = "('ran', 'billed', 'unpaid')";
async function customers(env, rows) {
  const house = String(env.HOUSE_PAYERS || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
  const paid = (await env.DB.prepare(`SELECT agent_id, payer, SUM(paid) AS total, COUNT(*) AS n FROM runs WHERE status IN ${PAID} GROUP BY agent_id, payer`).all()).results;
  for (const a of rows) {
    const mine = paid.filter((p) => p.agent_id === a.id);
    const stats = a.stats ? JSON.parse(a.stats) : null;
    const inside = new Set([String(a.owner).toLowerCase(), String(stats?.lien?.payee || '').toLowerCase(), ...house]);
    const all = mine.reduce((n, p) => n + p.total, 0);
    const own = mine.filter((p) => inside.has(String(p.payer).toLowerCase())).reduce((n, p) => n + p.total, 0);
    const outside = mine.filter((p) => !inside.has(String(p.payer).toLowerCase())).sort((x, y) => y.total - x.total);
    const ext = all - own;
    a.customers = {
      payers: mine.length, outside_payers: outside.length, paid: String(all), from_insiders: String(own), from_outside: String(ext),
      top_outside_share: ext ? Math.round((outside[0].total / ext) * 100) : null,
      top5_outside_share: ext ? Math.round((outside.slice(0, 5).reduce((n, p) => n + p.total, 0) / ext) * 100) : null,
    };
  }
}

// Who hires whom. `hires` and `hired_by` count billed sub-runs only: work that was delivered and charged on chain.
// `can_hire` turns the wallets on an agent's on-chain list into agent numbers (wallets that are not agents here are left out).
let PAIRS = { at: 0, rows: [] }; // who has paid whom, re-counted at most once a minute like the chain figures
async function relations(env, rows) {
  if (Date.now() - PAIRS.at > FRESH_MS) PAIRS = { at: Date.now(), rows: (await env.DB.prepare("SELECT p.agent_id AS boss, s.agent_id AS worker, COUNT(*) AS runs, SUM(s.paid) AS paid FROM runs s JOIN runs p ON p.id = s.parent WHERE s.status = 'billed' GROUP BY p.agent_id, s.agent_id").all()).results };
  const pairs = PAIRS.rows;
  const lists = new Map(rows.map((a) => { try { return [a.id, JSON.parse(a.stats || '{}').payable || []]; } catch { return [a.id, []]; } }));
  const wanted = [...new Set([...lists.values()].flat())];
  const byWallet = new Map(rows.map((a) => [address(a), a]));
  const missing = wanted.filter((w) => !byWallet.has(w)).slice(0, 40);
  if (missing.length) for (const x of (await env.DB.prepare(`SELECT id, wallet, name, price, v, status FROM agents WHERE lower(wallet) IN (${missing.map(() => '?').join(',')})`).bind(...missing).all()).results) byWallet.set(address(x), x);
  for (const a of rows) {
    a.hires = pairs.filter((p) => p.boss === a.id).map((p) => ({ agent_id: p.worker, runs: p.runs, paid: String(p.paid) }));
    a.hired_by = pairs.filter((p) => p.worker === a.id).map((p) => ({ agent_id: p.boss, runs: p.runs, paid: String(p.paid) }));
    const listed = lists.get(a.id).map((w) => byWallet.get(w)).filter(Boolean);
    a.can_hire = listed.map((x) => x.id);
    // The same list with what a customer needs to see before paying: during a run this agent may pay these agents.
    a.can_hire_agents = listed.map((x) => ({ agent_id: x.id, name: x.name, price: String(x.price), wallet: x.wallet }));
  }
}

const RECEIPT_COLS = 'r.id, r.agent_id, r.payer, r.paid, r.cost, r.status, r.pay_tx, r.charge_tx, r.attempts, r.tokens_in, r.tokens_out, r.input_hash, r.output_hash, r.created_at, r.finished_at, r.steps, r.thought, r.form, r.receipt_hash, r.model_id, r.refund_tx, r.refunded, r.parent, r.sub_paid, r.tap, r.take, r.follows, a.created_at AS agent_made, a.name, a.wallet, ' + RUN_SPEC + ' AS spec, COALESCE(r.rev, 1) AS rev, a.v, a.stats';
const SHOWN = "('ran', 'billed', 'unpaid', 'refunding', 'refunded')";

// GET /api/runs/{id}: the public receipt for one paid run. Anyone can recompute the charge from it.
// A version 3 run also shows the fingerprint its charge or refund carried on chain, and a refunded run shows what went back.
// A run that hired other agents lists each of those sub-runs as a receipt of its own; a sub-run names the run that paid for it.
export async function getRun(env, id) {
  if (!/^0x[0-9a-f]{64}$/i.test(id)) return null;
  const r = await env.DB.prepare(`SELECT ${RECEIPT_COLS} FROM runs r JOIN agents a ON a.id = r.agent_id WHERE r.id = ? AND r.status IN ${SHOWN}`).bind(id.toLowerCase()).first();
  if (!r) return null;
  const out = receiptOf(env, r);
  if (r.follows) out.follows = r.follows; // the run this one was a follow-up to (src/follow.js)
  // What this run paid to paid tools (src/paytools.js). Each amount is part of `cost`: it was paid out by Zero Lux and charged to the agent's wallet with the run.
  const tools = await paidBy(env, r.id);
  if (tools.length) { out.paid_to_tools = String(tools.reduce((n, t) => n + Number(t.amount), 0)); out.tool_payments = tools; }
  if (r.v >= 3 && !r.parent) {
    const subs = (await env.DB.prepare(`SELECT ${RECEIPT_COLS} FROM runs r JOIN agents a ON a.id = r.agent_id WHERE r.parent = ? AND r.status IN ${SHOWN} ORDER BY r.created_at`).bind(r.id).all()).results;
    out.sub_runs = subs.map((x) => receiptOf(env, x));
  }
  return out;
}

// A run in flight, for whoever paid for it (they hold the payer and the nonce the payment was signed with, which
// together name the run): what the agent has done so far and what it is doing now. Tool names only, never the text.
export async function progressOf(env, from, nonce) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(from)) || !/^0x[0-9a-fA-F]{64}$/.test(String(nonce))) return null;
  const id = _k(_c([from, nonce])).toLowerCase();
  const r = await env.DB.prepare('SELECT id, status, steps, phase, thought, started_at, created_at, finished_at FROM runs WHERE id = ?').bind(id).first().catch(() => null);
  if (!r) return { run: id, state: 'waiting', steps: [], now: 'Waiting for the payment to land' };
  const done = ['ran', 'billed', 'unpaid'].includes(r.status), failed = ['refunding', 'refunded', 'failed'].includes(r.status);
  const t = trailOf({ steps: r.steps, thought: r.thought, created_at: r.created_at, finished_at: r.finished_at });
  const since = Date.parse(r.started_at || r.created_at), seconds = Number.isFinite(since) ? Math.max(0, Math.round(((done || failed ? Date.parse(r.finished_at) || Date.now() : Date.now()) - since) / 1000)) : null;
  return { run: id, state: done ? 'done' : failed ? 'stopped' : 'working', steps: t ? t.steps : [], now: done ? 'Done' : failed ? 'Stopped' : r.status === 'running' ? r.phase || 'Working' : 'Starting', seconds };
}

function receiptOf(env, r) {
  const spec = JSON.parse(r.spec), model = spec.model in RATES ? spec.model : 'fast', markup = feeOf(env, r.stats);
  const fee = r.cost == null ? null : Math.floor((r.cost * markup) / 1e4);
  return {
    run: r.id, status: r.status, // `revision` is the version of the agent this run worked under and `spec_hash` that version's fingerprint (GET /api/agents/{id}/revisions lists them all).
    agent: { id: r.agent_id, name: r.name, wallet: r.wallet, spec_hash: storedHash(r.spec), revision: r.rev },
    payer: r.payer, paid: String(r.paid), payment_tx: r.pay_tx, charge_tx: r.charge_tx, created_at: r.created_at, finished_at: r.finished_at,
    // How the answer was made, in plain words: tools used, in order, and how long it took (src/trail.js). No customer text.
    ...(trailOf(r) ? { work: trailOf(r) } : {}),
    model: r.model_id || MODELS[model].id, attempts: r.attempts, tokens_in: r.tokens_in, tokens_out: r.tokens_out, rates: RATES[model],
    // cost = what the model calls cost (never less than tokens x rates) + the network charge; the wallet is charged cost + fee.
    network_cost: String(networkCost(r.v)), cost: r.cost == null ? null : String(r.cost), markup_bps: markup, fee: fee == null ? null : String(fee),
    charged_to_wallet: fee == null ? null : String(r.cost + fee), input_hash: r.input_hash, output_hash: r.output_hash,
    // The fee on the price (agents built on or after the day in `price_fee.from` of GET /api/config): `price_fee` is what
    // the wallet was charged for it, already inside charged_to_wallet. Its part of `cost` is cost_for_price_fee.
    ...(r.take > 0 && r.cost != null && r.status !== 'refunded' ? { price_fee_bps: takeRateBps(env, { created_at: r.agent_made }, markup), price_fee: String(takeCharged(r.take, markup)), cost_for_price_fee: String(r.take) } : {}),
    // Present only when the request that paid for the run was signed by a verified agent (src/tap-api.js).
    ...(receiptTap(r.tap) ? { verified_agent: receiptTap(r.tap) } : {}),
    note: 'Amounts are USDG units (six decimals). Hashes are SHA-256 of the exact input and output text; the input hash is fixed when the payment is first presented. Runs made before receipts existed have no token counts or hashes.',
    ...(r.v >= 3 ? {
      wallet_version: r.v, payment_form: r.form === 'receive' ? 'ReceiveWithAuthorization' : 'TransferWithAuthorization',
      // The wallet contract publishes this value as `receipt` in the Charged event of the charge (or refund) transaction.
      receipt_hash: r.receipt_hash, receipt_formula: RECEIPT_FORMULA,
      receipt_fields: r.receipt_hash ? [r.id, r.model_id, r.tokens_in, r.tokens_out, r.cost ?? 0, r.input_hash ?? '', r.output_hash ?? ''].join('|') : null, // built from what was stored when the fingerprint was sealed
      // A refund: the run was charged what its attempts cost plus the network charge; `cost` and `fee` went to the treasury and `refunded` went back to the payer (or, if USDG would not deliver it, is parked in the wallet contract for the payer to claim with claimParked).
      refund_tx: r.refund_tx, refunded: r.refunded == null ? null : String(r.refunded),
      // What this run paid other agents and did not get back. It is charged to the wallet on chain as it is paid (no fee on top) and is not part of `cost`.
      paid_to_agents: String(r.sub_paid || 0),
      // On a sub-run: the run that paid for it. Its payer is the hiring agent's wallet and the payment came through that wallet's payAgent.
      ...(r.parent ? { parent: r.parent, payment_form: 'payAgent' } : {}),
    } : {}),
  };
}

const WITH_RUNS = "SELECT a.*, (SELECT COUNT(*) FROM runs r WHERE r.agent_id = a.id AND r.status IN ('ran', 'billed', 'unpaid')) AS runs FROM agents a";

// GET /api/agents
export async function listAgents(env) {
  const rows = (await env.DB.prepare(WITH_RUNS + ' ORDER BY a.id DESC LIMIT 200').all()).results;
  await refresh(env, rows);
  await customers(env, rows);
  await relations(env, rows);
  await profiles(env, rows); await ratings(env, rows); await samplesFor(env, rows);
  const scores = await scoresFor(env, rows); // each agent's count of its own tests passed (src/tests.js)
  const guards = new Set((await env.DB.prepare('SELECT address FROM guards').all().catch(() => ({ results: [] }))).results.map((g) => g.address));
  const all = rows.map((a) => ({ ...view(env, a, false), ...(scores.has(a.id) ? { test_score: scores.get(a.id) } : {}), ...(guards.has(String(a.owner).toLowerCase()) ? { guarded: true } : {}) }));
  // A retired agent (replaced by a newer one) leaves the floor, but what it earned still counts. So does one its owner now meters.
  const agents = all.filter((a) => a.status !== 'retired' && a.status !== 'self-run');
  const sum = (k) => all.reduce((n, a) => n + BigInt(a.stats?.[k] || 0), 0n).toString();
  return json({ agents, totals: { agents: agents.length, runs: all.reduce((n, a) => n + a.runs, 0), income: sum('income'), profit: sum('profit') } }, 200, { 'cache-control': 'private, max-age=20' });
}

// Every agent a wallet owns that is for sale, as the market shows them (a shop, src/shops.js).
export async function ownerAgents(env, owner) {
  const rows = (await env.DB.prepare(WITH_RUNS + ' WHERE lower(a.owner) = ? ORDER BY a.id DESC LIMIT 100').bind(String(owner).toLowerCase()).all()).results;
  if (!rows.length) return [];
  await refresh(env, rows); await customers(env, rows); await profiles(env, rows); await ratings(env, rows); await samplesFor(env, rows);
  return rows.map((a) => view(env, a, false)).filter((a) => a.status !== 'retired' && a.status !== 'self-run');
}

export const findAgent = (env, id) => /^\d{1,9}$/.test(id) ? env.DB.prepare(WITH_RUNS + ' WHERE a.id = ?').bind(Number(id)).first() : null;

// GET /api/agents/:id
export async function getAgent(env, a) {
  await refresh(env, [a]);
  await customers(env, [a]);
  await relations(env, [a]);
  await profiles(env, [a]); await ratings(env, [a]); await samplesFor(env, [a]);
  a.copy_off = await copyOff(env, a.id);
  a.tap_only = await verifiedOnly(env, a.id);
  // All the $LUX ever burned to feature this agent, in whole tokens. Amounts are kept in token units (18 decimals), as text.
  // (If the burns table is missing the agent's page must still load, so that reads as nothing burned.)
  const burns = (await env.DB.prepare('SELECT amount FROM burns WHERE agent_id = ?').bind(a.id).all().catch(() => ({ results: [] }))).results;
  a.lux_burned = wholeTokens(burns.reduce((n, b) => n + BigInt(b.amount), 0n));
  // When the live version was saved, for an agent that has been changed.
  if ((a.rev || 1) > 1) a.revised_at = (await env.DB.prepare('SELECT created_at FROM revisions WHERE agent_id = ? AND rev = ?').bind(a.id, a.rev).first().catch(() => null))?.created_at || null;
  const runs =(await env.DB.prepare("SELECT id, payer, paid, cost, status, pay_tx, charge_tx, created_at FROM runs WHERE agent_id = ? AND status IN ('ran', 'billed', 'unpaid') ORDER BY created_at DESC LIMIT 20").bind(a.id).all()).results;
  const lessons = (await lessonsOf(env, a.id)).map((l) => ({ id: l.id, text: l.text, run: l.run_id, at: l.created_at }));
  const quality = await scoreOf(env, a); // its own tests and their latest verdicts (src/tests.js)
  const wrote = JSON.parse(a.spec).learn ? (await ownSkills(env, a.id)).map((s) => ({ id: s.id, name: s.name, description: s.description, body: s.body, run: s.run_id, uses: s.uses, version: s.rev, at: s.created_at, updated: s.updated_at })) : [];
  // An owner that is a guard (src/guardwatch.js): the page then knows whose signature counts and where on-chain changes queue.
  const gd = await env.DB.prepare('SELECT address, controller FROM guards WHERE address = ?').bind(String(a.owner).toLowerCase()).first().catch(() => null);
  const guard = gd ? { guard: { address: getAddress(gd.address), controller: gd.controller ? getAddress(gd.controller) : null } } : {};
  return json({ agent: { ...view(env, a, true), ...guard, lessons, own_skills: wrote, tests: quality.tests, test_score: quality.score }, recent: runs, reviews: await latestReviews(env, a.id) }, 200, { 'cache-control': 'private, max-age=15' });
}

// GET /card/<specHash>.json: the ERC-8004 registration file an identity points at.
export async function card(env, hash) {
  const a = await env.DB.prepare('SELECT * FROM agents WHERE spec_hash = ?').bind(hash).first();
  if (!a) return json({ error: 'not found' }, 404);
  const spec = JSON.parse(a.spec);
  await profiles(env, [a]);
  return json({
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: spec.name,
    description: a.profile?.tagline || spec.tagline || spec.job,
    image: a.profile?.photo_hash ? 'https://zerolux.fun' + photoPath(a.id, a.profile) : 'https://zerolux.fun/media/lux-token-6.png',
    external_url: `https://zerolux.fun/a/${a.id}`,
    services: [
      { name: 'web', endpoint: `https://zerolux.fun/a/${a.id}` },
      // The layout other Robinhood Chain projects read to list an agent for hire: a price, the network and who is paid.
      { name: 'x402', endpoint: `https://zerolux.fun/a/${a.id}/run`, price: `${Number(a.price) / 1e6} USDG`, network: `eip155:${CHAIN_ID}`, payTo: a.wallet, docs: 'POST {"input": "..."} or GET ?input=...; https://zerolux.fun/skill.md' },
      { name: 'wallet', endpoint: `eip155:${CHAIN_ID}:${a.wallet}` },
      { name: 'MCP', endpoint: 'https://zerolux.fun/mcp', version: '2025-06-18' },
    ],
    x402Support: true,
    active: a.status === 'live' && !selfRun(env, a, a.stats ? JSON.parse(a.stats) : null),
    registrations: a.identity_id ? [{ agentId: Number(a.identity_id), agentRegistry: `eip155:${CHAIN_ID}:${IDENTITY}` }] : [],
    supportedTrust: ['reputation'],
    zerolux: { agent: a.id, wallet: a.wallet, factory: factoryOf(env, a), price: String(a.price), asset: USDG, specHash: a.spec_hash,
      // The owner can change what the agent does. `specHash` is as built; `liveSpecHash` is the version running now.
      revision: a.rev || 1, liveSpecHash: storedHash(a.spec), revisions: `https://zerolux.fun/api/agents/${a.id}/revisions` },
  }, 200, { 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' });
}

// GET /api/config: addresses and the function selectors a browser wallet needs.
export function config(env) {
  const sel = (sig) => toFunctionSelector(sig);
  const version = newAgentVersion(env);
  const lux = luxConfig(env);
  return json({
    // $LUX: burning `featureAmount` whole tokens (a transfer to `burnAddress` with the agent's number as one extra word of calldata) features an agent on the market for `featureDays` days.
    // `open` is false until the first block burns may come from has been set; the endpoint accepts nothing before then.
    lux: { address: lux.address, burnAddress: lux.burnAddress, featureAmount: lux.featureAmount, featureDays: lux.featureDays, open: lux.open },
    // `factory` is where new agents are made and `newAgentVersion` its wallet version; `factories` is every factory an agent here may have come from.
    chainId: CHAIN_ID, chainName: 'Robinhood Chain', explorer: EXPLORER, usdg: USDG, factory: factoryOf(env, { v: version }), newAgentVersion: version,
    factories: [env.FACTORY, env.FACTORY2, env.FACTORY3, env.FACTORY4].filter(Boolean), factoryByVersion: { 1: env.FACTORY || null, 2: env.FACTORY2 || null, 3: env.FACTORY3 || null, 4: env.FACTORY4 || null }, treasury: env.TREASURY,
    // Locking $LUX for a lower fee: the lock contract, and how much locked (for at least `minDays` more days) gives which fee rate to agents that wallet builds.
    lock: lockConfig(env),
    // Paying by card: whether it is on, and the amounts of credit sold (credit in USDG units, the charge in cents, fee included).
    card: cardConfig(env),
    tempo: tempoConfig(env),
    // Standing orders (src/subs.js): the coins a price watch can be set on, how many orders one credit account may run, and how long results are kept.
    orders: { coins: WATCH_COINS, stocks: WATCH_STOCKS, max: 10, keep_days: 30 },
    // Limit orders that fill themselves (src/limit.js): the contract they are written to, and what an order can be. null while they are off.
    limit_orders: env.ORDERS ? { contract: getAddress(env.ORDERS), stocks: Object.keys(LIMIT_STOCKS), max_times: MAX_TIMES, max_days: DAYS_ONE, max_days_repeating: DAYS_MANY, min_fill_usd: 5 } : null,
    jobs: { steps: JOB_STEPS, max: MAX_JOBS, keep_days: JOB_KEEP_DAYS },
    deliver: { webhook: true, telegram: telegramOn(env) },
    // Templates (src/templates.js): ready-made agents to start from, listed at /api/templates.
    templates: TEMPLATES.map((t) => t.key),
    library: { max_docs: LIB_DOCS, doc_chars: LIB_DOC_CHARS, total_chars: LIB_CHARS },
    files: { max: MAX_FILES, text_chars: TEXT_CHARS, picture_counts_as: IMAGE_ROOM, keep_days: FILE_KEEP_DAYS, audio: { formats: AUDIO_FORMATS, part_bytes: AUDIO_BYTES, hours: AUDIO_SECONDS / 3600, usd_per_hour: Math.ceil(HEAR_RATE * 3600 / 1e4) / 100 } },
    markupBps: Number(env.MARKUP_BPS),
    // The fee on the price: agents built on or after `from` pay `bps` of each delivered run's price (half their fee rate, so less for a wallet that locked $LUX). null when no agent pays one.
    price_fee: takeFrom(env) ? { from: takeFrom(env), bps: Math.floor(Number(env.MARKUP_BPS) / 2) } : null, identity: IDENTITY, models: modelsFor(version), tools: TOOLS, tool_floor: TOOL_FLOOR,
    // The dearest a run may be (USDG units): for the version new agents get, and for every wallet version.
    max_price: maxPrice(version), max_prices: MAX_PRICE,
    // What a run is charged: tokens in and out at these rates (USDG units, six decimals, per token), plus the network charge, plus the markup.
    // `networkCost` is the charge for the version new agents get; `networkCosts` lists it for every wallet version.
    rates: RATES, networkCost: networkCost(version), networkCosts: NETWORK_COST,
    selectors: {
      withdraw: sel('withdraw(address,address,uint256)'), setLimits: sel('setLimits(uint128,uint128)'), setPaused: sel('setPaused(bool)'),
      setLien: sel('setLien(address,uint16,uint128)'), settleLien: sel('settleLien()'), endLien: sel('endLien()'),
      setAgentWallet: sel('setAgentWallet(uint256,address,uint256,bytes)'), setPayable: sel('setPayable(address,bool)'),
    },
  }, 200, { 'cache-control': 'private, max-age=300' });
}

// GET /api/owners/{address}: one owner's agents and what they have sold, in one place. Everything here is already public
// (the books are on chain and every paid run has a public receipt); this only gathers it. It never includes what a
// customer asked or what an agent answered.
const SOLD = "('ran', 'billed', 'unpaid', 'refunding', 'refunded', 'forfeit', 'failed')";
export async function ownerBoard(env, who) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(who)) return json({ error: 'That is not a wallet address.' }, 400);
  const owner = who.toLowerCase(), day = (ms) => new Date(ms).toISOString().slice(0, 10);
  const days = Array.from({ length: 30 }, (_, i) => day(Date.now() - (29 - i) * 86_400_000));
  const rows = (await env.DB.prepare(WITH_RUNS + ' WHERE lower(a.owner) = ? ORDER BY a.id DESC LIMIT 100').bind(owner).all()).results;
  const zero = { agents: 0, runs: 0, income: '0', profit: '0', withdrawable: '0', customers: 0, paid_30d: '0', runs_30d: 0 };
  if (!rows.length) return json({ owner: getAddress(owner), agents: [], totals: zero, daily: days.map((d) => ({ day: d, runs: 0, paid: '0' })), customers: [], recent: [], outcomes: { delivered: 0, refunded: 0, kept: 0 } }, 200, { 'cache-control': 'private, max-age=15' });
  await refresh(env, rows); await customers(env, rows); await profiles(env, rows); await ratings(env, rows); await samplesFor(env, rows);
  const ids = rows.map((a) => a.id), marks = ids.map(() => '?').join(','), since = days[0] + 'T00:00:00';
  const all = (sql, ...more) => env.DB.prepare(sql).bind(...ids, ...more).all().then((r) => r.results);
  const [daily, payers, count, recent, outcomes] = await Promise.all([
    all(`SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS runs, SUM(paid) AS paid FROM runs WHERE agent_id IN (${marks}) AND status IN ${PAID} AND created_at >= ? GROUP BY day`, since),
    all(`SELECT payer, COUNT(*) AS runs, SUM(paid) AS paid, MAX(created_at) AS last, COUNT(DISTINCT agent_id) AS agents FROM runs WHERE agent_id IN (${marks}) AND status IN ${PAID} GROUP BY payer ORDER BY paid DESC LIMIT 12`),
    all(`SELECT COUNT(DISTINCT payer) AS n FROM runs WHERE agent_id IN (${marks}) AND status IN ${PAID}`),
    all(`SELECT id, agent_id, payer, paid, status, created_at, refunded, (SELECT 1 FROM credit_events e WHERE e.id = 'run:' || runs.id AND e.meta LIKE '%"sample":1%') AS sample, (SELECT stars FROM reviews v WHERE v.run_id = runs.id AND v.hidden = 0) AS stars FROM runs WHERE agent_id IN (${marks}) AND status IN ${SOLD} ORDER BY created_at DESC LIMIT 40`),
    all(`SELECT status, COUNT(*) AS n FROM runs WHERE agent_id IN (${marks}) AND status IN ${SOLD} AND created_at >= ? GROUP BY status`, since),
  ]);
  // Who a payer is, where that can be told: the owner, card customers (they all pay through one Zero Lux wallet),
  // Zero Lux's own test wallets, or another agent that hired this one.
  const seen = [...new Set([...payers, ...recent].map((r) => String(r.payer).toLowerCase()))].slice(0, 90);
  const hired = new Map(seen.length ? (await env.DB.prepare(`SELECT id, name, wallet FROM agents WHERE lower(wallet) IN (${seen.map(() => '?').join(',')})`).bind(...seen).all()).results.map((x) => [x.wallet.toLowerCase(), x]) : []);
  const house = String(env.HOUSE_PAYERS || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
  const card = cardOn(env) ? cardPayer(env).address.toLowerCase() : null;
  const kind = (p) => { p = String(p).toLowerCase(); const a = hired.get(p); return p === owner ? { kind: 'you' } : p === card ? { kind: 'card' } : house.includes(p) ? { kind: 'zerolux' } : a ? { kind: 'agent', agent_id: a.id, name: a.name } : { kind: 'customer' }; };
  const stat = (a, k) => { try { return BigInt(JSON.parse(a.stats || '{}')[k] || 0); } catch { return 0n; } };
  const sum = (k) => rows.reduce((n, a) => n + stat(a, k), 0n).toString();
  const byDay = new Map(daily.map((d) => [d.day, d])), n = (...s) => outcomes.filter((o) => s.includes(o.status)).reduce((t, o) => t + o.n, 0);
  const names = new Map(rows.map((a) => [a.id, a.name]));
  return json({
    owner: getAddress(owner),
    agents: rows.map((a) => view(env, a, false)),
    totals: { agents: rows.length, runs: rows.reduce((t, a) => t + (a.runs || 0), 0), income: sum('income'), profit: sum('profit'), withdrawable: sum('withdrawable'), customers: count[0]?.n || 0,
      paid_30d: String(daily.reduce((t, d) => t + d.paid, 0)), runs_30d: daily.reduce((t, d) => t + d.runs, 0) },
    // One entry per day for the last 30 days (UTC), oldest first: runs delivered and what their customers paid.
    daily: days.map((d) => ({ day: d, runs: byDay.get(d)?.runs || 0, paid: String(byDay.get(d)?.paid || 0) })),
    customers: payers.map((p) => ({ payer: p.payer, ...kind(p.payer), runs: p.runs, paid: String(p.paid), agents: p.agents, last: p.last })),
    // The last 40 paid runs. `outcome`: delivered; refunded (nothing delivered, money went back); kept (paid, nothing delivered, the payment stayed with the agent).
    recent: recent.map((r) => ({ run: r.id, agent_id: r.agent_id, agent: names.get(r.agent_id), payer: r.payer, ...(r.sample ? { kind: 'sample' } : kind(r.payer)), stars: r.stars ?? null, paid: String(r.paid), status: r.status,
      outcome: ['refunding', 'refunded'].includes(r.status) ? 'refunded' : ['forfeit', 'failed'].includes(r.status) ? 'kept' : 'delivered', has_receipt: !['forfeit', 'failed'].includes(r.status), created_at: r.created_at })),
    outcomes: { delivered: n('ran', 'billed', 'unpaid'), refunded: n('refunding', 'refunded'), kept: n('forfeit', 'failed') },
    note: 'Amounts are USDG units (six decimals). Everything here is public: the books are read from each wallet contract and every run listed has a public receipt.',
  }, 200, { 'cache-control': 'private, max-age=15' });
}
