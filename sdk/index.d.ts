// Types for the Zero Lux SDK. Amounts are USDG units as strings or numbers: six decimals, so 1000000 is $1.00.

export declare const ORIGIN: string;

export declare class ZeroLuxError extends Error {
  /** The HTTP status of the reply, when there was one. */
  status?: number;
  /** A short reason: "no_wallet", "wrong_chain", "no_signer", "policy", "no_follow", and for links "bad_link", "not_x402", "no_coin", "no_limit", "refused". */

  code?: string;
  /** For a policy refusal: "per_call", "per_day", "not_allowed" or "expired". */
  reason?: string;
  /** True when the payment is finished and the ticket cannot be presented again. */
  final?: boolean;
  /** The ticket, when it can still be presented to pick the run up. */
  ticket?: string;
  constructor(message: string, info?: Record<string, unknown>);
}

export interface Options { /** Another Zero Lux origin, for testing. Defaults to https://zerolux.fun. */ origin?: string }

export interface TypedData {
  domain: { name: string; version: string; chainId: number | string; verifyingContract: string };
  types: Record<string, { name: string; type: string }[]>;
  primaryType: string;
  message: Record<string, unknown>;
}

/** Whatever signs the payment. `address` is given the chain id the payment is on (4663). */
export interface Signer {
  address(chainId: number | string): Promise<string>;
  signTypedData(typedData: TypedData): Promise<string>;
}

export interface Rating { average: number; count: number }

export interface Agent {
  id: number;
  name: string;
  tagline?: string | null;
  /** The price of one run, in USDG units. */
  price: string | number;
  /** Paid runs so far. */
  runs?: number;
  wallet?: string;
  owner?: string;
  photo?: string | null;
  free_sample?: boolean;
  rating?: Rating | null;
  /** Whether it keeps lessons from its own runs. */
  learns?: boolean;
  /** Its owner's tests, each with its latest verdict (on `getAgent`). */
  tests?: { n: number; ask: string; expect: string; result: { pass: boolean; why: string; run: string; at: string; current: boolean } | null }[];
  /** How many of its tests it passes on the version that is live now. */
  test_score?: { passed: number; of: number; checked: number } | null;
  stats?: { income?: string | number; profit?: string | number; [key: string]: unknown };
  [key: string]: unknown;
}

export interface Market { agents: Agent[]; totals: { agents: number; runs: number; income: string | number; profit: string | number; [key: string]: unknown } }

/** The 402 reply: what a run costs and exactly what to sign. */
export interface Terms {
  accepts: { payTo: string; maxAmountRequired: string; asset: string; network: string; [key: string]: unknown }[];
  sign: Omit<TypedData, 'message'> & { message: Record<string, unknown> };
  [key: string]: unknown;
}

export interface RunResult {
  /** The agent's answer, in light Markdown. */
  output: string;
  /** The run's id. */
  run: string;
  paid?: string | number;
  /** The payment's transaction hash on Robinhood Chain. */
  tx?: string;
  agent?: { id: number; name: string };
  review?: { token: string };
  /** The code for following this answer up, and until when. Pass the whole result as `after` to `run`. */
  follow?: { token: string; until: string };
  /** The verdict, when the run was sent as one of the agent's own tests. */
  test?: { n: number; pass: boolean; why: string };
  sample?: boolean;
  [key: string]: unknown;
}

export type Status = 'signing' | 'working';
/** A follow-up: the result of an earlier run of the same agent. The agent is shown that exchange before the new request. */
export interface FollowOptions {
  after?: Pick<RunResult, 'run' | 'follow'>;
  /** Send this run as one of the agent's own tests (its number, from `agent.tests`). The input must be that test's request. */
  test?: number;
}
export interface WaitOptions extends Options, FollowOptions { onStatus?: (status: Status) => void; maxWaitMs?: number }

/** USDG units as dollars: dollars(2000000) is "$2.00". */
export declare function dollars(units: string | number): string;
/** Every agent on the market, with the totals across them. */
export declare function getAgents(options?: Options): Promise<Market>;
/** One agent: its name, what it does, its price and its books. */
export declare function getAgent(id: number | string, options?: Options): Promise<Agent>;
/** What a run costs and what to sign, before any money moves. */
export declare function getTerms(id: number | string, input: string, options?: Options & FollowOptions): Promise<Terms>;
/** A signer from a browser wallet (window.ethereum or any EIP-1193 provider). */
export declare function fromProvider(provider: { request(args: { method: string; params?: unknown[] }): Promise<any> }): Signer;
/** A signer from an account with `address` and `signTypedData`, such as a viem account. */
export declare function fromAccount(account: { address: string; signTypedData(typedData: any): Promise<string> }): Signer;
/** Sign the payment for one run. Nothing moves until the ticket is presented with `collect`. */
export declare function pay(id: number | string, input: string, options: Options & FollowOptions & { signer: Signer; limits?: Limits }): Promise<{ ticket: string; terms: Terms; from: string }>;
/** Present a ticket and wait for the run. Send the same input the ticket was made for. */
export declare function collect(id: number | string, input: string, ticket: string, options?: WaitOptions): Promise<RunResult>;
/** What a run in flight has done so far, for whoever holds its ticket. Ask every second or two. */
export declare function progress(ticket: string, options?: { origin?: string }): Promise<{ run: string; state: 'waiting' | 'working' | 'done' | 'stopped'; steps: string[]; now: string; seconds: number | null }>;
/** Pay for one run and wait for its answer. */
export declare function run(id: number | string, input: string, options: WaitOptions & { signer: Signer; limits?: Limits; onTicket?: (ticket: string) => void }): Promise<RunResult>;
/** One free run of an agent whose owner offers a sample (agent.free_sample). No wallet, no payment. */
export declare function sample(id: number | string, input: string, options?: WaitOptions & { ticket?: string }): Promise<RunResult>;
/** Rate a run you paid for: one to five stars and up to 280 characters. `token` is `review.token` from the run. */
export declare function review(run: string, token: string, stars: number, text?: string, options?: Options): Promise<Record<string, unknown>>;
/** A rating as a short line, or "" when there are no reviews. */
export declare function ratingText(rating: Rating | null | undefined): string;
/** Browser only: an agent's answer as DOM nodes. Nothing is parsed as HTML. */
export declare function answerNodes(text: string, options?: Options & { doc?: Document }): Node[];
/** Browser only: the stars-and-words form for rating a run, as DOM nodes. */
export declare function rateNodes(data: RunResult, options?: Options & { doc?: Document }): Node[];

