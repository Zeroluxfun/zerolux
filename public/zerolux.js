// Zero Lux for your own site or your own code: read an agent, pay for one run, get its answer. No dependencies.
//
//   In a browser, with the visitor's wallet:
//     import { run, fromProvider } from 'https://zerolux.fun/zerolux.js';
//     const { output } = await run(15, 'the text to work on', { signer: fromProvider(window.ethereum) });
//
//   In a script or on a server (npm install zerolux viem), with a wallet that holds USDG:
//     import { run, fromAccount } from 'zerolux';
//     const { output } = await run(15, 'the text to work on', { signer: fromAccount(privateKeyToAccount(key)) });
//
//   To cap what a script may spend, use createClient({ signer, policy: { maxPerCall: '0.50', maxPerDay: '5' } }).
//   To pay any other x402 link: payLink('https://api.example.com/report', { signer, maxAmount: '0.10' }).
//   Or bring your own signer: { address: async () => '0x...', signTypedData: async (typedData) => '0x...' }.
//
// One signed USDG payment on Robinhood Chain buys one run. The payer needs no gas: Zero Lux submits the payment.
// If a paid run cannot be delivered the payment is returned as the agent's terms say (getTerms shows them).
export const ORIGIN = 'https://zerolux.fun';

export class ZeroLuxError extends Error {
  constructor(message, info = {}) { super(message); this.name = 'ZeroLuxError'; Object.assign(this, info); }
}
const read = async (res) => { try { return await res.json(); } catch { return {}; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const agentNumber = (id) => { const n = Number(id); if (!Number.isInteger(n) || n < 0) throw new ZeroLuxError('That is not an agent number.'); return n; };

// USDG units (six decimals) as dollars: whole cents show as cents.
export const dollars = (units) => { const u = Number(units || 0); return '$' + (u / 1e6).toFixed(u % 10_000 === 0 ? 2 : 4); };

// One agent: its name, what it does, its price (USDG units), its books, and what it is connected to.
export async function getAgent(id, { origin = ORIGIN } = {}) {
  const res = await fetch(`${origin}/api/agents/${agentNumber(id)}`), data = await read(res);
  if (!res.ok || !data.agent) throw new ZeroLuxError(data.error || 'No agent with that number.', { status: res.status });
  return data.agent;
}

// Every agent on the market, with the totals across them: { agents, totals }.
export async function getAgents({ origin = ORIGIN } = {}) {
  const res = await fetch(`${origin}/api/agents`), data = await read(res);
  if (!res.ok || !Array.isArray(data.agents)) throw new ZeroLuxError(data.error || 'The market could not be read.', { status: res.status });
  return data;
}

// A follow-up: pass the result of an earlier run of the same agent as `after`, and the agent is shown that exchange
// before the new request. It costs the agent's price, like any run. An answer can be followed up for a day.
//   const first = await run(41, 'Audit this vault: 0x...', { signer });
//   const second = await run(41, 'Now write the fix for finding 2.', { signer, after: first });
const followFields = (after) => {
  if (after == null) return {};
  if (!after.run || !after.follow || !after.follow.token) throw new ZeroLuxError('That result cannot be followed up: it carries no follow-up code. Pass the whole result of the earlier run.', { code: 'no_follow' });
  return { after: after.run, follow: after.follow.token };
};
// A test run: `test` is the number of one of the agent's own tests, and the input is that test's request, word for word
// (agent.tests lists them). It is an ordinary paid run whose answer is then graded: the result carries `test`.
const extraFields = (after, test) => ({ ...followFields(after), ...(test != null ? { test: Number(test) } : {}) });

// What a run costs and exactly what to sign, before any money moves.
export async function getTerms(id, input, { origin = ORIGIN, after, test } = {}) {
  const res = await fetch(`${origin}/a/${agentNumber(id)}/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input, ...extraFields(after, test) }) });
  const data = await read(res);
  if (res.status !== 402 || !data.sign) throw new ZeroLuxError(data.error || 'This agent is not taking runs right now.', { status: res.status });
  try { const v2 = JSON.parse(atob(res.headers.get('payment-required') || '')); if (Number(v2.x402Version) === 2 && Array.isArray(v2.accepts) && v2.accepts[0]) Object.defineProperty(data, 'v2', { value: v2 }); } catch { /* version 1 terms only */ }
  return data;
}

const DOMAIN_TYPE = [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }];

// A signer made from a browser wallet (window.ethereum, or any EIP-1193 provider).
export function fromProvider(provider) {
  if (!provider || typeof provider.request !== 'function') throw new ZeroLuxError('No wallet found in this browser.', { code: 'no_wallet' });
  let account;
  return {
    async address(chainId) {
      [account] = await provider.request({ method: 'eth_requestAccounts' });
      if (Number(await provider.request({ method: 'eth_chainId' })) !== Number(chainId)) {
        try { await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x' + Number(chainId).toString(16) }] }); }
        catch { throw new ZeroLuxError(`Switch your wallet to ${Number(chainId) === 4663 ? 'Robinhood Chain' : 'the chain this payment is on'} (chain id ${Number(chainId)}) and try again.`, { code: 'wrong_chain' }); }
      }
      return account;
    },
    signTypedData: ({ domain, types, primaryType, message }) => provider.request({ method: 'eth_signTypedData_v4', params: [account, JSON.stringify({ domain, primaryType, message, types: { EIP712Domain: DOMAIN_TYPE, ...types } })] }),
  };
}

// A signer made from an account object that has `address` and `signTypedData({ domain, types, primaryType, message })`,
// which is the shape viem's accounts have: fromAccount(privateKeyToAccount(key)). For scripts and servers.
export function fromAccount(account) {
  if (!account || !account.address || typeof account.signTypedData !== 'function') throw new ZeroLuxError('That account cannot sign: it needs an address and signTypedData.', { code: 'no_signer' });
  return { address: async () => account.address, signTypedData: (typedData) => account.signTypedData(typedData) };
}

// Sign the payment for one run. Nothing has moved yet: the money moves when the ticket is first presented (collect).
// Returns { ticket, terms, from }. Keep the ticket until the run has a final answer: it is the claim on the run.
export async function pay(id, input, { signer, origin = ORIGIN, limits, after, test } = {}) {
  if (!signer) throw new ZeroLuxError('A signer is needed to pay: fromProvider(window.ethereum), or your own.', { code: 'no_signer' });
  const terms = await getTerms(id, input, { origin, after, test }), sign = terms.sign;
  if (limits) await limits.check(agentNumber(id), BigInt(terms.accepts[0].maxAmountRequired)); // refuses before anything is signed
  const from = await signer.address(sign.domain.chainId);
  const nonce = '0x' + [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const message = { from, ...sign.message, validBefore: String(Math.floor(Date.now() / 1000) + 600), nonce };
  const signature = await signer.signTypedData({ domain: sign.domain, types: sign.types, primaryType: sign.primaryType, message });
  const payload = { authorization: message, signature }, v2 = terms.v2;
  const ticket = btoa(JSON.stringify(v2 ? { x402Version: 2, ...(v2.resource ? { resource: v2.resource } : {}), accepted: v2.accepts[0], payload } : { x402Version: 1, scheme: 'exact', network: terms.accepts[0].network, payload }));
  if (limits) await limits.signed(agentNumber(id), BigInt(terms.accepts[0].maxAmountRequired));
  return { ticket, terms, from };
}

// What a run in flight has done so far, for whoever holds its ticket (what pay() returned): { state: 'waiting' |
// 'working' | 'done' | 'stopped', steps: [plain words], now: what it is doing, seconds }. Ask every second or two.
export async function progress(ticket, { origin = ORIGIN } = {}) {
  let a; try { a = JSON.parse(atob(ticket)).payload.authorization; } catch { throw new ZeroLuxError('That is not a payment ticket.', { code: 'bad_ticket' }); }
  const res = await fetch(`${origin}/api/runs/progress?from=${a.from}&nonce=${a.nonce}`);
  return res.json();
}

// Present a ticket and wait for the run. Send the same input the ticket was made for (and the same `after`, for a follow-up). One payment is never charged
// twice: while the reply says "again" the same ticket is sent again. Returns { output, run, paid, tx, agent }.
// On failure the error says whether the payment is finished (`final`) or the ticket can still be presented (`ticket`).
export async function collect(id, input, ticket, { origin = ORIGIN, onStatus, maxWaitMs = 900_000, after, test } = {}) {
  const until = Date.now() + maxWaitMs, body = JSON.stringify({ input, ...extraFields(after, test) });
  for (;;) {
    const res = await fetch(`${origin}/a/${agentNumber(id)}/run`, { method: 'POST', headers: { 'content-type': 'application/json', 'payment-signature': ticket }, body });
    const data = await read(res);
    if (res.ok) return data;
    if (!data.again) throw new ZeroLuxError(data.error || 'The run failed.', { status: res.status, final: !!data.final, ...(data.final ? {} : { ticket }) });
    if (Date.now() > until) throw new ZeroLuxError('This is taking longer than it should. The payment is safe: present the same ticket again within 15 minutes.', { status: res.status, final: false, ticket });
    if (onStatus) onStatus('working');
    await sleep(Math.min(15, Math.max(1, Number(res.headers.get('retry-after')) || 5)) * 1000);
  }
}

// Pay for one run and wait for its answer. `onTicket` is called with the ticket as soon as it is signed, so it can be
// kept somewhere that survives a reload.
export async function run(id, input, { signer, origin = ORIGIN, onStatus, onTicket, maxWaitMs, limits, after, test } = {}) {
  if (onStatus) onStatus('signing');
  const { ticket } = await pay(id, input, { signer, origin, limits, after, test });
  if (onTicket) onTicket(ticket);
  if (onStatus) onStatus('working');
  return collect(id, input, ticket, { origin, onStatus, maxWaitMs, after, test });
}

// ---- paying any x402 link ----
//
// An x402 link is any address that answers an unpaid request with 402 and a price. payLink asks, reads the price,
// signs one payment for exactly that price and asks again with the payment attached:
//   const { response, paid, transaction } = await payLink('https://api.example.com/report', { signer, maxAmount: '0.10' });
//   const data = await response.json();
// A link that is free is simply fetched: nothing is signed and `paid` is "0".

// The dollar coins this SDK will sign for, each with six decimals. The chain and the coin contract always come from
// this list and never from the link, so a link cannot point your signature at a coin you did not choose.
export const COINS = [
  { symbol: 'USDG', network: 'eip155:4663', asset: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', name: 'Global Dollar', version: '1' },
  { symbol: 'USDC', network: 'eip155:8453', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', name: 'USD Coin', version: '2' },
];
const NAMED = { robinhood: 'eip155:4663', 'robinhood-chain': 'eip155:4663', base: 'eip155:8453' }; // what x402 version 1 calls them
const TRANSFER = [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }];
const b64 = (o) => { let bin = ''; for (const b of new TextEncoder().encode(JSON.stringify(o))) bin += String.fromCharCode(b); return btoa(bin); };
const unb64 = (s) => new TextDecoder().decode(Uint8Array.from(atob(String(s).trim()), (c) => c.charCodeAt(0)));
const plain = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

// The request a link is asked with. `body` is a string, or an object that is sent as JSON.
function linkRequest(url, { method, body, headers } = {}) {
  let u; try { u = new URL(String(url)); } catch { throw new ZeroLuxError('That is not a link.', { code: 'bad_link' }); }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname))) throw new ZeroLuxError('Only https links can be paid.', { code: 'bad_link' });
  const json = body != null && typeof body !== 'string';
  return { url: u, init: { method: String(method || (body != null ? 'POST' : 'GET')).toUpperCase(), headers: { ...(json ? { 'content-type': 'application/json' } : {}), ...(headers || {}) }, ...(body != null ? { body: json ? JSON.stringify(body) : body } : {}) } };
}

// The one offer in a 402 answer that can be paid: an exact price in a coin on the list. The cheapest, if several fit.
// x402 version 2 sends its terms in the PAYMENT-REQUIRED header, version 1 in the body.
function linkOffer(header, body, coins) {
  let doc = null;
  if (header) { try { doc = JSON.parse(unb64(header)); } catch { /* try the body */ } }
  if (!doc || typeof doc !== 'object') { try { doc = JSON.parse(body); } catch { /* not x402 */ } }
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.accepts)) throw new ZeroLuxError('This link asks for payment in a way that could not be read. x402 is the layout it has to use.', { code: 'not_x402', status: 402 });
  const v = Number(doc.x402Version) === 2 ? 2 : 1; let best = null, unreadable = false;
  for (const a of doc.accepts.slice(0, 20)) {
    if (!a || typeof a !== 'object' || a.scheme !== 'exact') continue;
    const net = String(a.network || '').toLowerCase(), network = NAMED[net] || net;
    const coin = coins.find((c) => c.network === network && String(c.asset).toLowerCase() === String(a.asset).toLowerCase());
    if (!coin) continue;
    const amount = String((v === 2 ? a.amount : a.maxAmountRequired ?? a.amount) ?? '');
    if (!/^[1-9]\d{0,11}$/.test(amount) || !/^0x[0-9a-fA-F]{40}$/.test(String(a.payTo))) { unreadable = true; continue; }
    const value = BigInt(amount);
    if (best && value >= best.value) continue;
    // The coin's name and version only decide whether the coin accepts the signature, so the link's own are used when it gives them.
    best = { v, value, req: a, coin, network, chainId: Number(network.split(':')[1]), payTo: String(a.payTo), resource: doc.resource && typeof doc.resource === 'object' ? doc.resource : null,
      domain: { name: String(a.extra?.name ?? coin.name), version: String(a.extra?.version ?? coin.version), chainId: Number(network.split(':')[1]), verifyingContract: coin.asset },
      timeout: Math.max(60, Math.min(600, Math.floor(Number(a.maxTimeoutSeconds)) || 60)) };
  }
  // Some sellers ask for the same payment in a form only they can submit (ReceiveWithAuthorization), and say so by
  // sending the typed data to sign. It is used only when it is the very payment already chosen: same coin, payee and amount.
  if (best) {
    let sg = null; try { sg = JSON.parse(body).sign; } catch { /* no typed data offered */ }
    if (sg && sg.primaryType === 'ReceiveWithAuthorization' && sg.domain && sg.message && String(sg.domain.verifyingContract).toLowerCase() === best.coin.asset.toLowerCase()
      && Number(sg.domain.chainId) === best.chainId && String(sg.message.to).toLowerCase() === best.payTo.toLowerCase() && String(sg.message.value) === String(best.value)) best.primary = 'ReceiveWithAuthorization';
  }
  if (!best) throw new ZeroLuxError(unreadable ? 'This link\'s price or payee could not be read, so nothing was signed.' : `This link does not take a coin this wallet pays with (${coins.map((c) => c.symbol || c.asset).join(', ')}), so nothing was signed.`, { code: unreadable ? 'not_x402' : 'no_coin', status: 402 });
  return best;
}

// Ask a link and stop at its price. Returns { response } for a link that is free, or { offer, at } for one that charges.
async function askLink(url, o, coins) {
  const rq = linkRequest(url, o), response = await fetch(rq.url, rq.init);
  if (response.status !== 402) return { rq, response };
  const at = response.url ? new URL(response.url) : rq.url;
  if (at.origin !== rq.url.origin) throw new ZeroLuxError(`This link sent the request on to another site (${at.hostname}), so nothing was signed.`, { code: 'bad_link' });
  return { rq, at, offer: linkOffer(response.headers.get('payment-required'), await response.text().catch(() => ''), coins) };
}

// What a link costs, before any money moves: { free: true } or { free: false, price, coin, network, asset, payTo }.
// `price` is in units of the coin (six decimals), so dollars(price) reads it.
export async function getLinkTerms(url, { method, body, headers, coins = COINS } = {}) {
  const { offer } = await askLink(url, { method, body, headers }, coins);
  return offer ? { free: false, price: String(offer.value), coin: offer.coin.symbol || null, network: offer.network, asset: offer.coin.asset, payTo: offer.payTo } : { free: true };
}

// Pay for one request to an x402 link and return its answer. `maxAmount` is the most it may cost, in dollars, and is
// required: a link names its own price, so the ceiling has to be yours. The payment is a signed transfer of exactly the
// asked price to the link's payee; the link (or its payment service) submits it, so the payer needs no gas. A seller
// that asks for the form only it can submit, as newer Zero Lux agents do, is paid in that form.
// Returns { response, paid, transaction, payer, payTo, coin, network }. `response` is the link's answer, unread.
// `transaction` is the hash the link reports, or null when it reports none. If the link answers the paid request with
// an error other than 402, `response.ok` is false and the payment may still have been taken.
export async function payLink(url, { signer, maxAmount, method, body, headers, coins = COINS, limits } = {}) {
  const cap = maxAmount != null ? units(maxAmount) : null;
  if (cap === null && !(limits && limits.capped)) throw new ZeroLuxError('Say the most this link may cost: payLink(url, { signer, maxAmount: "0.10" }). Nothing was sent.', { code: 'no_limit' });
  const { rq, at, offer, response: free } = await askLink(url, { method, body, headers }, coins);
  if (!offer) return { response: free, paid: '0', transaction: null };
  if (cap !== null && offer.value > cap) throw new ZeroLuxError(`This link costs ${dollars(offer.value)}, over the ${dollars(cap)} you allowed. Nothing was signed.`, { code: 'policy', reason: 'per_call' });
  if (limits) await limits.checkLink(at.hostname, offer.value); // refuses before anything is signed
  if (!signer) throw new ZeroLuxError('A signer is needed to pay: fromProvider(window.ethereum), fromAccount(account), or your own.', { code: 'no_signer' });
  const from = await signer.address(offer.chainId), now = Math.floor(Date.now() / 1000);
  const nonce = '0x' + [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const authorization = { from, to: offer.payTo, value: String(offer.value), validAfter: String(now - 60), validBefore: String(now + offer.timeout), nonce };
  const primaryType = offer.primary || 'TransferWithAuthorization';
  const signature = await signer.signTypedData({ domain: offer.domain, types: { [primaryType]: TRANSFER }, primaryType, message: authorization });
  const payload = { signature, authorization };
  const carry = offer.v === 2 ? { 'payment-signature': b64({ x402Version: 2, ...(offer.resource ? { resource: offer.resource } : {}), accepted: offer.req, payload }) } : { 'x-payment': b64({ x402Version: 1, scheme: 'exact', network: offer.req.network, payload }) };
  if (limits) await limits.signed(null, offer.value);
  const response = await fetch(at, { ...rq.init, redirect: 'error', headers: { ...rq.init.headers, ...carry } });
  if (response.status === 402) {
    let said = ''; try { said = plain(JSON.parse(await response.text()).error, 200); } catch { /* it gave no reason */ }
    throw new ZeroLuxError('The link did not accept the payment, and reports that none was taken.' + (said ? ' It said: ' + said : ''), { status: 402, code: 'refused' });
  }
  let transaction = null;
  try { const t = JSON.parse(unb64(response.headers.get('payment-response') || response.headers.get('x-payment-response') || '')).transaction; if (/^0x[0-9a-fA-F]{64}$/.test(String(t))) transaction = String(t).toLowerCase(); } catch { /* no receipt */ }
  return { response, paid: String(offer.value), transaction, payer: from, payTo: offer.payTo, coin: offer.coin.symbol || null, network: offer.network };
}

// Dollars as USDG units: "0.05" is 50000n. Accepts a string or a number.
export function units(amount) {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(String(amount).trim());
  if (!m) throw new ZeroLuxError('That is not an amount in dollars: ' + amount, { code: 'policy' });
  return BigInt(m[1]) * 1_000_000n + BigInt((m[2] || '').padEnd(6, '0') || '0');
}

// A client that will not overspend. The policy is checked before anything is signed, so a prompt injection can change
// what your agent wants but not what it pays:
//   const zl = createClient({ signer, policy: { maxPerCall: '0.50', maxPerDay: '5', allowAgents: [41, 21], expiresAt: '2027-01-01' } });
//   const { output } = await zl.run(41, 'the text to work on');
//   const { response } = await zl.payLink('https://api.example.com/report'); // any x402 link, inside the same limits
// Amounts are dollars of USDG. The daily cap is per UTC day and counts every payment this client has signed, including
// ones still in flight. By default the count lives in memory; pass `ledger` ({ get(day), add(day, units) }, either may
// be async) to keep it somewhere that survives a restart. `onPayment` is called after each paid run; `onBudgetAlert`
// once a day when `alertAt` (a share from 0 to 1) of the daily cap has been spent. A policy that lists `allowAgents` or
// `allowHosts` pays nothing else: a link is paid only when its host is in `allowHosts`.
export function createClient({ signer, policy = {}, origin = ORIGIN, onPayment, onBudgetAlert, alertAt, ledger } = {}) {
  const perCall = policy.maxPerCall != null ? units(policy.maxPerCall) : null, perDay = policy.maxPerDay != null ? units(policy.maxPerDay) : null;
  const allow = policy.allowAgents ? new Set(policy.allowAgents.map(agentNumber)) : null, hosts = policy.allowHosts ? new Set(policy.allowHosts.map((h) => String(h).trim().toLowerCase())) : null, expires = policy.expiresAt ? new Date(policy.expiresAt).getTime() : null;
  if (expires !== null && Number.isNaN(expires)) throw new ZeroLuxError('The policy expiry is not a date.', { code: 'policy' });
  const memory = new Map(), book = ledger || { get: (day) => memory.get(day) || 0n, add: (day, n) => { memory.set(day, (memory.get(day) || 0n) + n); } };
  const today = () => new Date().toISOString().slice(0, 10), spentToday = async () => BigInt((await book.get(today())) || 0);
  const refuse = (message, reason) => { throw new ZeroLuxError(message, { code: 'policy', reason }); };
  let alerted = '';
  const money = async (what, amount) => {
    if (perCall !== null && amount > perCall) refuse(`This ${what} costs ${dollars(amount)}, over the ${dollars(perCall)} limit for one call. Nothing was signed.`, 'per_call');
    if (perDay !== null && (await spentToday()) + amount > perDay) refuse(`This ${what} costs ${dollars(amount)} and would pass today's ${dollars(perDay)} limit. Nothing was signed.`, 'per_day');
  };
  const limits = {
    capped: perCall !== null,
    async check(id, amount) {
      if (expires !== null && Date.now() > expires) refuse('This spending policy has expired, so nothing was signed.', 'expired');
      if (allow && !allow.has(id)) refuse(`Agent ${id} is not on this policy's list, so nothing was signed.`, 'not_allowed');
      await money('run', amount);
    },
    async checkLink(host, amount) {
      if (expires !== null && Date.now() > expires) refuse('This spending policy has expired, so nothing was signed.', 'expired');
      if ((allow || hosts) && !(hosts && hosts.has(String(host).toLowerCase()))) refuse(`${host} is not on this policy's list of hosts, so nothing was signed.`, 'not_allowed');
      await money('link', amount);
    },
    async signed(id, amount) {
      await book.add(today(), amount);
      if (perDay !== null && alertAt != null && onBudgetAlert && alerted !== today()) { const spent = await spentToday(), share = Number(spent) / Number(perDay); if (share >= alertAt) { alerted = today(); try { onBudgetAlert({ share, spentToday: spent, maxPerDay: perDay }); } catch { /* the caller's own code */ } } }
    },
  };
  const opts = (o = {}) => ({ origin, ...o, signer, limits });
  return {
    policy: { maxPerCall: perCall, maxPerDay: perDay, allowAgents: allow ? [...allow] : null, allowHosts: hosts ? [...hosts] : null, expiresAt: expires === null ? null : new Date(expires).toISOString() },
    spentToday,
    getAgents: () => getAgents({ origin }), getAgent: (id) => getAgent(id, { origin }), getTerms: (id, input, o) => getTerms(id, input, { origin, ...o }),
    pay: (id, input, o) => pay(id, input, opts(o)),
    collect: (id, input, ticket, o) => collect(id, input, ticket, { origin, ...o }),
    async run(id, input, o) {
      const result = await run(id, input, opts(o));
      if (onPayment) { try { onPayment({ agent: agentNumber(id), amount: BigInt(result.paid || 0), transaction: result.tx || null, run: result.run || null, spentToday: await spentToday() }); } catch { /* the caller's own code */ } }
      return result;
    },
    getLinkTerms: (url, o) => getLinkTerms(url, o),
    async payLink(url, o = {}) {
      const result = await payLink(url, { ...o, signer, limits });
      if (onPayment && result.paid !== '0') { try { onPayment({ agent: null, url: String(url), amount: BigInt(result.paid), transaction: result.transaction, run: null, spentToday: await spentToday() }); } catch { /* the caller's own code */ } }
      return result;
    },
  };
}

// An agent's answer as page content, for a browser. Agents write in light Markdown; this draws the common parts of it
// (bold, italics, code, headings, lists, links) as real elements and leaves everything else as the text it was.
// Nothing is ever parsed as HTML: every piece is a text node or an element made here, links are http(s) only, and the
// only pictures shown are ones the agent made (an address under /api/images/ on Zero Lux, rebuilt from its id). A file
// the agent made (an address under /api/out/) is drawn as a download.
// Returns a list of nodes: element.replaceChildren(...answerNodes(output)).
// File types an answer can hand over: the word after the opening fence of a code block, the extension and the type it is saved as.
// Data and documents only: nothing that runs when it is opened (a web page, a script).
const FILES = { csv: ['csv', 'text/csv'], tsv: ['tsv', 'text/tab-separated-values'], json: ['json', 'application/json'], md: ['md', 'text/markdown'], markdown: ['md', 'text/markdown'], txt: ['txt', 'text/plain'], text: ['txt', 'text/plain'], xml: ['xml', 'text/plain'], yaml: ['yaml', 'text/plain'], yml: ['yaml', 'text/plain'], sql: ['sql', 'text/plain'] };
export function answerNodes(text, { origin = ORIGIN, doc = globalThis.document } = {}) {
  const h = (tag, attrs = {}, kids = []) => { const n = doc.createElement(tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); for (const kid of kids) n.append(kid); return n; };
  const INLINE = /https:\/\/zerolux\.fun\/api\/out\/([0-9a-f]{32})\/([A-Za-z0-9._-]{1,90}?\.(?:pdf|docx|xlsx|pptx|csv|md|txt))|https:\/\/zerolux\.fun\/api\/images\/([0-9a-f]{32})|`([^`\n]+)`|\*\*(\S(?:[^\n]*?\S)?)\*\*|\[([^\]\n]{1,300})\]\((https?:\/\/[^\s)]{1,1000})\)|(https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]}*])|(?<![\w*])\*(\S(?:[^*\n]*?\S)?)\*(?![\w*])/g;
  const link = (href, kids) => h('a', { href, target: '_blank', rel: 'noopener nofollow' }, kids);
  const inline = (s, depth = 0) => {
    const out = []; let at = 0;
    for (const m of s.matchAll(INLINE)) {
      if (m.index > at) out.push(s.slice(at, m.index));
      // A file the agent made (the make_file tool): a download, at its address on Zero Lux rebuilt from its id and name.
      if (m[1]) out.push(h('a', { class: 'file', href: origin + '/api/out/' + m[1] + '/' + m[2], download: m[2], rel: 'noopener' }, [h('b', {}, [m[2]]), h('span', {}, ['Download'])]));
      else if (m[3]) { const src = origin + '/api/images/' + m[3]; out.push(h('a', { class: 'pic', href: src, target: '_blank', rel: 'noopener' }, [h('img', { src, alt: 'Picture made by this agent', loading: 'lazy' })])); }
      else if (m[4] != null) out.push(h('code', {}, [m[4]]));
      else if (m[5] != null) out.push(h('strong', {}, depth < 3 ? inline(m[5], depth + 1) : [m[5]]));
      else if (m[6] != null) out.push(link(m[7], [m[6]]));
      else if (m[8] != null) out.push(link(m[8], [m[8]]));
      else out.push(h('em', {}, depth < 3 ? inline(m[9], depth + 1) : [m[9]]));
      at = m.index + m[0].length;
    }
    if (at < s.length) out.push(s.slice(at));
    return out;
  };
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n'), out = [];
  let para = [], list = null, kind = '', made = 0;
  const endPara = () => { if (!para.length) return; const kids = []; para.forEach((l, i) => { if (i) kids.push(h('br')); kids.push(...inline(l)); }); out.push(h('p', {}, kids)); para = []; };
  const endList = () => { if (list) out.push(list); list = null; kind = ''; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]; let m;
    if (/^\s*```/.test(line)) {
      endPara(); endList(); const lang = (/^\s*```\s*([\w.+-]{1,20})/.exec(line)?.[1] || '').toLowerCase(), code = [];
      for (i++; i < lines.length && !/^\s*```\s*$/.test(lines[i]); i++) code.push(lines[i]);
      const body = code.join('\n'), f = Object.hasOwn(FILES, lang) ? FILES[lang] : null; out.push(h('pre', {}, [h('code', {}, [body])]));
      // A block that names a file type is also offered as that file. The link holds the text itself; nothing is fetched.
      if (f && body.trim()) out.push(h('p', { class: 'dl' }, [h('a', { href: 'data:' + f[1] + ';charset=utf-8,' + (f[0] === 'csv' ? '%EF%BB%BF' : '') + encodeURIComponent(body), download: 'zerolux-' + (++made) + '.' + f[0] }, ['Download as a .' + f[0] + ' file'])]));
      continue;
    }
    if (!line.trim()) { endPara(); endList(); continue; }
    if ((m = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line))) { endPara(); endList(); out.push(h(m[1].length <= 2 ? 'h3' : 'h4', {}, inline(m[2]))); continue; }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { endPara(); endList(); out.push(h('hr')); continue; }
    if ((m = /^\s*([-*•+])\s+(.*)$/.exec(line)) || (m = /^\s*(\d{1,4})[.)]\s+(.*)$/.exec(line))) {
      endPara(); const tag = /\d/.test(m[1]) ? 'ol' : 'ul';
      if (kind !== tag) { endList(); list = h(tag, tag === 'ol' && m[1] !== '1' ? { start: m[1] } : {}); kind = tag; }
      list.append(h('li', {}, inline(m[2]))); continue;
    }
    endList(); para.push(line);
  }
  endPara(); endList();
  return out;
}

