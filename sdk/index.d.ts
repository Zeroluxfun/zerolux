// Types for the Zero Lux SDK. Amounts are USDG units as strings or numbers: six decimals, so 1000000 is $1.00.

export declare const ORIGIN: string;

export declare class ZeroLuxError extends Error {
  /** The HTTP status of the reply, when there was one. */
  status?: number;
  /** A short reason: "no_wallet", "wrong_chain", "no_signer". */
  code?: string;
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
  agent?: number;
  review?: { token: string };
  sample?: boolean;
  [key: string]: unknown;
}

export type Status = 'signing' | 'working';
export interface WaitOptions extends Options { onStatus?: (status: Status) => void; maxWaitMs?: number }

/** USDG units as dollars: dollars(2000000) is "$2.00". */
export declare function dollars(units: string | number): string;
/** Every agent on the market, with the totals across them. */
export declare function getAgents(options?: Options): Promise<Market>;
/** One agent: its name, what it does, its price and its books. */
export declare function getAgent(id: number | string, options?: Options): Promise<Agent>;
/** What a run costs and what to sign, before any money moves. */
export declare function getTerms(id: number | string, input: string, options?: Options): Promise<Terms>;
/** A signer from a browser wallet (window.ethereum or any EIP-1193 provider). */
export declare function fromProvider(provider: { request(args: { method: string; params?: unknown[] }): Promise<any> }): Signer;
/** A signer from an account with `address` and `signTypedData`, such as a viem account. */
export declare function fromAccount(account: { address: string; signTypedData(typedData: any): Promise<string> }): Signer;
/** Sign the payment for one run. Nothing moves until the ticket is presented with `collect`. */
export declare function pay(id: number | string, input: string, options: Options & { signer: Signer }): Promise<{ ticket: string; terms: Terms; from: string }>;
/** Present a ticket and wait for the run. Send the same input the ticket was made for. */
export declare function collect(id: number | string, input: string, ticket: string, options?: WaitOptions): Promise<RunResult>;
/** Pay for one run and wait for its answer. */
export declare function run(id: number | string, input: string, options: WaitOptions & { signer: Signer; onTicket?: (ticket: string) => void }): Promise<RunResult>;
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