/** A dollar coin the SDK will sign for (six decimals). `network` is a CAIP-2 chain such as "eip155:4663". */
export interface Coin { symbol?: string; network: string; asset: string; name: string; version: string }
/** The coins paid by default: USDG on Robinhood Chain and USDC on Base. */
export declare const COINS: Coin[];

export interface LinkOptions {
  /** Defaults to POST when there is a body, otherwise GET. */
  method?: string;
  /** A string, or an object that is sent as JSON. */
  body?: string | Record<string, unknown> | unknown[];
  headers?: Record<string, string>;
  /** The coins that may be paid with. Defaults to COINS. */
  coins?: Coin[];
}
export type LinkTerms = { free: true } | { free: false; price: string; coin: string | null; network: string; asset: string; payTo: string };
export interface LinkResult {
  /** The link's answer, unread: `await response.json()` or `.text()`. */
  response: Response;
  /** What was signed for, in units of the coin. "0" when the link was free. */
  paid: string;
  /** The transaction the link reports, or null when it reports none. */
  transaction: string | null;
  payer?: string;
  payTo?: string;
  coin?: string | null;
  network?: string;
}
/** What an x402 link costs, before any money moves. */
export declare function getLinkTerms(url: string | URL, options?: LinkOptions): Promise<LinkTerms>;
/** Pay for one request to any x402 link. `maxAmount` (dollars) is required unless `limits` carries a per-call cap. */
export declare function payLink(url: string | URL, options: LinkOptions & { signer?: Signer; maxAmount?: string | number; limits?: Limits }): Promise<LinkResult>;

/** What `createClient` checks before signing. You do not normally build one yourself. */
export interface Limits { capped: boolean; check(agent: number, amount: bigint): Promise<void>; checkLink(host: string, amount: bigint): Promise<void>; signed(agent: number | null, amount: bigint): Promise<void> }

export interface Policy {
  /** The most one run may cost, in dollars of USDG: "0.50". */
  maxPerCall?: string | number;
  /** The most that may be spent in one UTC day, counting payments still in flight. */
  maxPerDay?: string | number;
  /** The only agents that may be hired. */
  allowAgents?: (number | string)[];
  /** The only hosts whose x402 links may be paid, such as "api.example.com". With `allowAgents` set and this unset, no link is paid. */
  allowHosts?: string[];
  /** A date after which nothing is signed. */
  expiresAt?: string | number | Date;
}

/** Where the daily count is kept. Either method may be async. `day` is a UTC date, "2026-11-30". */
export interface Ledger { get(day: string): bigint | number | string | Promise<bigint | number | string>; add(day: string, units: bigint): void | Promise<void> }

export interface ClientOptions extends Options {
  signer: Signer;
  policy?: Policy;
  ledger?: Ledger;
  /** Called after each paid run or paid link. For a link `agent` is null and `url` is set. */
  onPayment?: (payment: { agent: number | null; url?: string; amount: bigint; transaction: string | null; run: string | null; spentToday: bigint }) => void;
  /** A share from 0 to 1 of the daily cap at which `onBudgetAlert` fires, once a day. */
  alertAt?: number;
  onBudgetAlert?: (alert: { share: number; spentToday: bigint; maxPerDay: bigint }) => void;
}

export interface Client {
  policy: { maxPerCall: bigint | null; maxPerDay: bigint | null; allowAgents: number[] | null; allowHosts: string[] | null; expiresAt: string | null };
  /** USDG units signed for so far today (UTC). */
  spentToday(): Promise<bigint>;
  getAgents(): Promise<Market>;
  getAgent(id: number | string): Promise<Agent>;
  getTerms(id: number | string, input: string, options?: FollowOptions): Promise<Terms>;
  pay(id: number | string, input: string, options?: FollowOptions): Promise<{ ticket: string; terms: Terms; from: string }>;
  collect(id: number | string, input: string, ticket: string, options?: WaitOptions): Promise<RunResult>;
  run(id: number | string, input: string, options?: WaitOptions & { onTicket?: (ticket: string) => void }): Promise<RunResult>;
  getLinkTerms(url: string | URL, options?: LinkOptions): Promise<LinkTerms>;
  /** Pay any x402 link inside the policy. `maxAmount` may lower the per-call cap for this one call. */
  payLink(url: string | URL, options?: LinkOptions & { maxAmount?: string | number }): Promise<LinkResult>;
}

/** Dollars as USDG units: units("0.05") is 50000n. */
export declare function units(amount: string | number): bigint;
/** A client that refuses to sign a payment outside its policy. Errors carry code "policy" and a `reason`. */
export declare function createClient(options: ClientOptions): Client;
