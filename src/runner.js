// The run worker: one Durable Object per paid run.
//
// A run used to live inside the request that paid for it, so it had to finish in about a hundred seconds. Here the
// try is made by an alarm, which is not tied to any request, so a run may work for LONG_RUN_MS. The request that paid
// waits here for the answer; if the run outlasts the wait it is told the run is still working and sends the same
// request again, which collects it. Nothing about money changes: the try is the same code (attemptHere in src/run.js),
// its budget is the same budget, and the runs row in the database stays the record of what happened.
//
// It holds the try's arguments until the work is done and the answer for an hour after, then forgets both.
import { DurableObject } from 'cloudflare:workers';
import { json } from './line.js';
import { attemptHere, LONG_RUN_MS, RUN_WAIT_MS, RUN_STUCK_MS } from './run.js';

const KEEP_MS = 3_600_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class RunRunner extends DurableObject {
  // POST {"args"} starts a try unless one is in flight, then waits for its answer. POST {} only waits.
  async fetch(request) {
    const body = await request.json().catch(() => null);
    let st = await this.ctx.storage.get('run');
    if (body?.args) {
      // One try at a time: a second request for the same run joins the try in flight. A try that has been silent
      // longer than any run can take is dead (the sweep has freed its row), so a new one may start.
      const inFlight = st && !st.reply && Date.now() - st.at < RUN_STUCK_MS;
      if (!inFlight) {
        st = { n: (st?.n || 0) + 1, at: Date.now(), args: body.args };
        await this.ctx.storage.put('run', st);
        await this.ctx.storage.setAlarm(Date.now());
      }
    }
    if (!st) return json({ none: true }, 404);
    const n = st.n, id = st.id || st.args?.id, until = Date.now() + (this.env.RUN_WAIT_MS || RUN_WAIT_MS);
    while (!st.reply && Date.now() < until) {
      await sleep(this.env.RUN_POLL_MS || 400);
      st = await this.ctx.storage.get('run');
      if (!st || st.n !== n) break; // a newer try took its place
    }
    if (st?.n === n && st.reply) return new Response(st.reply.body, { status: st.reply.status, headers: st.reply.headers });
    return json({ error: 'This run is still working. Send the same request again to collect it; you are not charged again.', again: true, working: true, run: id }, 409, { 'retry-after': '5' });
  }

  async alarm() {
    const st = await this.ctx.storage.get('run');
    if (!st) return;
    if (st.reply) { if (Date.now() - st.reply.at >= KEEP_MS - 1_000) await this.ctx.storage.deleteAll(); return; }
    if (st.began) return; // an alarm delivered twice does not do the work twice; the sweep frees a try that died
    await this.ctx.storage.put('run', { ...st, began: true });
    const a = st.args;
    // Billing started by the try is seen through here: there is no request left to keep it alive.
    const owed = [], ctx = { waitUntil: (p) => { owed.push(Promise.resolve(p).catch(() => {})); } };
    let res;
    try { res = await attemptHere(this.env, ctx, a.agent, a.spec, a.wallet, a.id, a.payer, a.input, { ...a.opts, deadlineMs: this.env.LONG_RUN_MS || LONG_RUN_MS }); }
    catch (e) {
      console.error('run worker try threw', e?.name, String(e?.message || '').slice(0, 200));
      res = json({ error: 'The agent failed before finishing. You were charged once. Send the same request again in a few minutes and it is picked up; you are not charged again.', again: true, run: a.id }, 502, { 'retry-after': '30' });
    }
    const reply = { status: res.status, headers: [...res.headers], body: await res.text(), at: Date.now() };
    const cur = await this.ctx.storage.get('run');
    if (cur?.n !== st.n) return;
    await this.ctx.storage.put('run', { n: st.n, at: st.at, id: a.id, began: true, reply }); // the arguments are let go
    await this.ctx.storage.setAlarm(Date.now() + KEEP_MS);
    let t; await Promise.race([Promise.all(owed), new Promise((r) => { t = setTimeout(r, 75_000); })]); clearTimeout(t); // (long enough for an agent's look back and the billing after it) the sweep bills whatever this misses
  }
}
