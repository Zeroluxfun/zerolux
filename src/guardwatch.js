// The guard watch. A QuantumGuard (contracts/src/QuantumGuard.sol) makes a stolen or broken ordinary key queue its
// calls in public and wait. That only helps if someone sees the queue before the wait is over, so this watches every
// guard that owns something of Zero Lux's (the treasury, a factory, an agent's wallet) and says so, in the alert chat,
// the moment anything is queued, run, cancelled or changed, and again when a queued call is two hours from running.
//
// What it costs the chain connection (the timer runs every five minutes):
//  - with no guard to watch: nothing, except one bundled read an hour to look for new ones;
//  - with guards: a block number and one log query a tick, whatever the number of guards (about 17,000 calls a month).
import { parseAbi, decodeEventLog, decodeFunctionData, getAddress } from 'viem';
import { reader } from './chain.js';
import { telegramAlert } from './deliver.js';

const events = parseAbi([
  'event Queued(bytes32 indexed id, address indexed target, uint256 value, bytes data, uint256 readyAt, uint64 epoch, uint64 n)',
  'event Ran(bytes32 indexed id, address indexed target, uint256 value, bytes data)',
  'event Cancelled(bytes32 indexed id)',
  'event AllCancelled(uint64 newEpoch)',
  'event ControllerSet(address indexed controller)',
  'event DelaySet(uint32 delay)',
  'event RecoveryKeySet(uint64 indexed keyNumber, bytes32 key)',
  'event RecoveryRan(address indexed target, uint256 value, bytes data, bool ok)',
]);
const ownerAbi = parseAbi(['function owner() view returns (address)', 'function controller() view returns (address)']);
const guardAbi = parseAbi(['function controller() view returns (address)', 'function delay() view returns (uint32)', 'function keyNumber() view returns (uint64)', 'function recoveryKey() view returns (bytes32)', 'function salt() view returns (bytes32)', 'function epoch() view returns (uint64)']);
// The calls an owner makes, so an alert can say what was asked for in words.
const known = parseAbi([
  'function withdraw(address token, address to, uint256 amount)', 'function transferOwnership(address to)', 'function acceptOwnership()',
  'function setDelay(uint32 delay)', 'function setOperator(address operator)', 'function setLimits(uint128 perRunCap, uint128 perDayCap)',
  'function setPaused(bool paused)', 'function setPayable(address toWallet, bool allowed)', 'function adoptTerms(address expectedTreasury, uint16 expectedMarkupBps)',
  'function setLien(address payee, uint16 bps, uint128 cap)', 'function proposeGuardian(address guardian)', 'function acceptGuardian()',
]);
const MAX_SPAN = 20_000n, START_BACK = 2_000n, REMIND_S = 2 * 3600;
const short = (a) => String(a).slice(0, 6) + '…' + String(a).slice(-4);
const when = (s) => new Date(Number(s) * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const show = (v) => (typeof v === 'bigint' ? v.toString() : typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v) ? v : String(v));

// A queued call in words: "withdraw(token 0x…, to 0x…, amount 100000000)", or its first four bytes when it is not one we know.
export function describeCall(data) {
  const d = String(data || '0x');
  if (d === '0x') return 'a plain transfer (no call)';
  try { const f = decodeFunctionData({ abi: known, data: d }), item = known.find((x) => x.name === f.functionName); return f.functionName + '(' + (f.args || []).map((v, i) => (item.inputs[i].name || 'arg') + ' ' + show(v)).join(', ') + ')'; }
  catch { return 'a call this watch does not know (' + d.slice(0, 10) + ')'; }
}

// What one event means, as the alert says it. `g` is the guard's row.
export function sayEvent(g, name, a) {
  const who = `${g.label} (guard ${short(g.address)})`;
  if (name === 'Queued') return `QUEUED on ${who}: the ordinary key asked for ${describeCall(a.data)} on ${a.target}${a.value ? ', sending ' + a.value + ' wei' : ''}.\nIt can run after ${when(a.readyAt)}.\nIf this was not you, the ordinary key is in someone else's hands. Cancel it and name a new key with the recovery seed:\nnode guard-cli.js recover ${g.address} controller <new address>`;
  if (name === 'Ran') return `RAN on ${who}: ${describeCall(a.data)} on ${a.target}. The wait was over and the ordinary key ran it.`;
  if (name === 'Cancelled') return `Cancelled on ${who}: the ordinary key took back one call it had queued.`;
  if (name === 'AllCancelled') return `Queue voided on ${who}: the recovery key cancelled everything that was queued.`;
  if (name === 'ControllerSet') return `NEW ORDINARY KEY on ${who}: the controller is now ${a.controller}. Only the recovery key can do this.`;
  if (name === 'DelaySet') return `Wait changed on ${who}: it is now ${Number(a.delay) / 3600} hours.`;
  if (name === 'RecoveryKeySet') return `Recovery key used on ${who}: ${a.keyNumber} used so far.`;
  if (name === 'RecoveryRan') return `RECOVERY CALL on ${who}: ${describeCall(a.data)} on ${a.target}, at once, by the recovery key. It ${a.ok ? 'went through' : 'FAILED inside the guard'}.`;
  return null;
}

