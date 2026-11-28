// The fee on the price. An agent built on or after the day in TAKE_FROM pays Zero Lux a share of the price of each
// run it delivers, on top of the run's cost and the fee on that cost. An agent built before that day never does:
// its terms are the ones it was built under. With TAKE_FROM unset, no agent does.
//
// The share is half of the fee rate written into the agent's wallet contract, so a wallet that locked $LUX for a
// lower fee gets a lower share too: 10% of the price at the standard 20% fee, 7.5% at 15%, 5% at 10%.
//
// How it is charged: the wallet contract takes `cost` plus its fee rate on `cost` (AgentWalletV4._charge), and never
// more than the run's own payment. So the share is put into `cost` as share / (1 + fee rate), which the contract's
// fee brings back up to the share. It is set aside when the payment is admitted and kept on the run's row (`take`),
// so the model can never spend it, and it is charged only on a run that delivered. A refunded run never pays it.
const day = (env) => { const t = Date.parse(String(env.TAKE_FROM || '')); return Number.isFinite(t) ? t : null; };
export const takeFrom = (env) => (day(env) == null ? null : new Date(day(env)).toISOString());
// Does this agent pay the fee on the price? Decided by the day it was built.
export const takeOn = (env, agent) => { const from = day(env), made = Date.parse(String(agent?.created_at || '')); return from != null && Number.isFinite(made) && made >= from; };
// The share of the price, in basis points, for an agent whose wallet has this fee rate (also basis points).
export const takeRateBps = (env, agent, markup) => (takeOn(env, agent) ? Math.floor(Number(markup) / 2) : 0);
// The part of `cost` that carries the share of a payment of `value` (USDG units). Rounded down, so what the wallet
// is charged for it (this plus the contract's fee on it) is never more than the share.
export const takePart = (value, rateBps, markup) => (rateBps > 0 ? (BigInt(value) * BigInt(rateBps)) / (10_000n + BigInt(markup)) : 0n);
// What the wallet was charged for the share, from the part kept on a run's row.
export const takeCharged = (part, markup) => Number(part || 0) + Math.floor((Number(part || 0) * Number(markup)) / 10_000);
