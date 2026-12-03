// The Guard page: anyone can watch a guard's queue; its owner can make one, move agents behind it, queue a withdrawal
// and recover with the seed. The recovery seed is made and used in this browser only: nothing here sends it anywhere.
// Reads of the chain go through Zero Lux's own API; transactions go through the visitor's wallet.
import { newSeed, newSalt, keyHash, recovery, recoveryDigest, verify, guardAbi, GUARD_BYTECODE, encodeFunctionData, encodeDeployData, parseAbi, getAddress, isAddress } from '/guardlib.js';

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else n.setAttribute(k, v); } for (const k of kids) if (k != null && k !== '') n.append(k); return n; };
const api = async (path, body) => { const r = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}); return { ok: r.ok, data: await r.json().catch(() => ({})) }; };
const short = (a) => String(a).slice(0, 6) + '…' + String(a).slice(-4);
const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const explain = (e) => (e && e.code === 4001 ? 'You declined it in your wallet. Nothing was sent.' : String((e && (e.shortMessage || e.message)) || e).slice(0, 220));
const CHAIN = 4663, HEX_CHAIN = '0x1237', MIN_GAS = 400000n;
const walletAbi = parseAbi(['function transferOwnership(address to)', 'function acceptOwnership()', 'function withdraw(address token, address to, uint256 amount)']);
const eth = () => window.ethereum;
async function connect() {
  if (!eth()) throw new Error('No wallet found in this browser. Open this page where your wallet is.');
  const [from] = await eth().request({ method: 'eth_requestAccounts' });
  if ((await eth().request({ method: 'eth_chainId' })) !== HEX_CHAIN) await eth().request({ method: 'wallet_switchEthereumChain', params: [{ chainId: HEX_CHAIN }] });
  return getAddress(from);
}
const send = (tx) => eth().request({ method: 'eth_sendTransaction', params: [tx] });
async function mined(hash) {
  for (let i = 0; i < 90; i++) { const r = await eth().request({ method: 'eth_getTransactionReceipt', params: [hash] }).catch(() => null); if (r) { if (r.status !== '0x1') throw new Error('That transaction failed on the chain.'); return r; } await new Promise((s) => setTimeout(s, 2000)); }
  throw new Error('The transaction has not been confirmed yet. Check your wallet, then reload this page.');
}
const dollars = (v) => { const n = Math.round(Number(String(v).replace(/[$,\s]/g, '')) * 1e6); if (!Number.isFinite(n) || n <= 0) throw new Error('Enter an amount in dollars.'); return BigInt(n); };
const say = (id, text, cls = 'note') => { const n = $(id); n.className = cls; n.textContent = text; };
let cfg = null; const config = async () => (cfg ||= (await api('/api/config')).data);