const guardsOf = async (env) => (await env.DB.prepare('SELECT address, label, controller, owns FROM guards ORDER BY created_at').all()).results;
const kv = {
  get: async (env, k) => (await env.DB.prepare("SELECT n FROM limits WHERE k = ? AND day = 'guardwatch'").bind(k).first())?.n ?? null,
  set: (env, k, n) => env.DB.prepare("INSERT INTO limits (k, day, n) VALUES (?, 'guardwatch', ?) ON CONFLICT (k, day) DO UPDATE SET n = excluded.n").bind(k, Number(n)).run(),
};

// Once an hour: who owns the treasury, the factories and each live agent's wallet? An owner that names a controller is
// a guard, and is watched from then on. Two bundled reads, whatever the number of agents.
export async function findGuards(env, c = reader(env)) {
  const things = [['Treasury', env.TREASURY], ['Factory v1', env.FACTORY], ['Factory v2', env.FACTORY2], ['Factory v3', env.FACTORY3], ['Factory v4', env.FACTORY4]].filter(([, a]) => a);
  const agents = (await env.DB.prepare("SELECT id, name, wallet FROM agents WHERE status = 'live' ORDER BY id LIMIT 400").all()).results;
  for (const a of agents) things.push([`Agent ${a.id} (${String(a.name).slice(0, 40)})`, a.wallet]);
  const owners = await c.multicall({ contracts: things.map(([, address]) => ({ address: getAddress(address), abi: ownerAbi, functionName: 'owner' })), allowFailure: true });
  const byOwner = new Map();
  const held = new Map(); // owner => [{ label, address }]: what each owner holds, for a page that acts on it
  owners.forEach((r, i) => { if (r.status === 'success') { const o = getAddress(r.result); byOwner.set(o, [...(byOwner.get(o) || []), things[i][0]]); held.set(o, [...(held.get(o) || []), { label: things[i][0], address: getAddress(things[i][1]) }]); } });
  const label = (owns) => owns.slice(0, 3).join(', ') + (owns.length > 3 ? ' and ' + (owns.length - 3) + ' more' : '');
  const known = await guardsOf(env), have = new Set(known.map((g) => g.address));
  // (a guard that has taken on something more, or given something up, is relabelled; one that owns nothing now keeps its last label)
  for (const g of known) { const owns = byOwner.get(getAddress(g.address)); const list = JSON.stringify((held.get(getAddress(g.address)) || []).slice(0, 60)); if (owns && (label(owns) !== g.label || list !== g.owns)) await env.DB.prepare('UPDATE guards SET label = ?, owns = ? WHERE address = ?').bind(label(owns), list, g.address).run(); }
  const fresh = [...byOwner.keys()].filter((o) => !have.has(o.toLowerCase()));
  if (!fresh.length) return [];
  const ctl = await c.multicall({ contracts: fresh.map((address) => ({ address, abi: ownerAbi, functionName: 'controller' })), allowFailure: true });
  const found = [];
  for (const [i, o] of fresh.entries()) {
    if (ctl[i].status !== 'success' || /^0x0+$/.test(ctl[i].result)) continue; // an ordinary wallet, or a contract that is not a guard
    const owns = byOwner.get(o);
    await env.DB.prepare('INSERT OR IGNORE INTO guards (address, label, controller, owns, created_at) VALUES (?, ?, ?, ?, ?)').bind(o.toLowerCase(), label(owns), ctl[i].result.toLowerCase(), JSON.stringify((held.get(o) || []).slice(0, 60)), new Date().toISOString()).run();
    found.push({ address: o.toLowerCase(), label: label(owns) });
  }
  return found;
}