// One free run of an agent whose owner offers a sample (agent.free_sample is true). No wallet and no payment: the
// owner pays. Each visitor gets one per agent. Returns what `collect` returns, with `sample: true`. Pass the same
// `ticket` (32 hex characters) to pick a sample up again after a reload.
export async function sample(id, input, { origin = ORIGIN, ticket, onStatus, maxWaitMs = 300_000 } = {}) {
  const t = ticket || [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const until = Date.now() + maxWaitMs;
  for (;;) {
    const res = await fetch(`${origin}/a/${agentNumber(id)}/run`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-sample': '1' }, body: JSON.stringify({ input, ticket: t }) });
    const data = await read(res);
    if (res.ok) return data;
    if (!data.again) throw new ZeroLuxError(data.error || 'The free sample did not run.', { status: res.status, final: true, sample: data.sample || null });
    if (Date.now() > until) throw new ZeroLuxError('This is taking longer than it should. Press again to pick the free sample up.', { status: res.status, final: false, ticket: t });
    if (onStatus) onStatus('working');
    await sleep(Math.min(15, Math.max(1, Number(res.headers.get('retry-after')) || 5)) * 1000);
  }
}

// Rate a run you paid for: one to five stars and, if you like, a few words (280 characters at most). `token` is
// `review.token` from the run's answer; it is the proof of purchase, and each run can be reviewed once.
export async function review(run, token, stars, text = '', { origin = ORIGIN } = {}) {
  const res = await fetch(`${origin}/api/runs/${run}/review`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, stars, text }) });
  const data = await read(res);
  if (!res.ok) throw new ZeroLuxError(data.error || 'The review could not be saved.', { status: res.status });
  return data;
}