// ---- the recovery seed: in memory only ----
let seed = null;
const seedOk = (s) => /^0x[0-9a-f]{64}$/.test(s) && !/^0x0+$/.test(s);
// What each key of each guard has been asked to sign, kept in this browser. A one-time key that signs two different
// messages starts to give itself away, so a second, different message for the same key is refused before it is signed.
function claim(guard, keyNumber, digest, what) {
  const k = 'zlguard:' + CHAIN + ':' + guard.toLowerCase() + ':' + keyNumber; let had = null;
  try { had = JSON.parse(localStorage.getItem(k) || 'null'); } catch {}
  if (had && had.digest !== digest) throw new Error('Key ' + keyNumber + ' of this guard has already signed something else in this browser (' + had.what + ') that the chain has not taken. Signing a second message with it would start to give the key away. Do that same action again, or wait for it to confirm. Nothing was signed.');
  try { localStorage.setItem(k, JSON.stringify({ digest, what, at: new Date().toISOString() })); } catch { throw new Error('This browser will not keep a record of what was signed, so it is not safe to sign here. Use guard-cli.js, or a browser window that is not private.'); }
}
// One recovery call: checked against the guard as it stands, tried without a signature, then signed and sent.
async function recover(g, kind, args, fn, fnArgs, what) {
  if (!seed) throw new Error('Choose the seed file first.');
  const from = await connect();
  const now = (await api('/api/guards/' + g.address)).data.guard; // the key number as the chain has it this moment
  if (!now) throw new Error('The guard could not be read just now. Nothing was signed.');
  const at = { chainId: CHAIN, guard: g.address, salt: now.salt, keyNumber: now.keys_used };
  if (keyHash(seed, now.salt, now.keys_used) !== now.recovery_key) throw new Error('That seed is not this guard\'s recovery seed. Nothing was signed.');
  // A call the guard would make is tried first as the guard, with no signature in it.
  if (kind === 'execute') { try { await eth().request({ method: 'eth_call', params: [{ from: g.address, to: args.target, data: args.data }, 'latest'] }); } catch { throw new Error('The guard\'s call would fail as things stand. Nothing was signed or sent.'); } }
  claim(g.address, now.keys_used, recoveryDigest(seed, at, kind, args).digest, what);
  const r = recovery(seed, at, kind, args);
  if (!verify(now.recovery_key, r.digest, r.signature)) throw new Error('The signature did not check. Nothing was sent.');
  const data = encodeFunctionData({ abi: guardAbi, functionName: fn, args: [...fnArgs, r.nextKey, r.signature] });
  return mined(await send({ from, to: g.address, data, gas: '0x' + (3_400_000n + (args.minGas || 0n)).toString(16) }));
}