// Run by the timer.
export async function guardTick(env, c = reader(env)) {
  const hour = Math.floor(Date.now() / 3_600_000);
  if ((await kv.get(env, 'found')) !== hour) {
    await kv.set(env, 'found', hour);
    for (const g of await findGuards(env, c).catch(() => [])) await telegramAlert(env, `Zero Lux guard watch: now watching ${g.label}, owned by the guard ${g.address}. You will be told here when anything is queued, run or changed on it.`);
  }
  const guards = await guardsOf(env);
  if (!guards.length) return { guards: 0 };
  const latest = await c.getBlockNumber(), cursor = await kv.get(env, 'block');
  const from = cursor == null ? (latest > START_BACK ? latest - START_BACK : 0n) : BigInt(cursor) + 1n;
  let seen = 0;
  if (from <= latest) {
    const to = latest - from > MAX_SPAN ? from + MAX_SPAN : latest; // a long gap is caught up over the next ticks
    const logs = await c.getLogs({ address: guards.map((g) => getAddress(g.address)), fromBlock: from, toBlock: to });
    for (const l of logs) {
      let ev; try { ev = decodeEventLog({ abi: events, data: l.data, topics: l.topics }); } catch { continue; }
      const a = ev.args, detail = JSON.stringify(a, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
      const r = await env.DB.prepare('INSERT OR IGNORE INTO guard_events (guard, block, log, tx, kind, call_id, epoch, ready_at, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(l.address.toLowerCase(), Number(l.blockNumber), Number(l.logIndex), l.transactionHash, ev.eventName, a.id || null, a.epoch != null ? Number(a.epoch) : a.newEpoch != null ? Number(a.newEpoch) : null, a.readyAt != null ? Number(a.readyAt) : null, detail, new Date().toISOString()).run();
      seen += r.meta.changes || 0;
      if (ev.eventName === 'ControllerSet') await env.DB.prepare('UPDATE guards SET controller = ? WHERE address = ?').bind(String(a.controller).toLowerCase(), l.address.toLowerCase()).run();
    }
    await kv.set(env, 'block', to);
  }
  // Tell what has not been told yet. An alert that does not go out is tried again on the next tick.
  const byAddress = new Map(guards.map((g) => [g.address, g]));
  const untold = (await env.DB.prepare('SELECT id, guard, kind, detail FROM guard_events WHERE told = 0 ORDER BY block, log LIMIT 20').all()).results;
  let told = 0;
  for (const e of untold) {
    const text = sayEvent(byAddress.get(e.guard) || { address: e.guard, label: 'A guard' }, e.kind, JSON.parse(e.detail));
    // (the first key of a new guard and its first controller are its deployment, not news)
    const quiet = !text || (e.kind === 'RecoveryKeySet' && JSON.parse(e.detail).keyNumber === '0');
    if (quiet || (await telegramAlert(env, 'Zero Lux guard watch\n' + text))) { await env.DB.prepare('UPDATE guard_events SET told = 1 WHERE id = ?').bind(e.id).run(); if (!quiet) told++; }
  }
  // A queued call that is still standing two hours before it can run is said once more.
  const soon = Math.floor(Date.now() / 1000) + REMIND_S;
  for (const q of await pending(env)) {
    if (q.reminded || q.ready_at > soon) continue;
    const g = byAddress.get(q.guard) || { address: q.guard, label: 'A guard' }, a = JSON.parse(q.detail);
    if (await telegramAlert(env, `Zero Lux guard watch\nSTILL QUEUED on ${g.label} (guard ${short(g.address)}): ${describeCall(a.data)} on ${a.target} can run after ${when(q.ready_at)}. If this is not yours, cancel it now:\nnode guard-cli.js recover ${g.address} controller <new address>`)) { await env.DB.prepare('UPDATE guard_events SET reminded = 1 WHERE id = ?').bind(q.id).run(); told++; }
  }
  return { guards: guards.length, seen, told };
}

// Queued calls that could still run: not run, not taken back, and not voided by a later epoch.
export async function pending(env, guard = null) {
  const rows = (await env.DB.prepare(`SELECT q.id, q.guard, q.call_id, q.epoch, q.ready_at, q.detail, q.tx, q.reminded FROM guard_events q
    WHERE q.kind = 'Queued' ${guard ? 'AND q.guard = ?1' : ''}
      AND NOT EXISTS (SELECT 1 FROM guard_events d WHERE d.guard = q.guard AND d.call_id = q.call_id AND d.kind IN ('Ran', 'Cancelled'))
      AND NOT EXISTS (SELECT 1 FROM guard_events v WHERE v.guard = q.guard AND v.kind = 'AllCancelled' AND v.epoch > q.epoch)
    ORDER BY q.ready_at LIMIT 100`).bind(...(guard ? [guard] : [])).all()).results;
  const lapse = Math.floor(Date.now() / 1000) - 14 * 86400; // a ready call lapses after fourteen days
  return rows.filter((r) => r.ready_at > lapse);
}

const queueRow = (q) => { const a = JSON.parse(q.detail); return { call: describeCall(a.data), target: a.target, value: a.value, data: a.data, n: a.n, ready_at: new Date(q.ready_at * 1000).toISOString(), tx: q.tx }; };

// GET /api/guards: every guard this watches, and what is queued on each. Read from our own records, not the chain.
// With ?controller=0x… only the guards that answer to that ordinary key.
export async function guardsView(env, controller = null) {
  const want = /^0x[0-9a-fA-F]{40}$/.test(String(controller || '')) ? controller.toLowerCase() : null;
  const guards = (await guardsOf(env).catch(() => [])).filter((g) => !want || g.controller === want), queue = await pending(env).catch(() => []);
  return { guards: guards.map((g) => ({ address: getAddress(g.address), protects: g.label, controller: g.controller ? getAddress(g.controller) : null, queued: queue.filter((q) => q.guard === g.address).map(queueRow) })), checked_every: '5 minutes' };
}

// GET /api/guards/:address: one guard as it stands on the chain (one bundled read), with what we have recorded of it.
// Any QuantumGuard answers, watched or not; an address that is not one gets null.
export async function guardView(env, address, c = reader(env)) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(address))) return null;
  const at = getAddress(address), low = at.toLowerCase();
  const r = await c.multicall({ contracts: ['controller', 'delay', 'keyNumber', 'recoveryKey', 'salt', 'epoch'].map((functionName) => ({ address: at, abi: guardAbi, functionName })), allowFailure: true });
  if (r.some((x) => x.status !== 'success')) return null;
  const row = await env.DB.prepare('SELECT label, owns, created_at FROM guards WHERE address = ?').bind(low).first().catch(() => null);
  const g = { address: low, label: row?.label || 'A guard' };
  const history = (await env.DB.prepare('SELECT kind, detail, tx, at FROM guard_events WHERE guard = ? ORDER BY block DESC, log DESC LIMIT 40').bind(low).all().catch(() => ({ results: [] }))).results
    .map((e) => ({ kind: e.kind, text: (sayEvent(g, e.kind, JSON.parse(e.detail)) || e.kind).split('\n')[0].replace(/ on [^:]*\(guard [^)]*\)/, ''), tx: e.tx, at: e.at }));
  return {
    guard: { address: at, controller: r[0].result, wait_seconds: Number(r[1].result), keys_used: Number(r[2].result), recovery_key: r[3].result, salt: r[4].result, epoch: Number(r[5].result) },
    watched: !!row, protects: row?.label || null, owns: (() => { try { return JSON.parse(row?.owns || '[]'); } catch { return []; } })(), since: row?.created_at || null,
    queued: (await pending(env, low).catch(() => [])).map(queueRow), history,
  };
}

// POST /api/guards/find: look for new guards now (after someone has just moved a wallet behind one), at most once a minute.
export async function findNow(env) {
  const minute = Math.floor(Date.now() / 60_000);
  if ((await kv.get(env, 'findnow')) === minute) return { ok: true, found: 0, wait: true };
  await kv.set(env, 'findnow', minute);
  const found = await findGuards(env).catch(() => []);
  for (const g of found) await telegramAlert(env, `Zero Lux guard watch: now watching ${g.label}, owned by the guard ${g.address}.`);
  return { ok: true, found: found.length };
}

// What owns a contract, and who is offered it: the two reads a page needs to move a wallet behind a guard.
export async function ownerOf(env, address, c = reader(env)) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(address))) return null;
  const abi = parseAbi(['function owner() view returns (address)', 'function pendingOwner() view returns (address)']);
  const r = await c.multicall({ contracts: ['owner', 'pendingOwner'].map((functionName) => ({ address: getAddress(address), abi, functionName })), allowFailure: true });
  return r[0].status === 'success' ? { owner: r[0].result, pending: r[1].status === 'success' ? r[1].result : null } : null;
}