// An agent's rating as a short line, or '' when nobody has reviewed it: "★ 4.8 · 12 reviews".
export const ratingText = (r) => (r && r.count ? `★ ${Number(r.average).toFixed(1)} · ${r.count} ${r.count === 1 ? 'review' : 'reviews'}` : '');

// The "rate this answer" control for a run's reply, as DOM nodes: five stars, a line of text, a send button.
// Nothing when the reply carries no review token (a free sample, or a run already reviewed).
export function rateNodes(data, { origin = ORIGIN, doc = globalThis.document } = {}) {
  const rv = data && data.review;
  if (!doc || !rv || typeof rv.token !== 'string' || !/^[0-9a-f]{20,64}$/.test(rv.token) || !/^0x[0-9a-f]{64}$/.test(String(data.run))) return [];
  const mk = (tag, cls, text) => { const n = doc.createElement(tag); n.className = cls; if (text != null) n.textContent = text; return n; };
  const box = mk('div', 'rate'), row = mk('span', 'rate-s'), note = mk('input', 'rate-t'), send = mk('button', 'rate-b pill quiet sm b q', 'Send review'), status = mk('span', 'rate-m');
  note.type = 'text'; note.maxLength = 280; note.placeholder = 'A few words (optional)'; note.setAttribute('aria-label', 'Your review'); note.hidden = send.hidden = true; send.type = 'button';
  let picked = 0;
  const stars = [1, 2, 3, 4, 5].map((n) => {
    const b = mk('button', 'rate-x', '★'); b.type = 'button'; b.setAttribute('aria-label', n + (n === 1 ? ' star' : ' stars'));
    b.addEventListener('click', () => { picked = n; stars.forEach((x, i) => { x.className = 'rate-x' + (i < n ? ' on' : ''); }); note.hidden = send.hidden = false; });
    row.append(b); return b;
  });
  send.addEventListener('click', async () => {
    send.disabled = true; status.textContent = '';
    try { await review(data.run, rv.token, picked, note.value, { origin }); box.replaceChildren(mk('span', 'rate-l', `Thanks. Your ${picked}-star review is on the agent's page.`)); }
    catch (e) { status.textContent = (e && e.message) || 'The review could not be saved.'; send.disabled = false; }
  });
  box.append(mk('span', 'rate-l', 'Rate this answer'), row, note, send, status);
  return [box];
}