// ---- one guard ----
async function showGuard(address) {
  const { ok, data } = await api('/api/guards/' + address);
  $('#g-one').hidden = false;
  if (!ok) { $('#g-title').textContent = 'Not a guard'; $('#g-sub').textContent = 'There is no guard at ' + address + ' on Robinhood Chain.'; $('#g-one').hidden = true; return; }
  const g = data.guard, usdg = (await config()).usdg;
  $('#g-title').textContent = data.protects ? 'Guard of ' + data.protects : 'Guard ' + short(g.address);
  $('#g-sub').textContent = 'Every move by this guard\'s ordinary key is queued here first and waits ' + g.wait_seconds / 3600 + ' hours before it can run. Its recovery key can cancel anything queued and name a new key.';
  const fact = (k, v) => el('div', { class: 'trow' }, el('span', { class: 'lbl', text: k }), el('p', { text: v }));
  $('#g-facts').replaceChildren(fact('Address', g.address), fact('Owns', data.owns.length ? data.owns.map((o) => o.label).join(', ') : data.protects || 'Nothing we know of yet'), fact('Ordinary key', g.controller), fact('Wait', g.wait_seconds / 3600 + ' hours'), fact('Recovery keys used', String(g.keys_used)), fact('Times the queue was voided', String(g.epoch)));
  $('#g-watch').textContent = data.watched ? 'Zero Lux checks this guard every five minutes and alerts on every queued call.' : 'Zero Lux is not watching this guard yet. It is picked up within the hour once it owns an agent wallet here.';
  let me = null; try { const got = await eth()?.request({ method: 'eth_accounts' }); me = got && got[0] ? getAddress(got[0]) : null; } catch {}
  const mine = me && me === g.controller;
  const act = async (q, fn, b) => { b.disabled = true; try { const from = await connect(); if (from !== g.controller) throw new Error('Connect the wallet that is this guard\'s ordinary key (' + short(g.controller) + ').'); await mined(await send({ from, to: g.address, data: encodeFunctionData({ abi: guardAbi, functionName: fn, args: [q.target, BigInt(q.value || 0), q.data, BigInt(q.n)] }) })); say('#g-oerr', 'Done. It shows here within five minutes.', 'ok'); } catch (e) { b.disabled = false; say('#g-oerr', explain(e), 'err'); } };
  $('#g-queue').replaceChildren(...(data.queued.length ? data.queued.map((q) => {
    const ready = new Date(q.ready_at) <= new Date(), run = el('button', { class: 'pill sm', type: 'button', text: 'Run it' }), cancel = el('button', { class: 'pill quiet sm', type: 'button', text: 'Take it back' });
    run.addEventListener('click', () => act(q, 'run', run)); cancel.addEventListener('click', () => act(q, 'cancel', cancel));
    return el('div', { class: 'trow' }, el('div', { class: 'row', style: 'gap:10px;justify-content:space-between' }, el('span', { class: 'lbl', text: ready ? 'Can run now' : 'Can run after ' + when(q.ready_at) }), el('span', { class: 'tv ' + (ready ? 'fail' : 'old'), text: ready ? 'Ready' : 'Waiting' })), el('p', { text: q.call }), el('p', { class: 'note', text: 'On ' + q.target }), mine ? el('div', { class: 'row' }, ready ? run : '', cancel) : '');
  }) : [el('p', { class: 'note', text: 'Nothing is queued. The ordinary key has asked for nothing.' })]));
  $('#g-history').replaceChildren(...(data.history.length ? data.history.map((h) => el('div', { class: 'trow' }, el('span', { class: 'lbl', text: when(h.at) }), el('p', { text: h.text }))) : [el('p', { class: 'note', text: data.watched ? 'Nothing has happened on it since we began watching.' : 'No record yet.' })]));
  const targets = data.owns.map((o) => el('option', { value: o.address, text: o.label }));
  $('#g-owner').hidden = !mine || !targets.length;
  $('#g-wfrom').replaceChildren(...targets.map((n) => n.cloneNode(true))); $('#g-rfrom').replaceChildren(...targets);
  $('#g-wform').onsubmit = async (e) => {
    e.preventDefault();
    try { const from = await connect(); if (from !== g.controller) throw new Error('Connect the wallet that is this guard\'s ordinary key.'); const to = $('#g-wto').value.trim() || from; if (!isAddress(to)) throw new Error('That is not a wallet address.');
      const data2 = encodeFunctionData({ abi: walletAbi, functionName: 'withdraw', args: [usdg, getAddress(to), dollars($('#g-wamt').value)] });
      await mined(await send({ from, to: g.address, data: encodeFunctionData({ abi: guardAbi, functionName: 'queue', args: [$('#g-wfrom').value, 0n, data2] }) }));
      say('#g-oerr', 'Queued. It can run in ' + g.wait_seconds / 3600 + ' hours, and shows here within five minutes.', 'ok'); } catch (x) { say('#g-oerr', explain(x), 'err'); }
  };
  $('#g-seed').onchange = async () => { const f = $('#g-seed').files[0], text = f ? (await f.text()).trim().split(/\s+/)[0] : ''; seed = null; $('#g-rec').hidden = true;
    if (!seedOk(text)) return say('#g-seedok', 'That file does not hold a recovery seed.', 'err');
    if (keyHash(text, g.salt, g.keys_used) !== g.recovery_key) return say('#g-seedok', 'That seed is not this guard\'s recovery seed.', 'err');
    seed = text; say('#g-seedok', 'This is the guard\'s recovery seed. It stays in this page until you close it.', 'ok'); $('#g-rec').hidden = false; $('#g-rout').hidden = !targets.length; };
  const done = (t) => { say('#g-rerr', t + ' It shows here within five minutes.', 'ok'); };
  $('#g-rctl').onsubmit = async (e) => { e.preventDefault(); try { const to = $('#g-newctl').value.trim(); if (!isAddress(to)) throw new Error('That is not an address.'); await recover(g, 'setController', { controller: getAddress(to) }, 'recoverController', [getAddress(to)], 'name a new ordinary key'); done('The ordinary key is now ' + short(to) + ' and the queue is void.'); } catch (x) { say('#g-rerr', explain(x), 'err'); } };
  $('#g-rcancel').onclick = async () => { try { await recover(g, 'cancelAll', {}, 'recoverCancelAll', [], 'void the queue'); done('Everything queued is void.'); } catch (x) { say('#g-rerr', explain(x), 'err'); } };
  $('#g-rout').onsubmit = async (e) => { e.preventDefault(); try { const to = $('#g-rto').value.trim(); if (!isAddress(to)) throw new Error('That is not a wallet address.'); const target = getAddress($('#g-rfrom').value), d = encodeFunctionData({ abi: walletAbi, functionName: 'withdraw', args: [usdg, getAddress(to), dollars($('#g-ramt').value)] });
    await recover(g, 'execute', { target, value: 0n, data: d, minGas: MIN_GAS }, 'recoverExecute', [target, 0n, d, MIN_GAS], 'withdraw now'); done('Sent.'); } catch (x) { say('#g-rerr', explain(x), 'err'); } };
}

// ---- the front page: make a guard, look one up, move agents ----
async function showHome() {
  $('#g-home').hidden = false;
  api('/api/guards').then(({ data }) => $('#l-list').replaceChildren(...((data.guards || []).length ? data.guards.map((g) => el('a', { class: 'trow', href: '/guard/' + g.address }, el('span', { class: 'lbl', text: g.queued.length ? g.queued.length + ' queued' : 'Nothing queued' }), el('p', { text: g.protects }), el('p', { class: 'note', text: g.address }))) : [el('p', { class: 'note', text: 'None yet.' })])));
  $('#l-form').addEventListener('submit', (e) => { e.preventDefault(); const a = $('#l-addr').value.trim(); if (isAddress(a)) location.href = '/guard/' + getAddress(a); });
  let me = null, made = null;
  const ready = () => { $('#m-deploy').disabled = !(made && $('#m-saved').checked); };
  $('#m-saved').addEventListener('change', ready);
  $('#m-connect').addEventListener('click', async () => { try { me = await connect(); $('#m-me').textContent = 'Connected: ' + short(me); $('#m-steps').hidden = false; say('#m-err', ''); await mine(); } catch (e) { say('#m-err', explain(e), 'err'); } });
  $('#m-seed').addEventListener('click', () => {
    if (!made) made = newSeed();
    const a = el('a', { href: URL.createObjectURL(new Blob([made + '\n'], { type: 'text/plain' })), download: 'zerolux-guard-seed.txt' }); document.body.append(a); a.click(); a.remove();
    $('#m-seedok').textContent = 'Saved as zerolux-guard-seed.txt. Move it somewhere offline.'; ready();
  });
  $('#m-deploy').addEventListener('click', async () => {
    try { const hours = Number($('#m-hours').value); if (!(hours >= 6 && hours <= 720)) throw new Error('The wait must be between 6 and 720 hours.');
      $('#m-deploy').disabled = true; say('#m-err', 'Confirm in your wallet, then wait for it to be mined…');
      const salt = newSalt(), data = encodeDeployData({ abi: guardAbi, bytecode: GUARD_BYTECODE, args: [me, keyHash(made, salt, 0), Math.round(hours * 3600), salt] });
      const r = await mined(await send({ from: me, data })); seed = made;
      try { sessionStorage.setItem('zlguard:new', r.contractAddress); } catch {}
      say('#m-err', 'Your guard is at ' + getAddress(r.contractAddress) + '. Now move your agents behind it, below.', 'ok'); await mine(getAddress(r.contractAddress));
    } catch (e) { $('#m-deploy').disabled = false; say('#m-err', explain(e), 'err'); }
  });
  // The connected wallet's agents, and the guards that answer to it.
  async function mine(fresh = null) {
    const [all, gs] = await Promise.all([api('/api/agents'), api('/api/guards?controller=' + me)]);
    const guards = (gs.data.guards || []).map((g) => g.address); let recent = fresh; try { recent ||= sessionStorage.getItem('zlguard:new'); } catch {}
    if (recent && !guards.includes(getAddress(recent))) guards.unshift(getAddress(recent));
    const list = (all.data.agents || all.data || []).filter((a) => a.status !== 'retired');
    const own = list.filter((a) => getAddress(a.owner) === me), guarded = list.filter((a) => guards.includes(getAddress(a.owner)));
    $('#m-mine').hidden = false;
    $('#m-minenote').textContent = !guards.length ? 'Make a guard above, then your agents can be moved behind it.' : 'Moving an agent takes two confirmations in your wallet: the offer, then the guard accepting with its first unused recovery key. Have the seed file to hand.';
    const pick = guards.length > 1 ? el('select', {}, ...guards.map((g) => el('option', { value: g, text: short(g) }))) : null;
    const row = (a, isGuarded) => {
      const b = el('button', { class: 'pill quiet sm', type: 'button', text: 'Move behind ' + (guards[0] ? short(pick ? pick.value : guards[0]) : 'a guard') }), note = el('span', { class: 'note' });
      b.addEventListener('click', async () => { b.disabled = true; try { await adopt(a, pick ? pick.value : guards[0], note); note.textContent = 'Done. It is now owned by the guard.'; b.remove(); } catch (e) { b.disabled = false; note.className = 'err'; note.textContent = ' ' + explain(e); } });
      return el('div', { class: 'trow' }, el('div', { class: 'row', style: 'gap:10px;justify-content:space-between' }, el('a', { class: 'u', href: '/a/' + a.id, text: 'Agent ' + a.id + ': ' + a.name }), el('span', { class: 'tv ' + (isGuarded ? 'pass' : 'old'), text: isGuarded ? 'Behind a guard' : 'One ordinary key' })), isGuarded ? el('a', { class: 'u note', href: '/guard/' + getAddress(a.owner), text: 'Its guard and queue' }) : guards.length ? el('div', { class: 'row' }, b, note) : '');
    };
    $('#m-agents').replaceChildren(...(pick ? [el('label', { class: 'note' }, 'Guard to use ', pick)] : []), ...(own.length || guarded.length ? [...guarded.map((a) => row(a, true)), ...own.map((a) => row(a, false))] : [el('p', { class: 'note', text: 'This wallet owns no agents here.' })]));
  }
  async function adopt(a, guard, note) {
    if (!seed) { const f = await new Promise((res) => { const i = el('input', { type: 'file', accept: '.txt,text/plain' }); i.onchange = () => res(i.files[0]); i.click(); }); const text = f ? (await f.text()).trim().split(/\s+/)[0] : ''; if (!seedOk(text)) throw new Error('Choose the seed file you saved for this guard.'); seed = text; }
    const g = (await api('/api/guards/' + guard)).data.guard; if (!g) throw new Error('The guard cannot be read yet. Wait a minute and try again.');
    if (keyHash(seed, g.salt, g.keys_used) !== g.recovery_key) { seed = null; throw new Error('That seed is not this guard\'s recovery seed.'); }
    const from = await connect(), wallet = getAddress(a.wallet), offered = async () => { const o = (await api('/api/guards/' + wallet + '/owner')).data; return o.pending && getAddress(o.pending) === getAddress(guard); };
    if (!(await offered())) { note.textContent = ' Confirm the offer in your wallet…'; await mined(await send({ from, to: wallet, data: encodeFunctionData({ abi: walletAbi, functionName: 'transferOwnership', args: [getAddress(guard)] }) })); }
    note.textContent = ' Waiting for the offer to show on the chain…';
    for (let i = 0; i < 30 && !(await offered()); i++) await new Promise((s) => setTimeout(s, 3000));
    if (!(await offered())) throw new Error('The offer is not visible yet. Nothing was signed. Try again in a minute.');
    note.textContent = ' Confirm the guard accepting in your wallet…';
    const data = encodeFunctionData({ abi: walletAbi, functionName: 'acceptOwnership' });
    await recover({ address: getAddress(guard) }, 'execute', { target: wallet, value: 0n, data, minGas: MIN_GAS }, 'recoverExecute', [wallet, 0n, data, MIN_GAS], 'accept agent ' + a.id);
    api('/api/guards/find', {}).catch(() => {});
  }
}

const m = location.pathname.match(/^\/guard\/(0x[0-9a-fA-F]{40})$/);
(m ? showGuard(getAddress(m[1])) : showHome()).catch((e) => { $('#g-sub').textContent = 'This page could not load: ' + explain(e); });
