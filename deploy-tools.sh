#!/bin/sh
# Gets the live database ready for the code being deployed (safe to run twice), then deploys the site.
set -e
cd "$(dirname "$0")"
export CLOUDFLARE_ACCOUNT_ID=6cd157ce9109ca2e0c6735747df64590
# (the pictures table already exists)
# Editable agents: two new columns and one new table in the live database, added before the code that uses them.
# Each step is safe to run twice: a column that is already there is left alone.
add() {
  if ! out=$(npx wrangler d1 execute zerolux --remote --yes --command "$1" 2>&1); then
    echo "$out" | grep -qi 'duplicate column' || { echo "$out"; exit 1; }
  fi
}
add "ALTER TABLE agents ADD COLUMN rev INTEGER NOT NULL DEFAULT 1"
add "ALTER TABLE runs ADD COLUMN rev INTEGER"
add "CREATE TABLE IF NOT EXISTS revisions (agent_id INTEGER NOT NULL, rev INTEGER NOT NULL, spec TEXT NOT NULL, spec_hash TEXT NOT NULL, price INTEGER NOT NULL, signer TEXT, signed_at TEXT, signature TEXT, created_at TEXT NOT NULL, PRIMARY KEY (agent_id, rev))"
# Bring your own tools: where connection keys are kept, encrypted.
add "CREATE TABLE IF NOT EXISTS conn_keys (agent_id INTEGER NOT NULL, fp TEXT NOT NULL, enc TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (agent_id, fp))"
# Paying by card: the rows a credit balance is the sum of.
add "CREATE TABLE IF NOT EXISTS credit_events (id TEXT PRIMARY KEY, account TEXT NOT NULL, kind TEXT NOT NULL, amount INTEGER NOT NULL, ref TEXT, meta TEXT, state TEXT NOT NULL DEFAULT 'closed', created_at TEXT NOT NULL)"
add "CREATE INDEX IF NOT EXISTS credit_events_account ON credit_events (account)"
add "CREATE INDEX IF NOT EXISTS credit_events_open ON credit_events (state, kind)"
# Shops (src/shops.js): the name a builder gave the page that lists their agents.
add "CREATE TABLE IF NOT EXISTS shops (owner TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, about TEXT NOT NULL DEFAULT '', signature TEXT NOT NULL, signed_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)"
# Reviews and free samples.
add "CREATE TABLE IF NOT EXISTS reviews (run_id TEXT PRIMARY KEY, agent_id INTEGER NOT NULL, stars INTEGER NOT NULL, body TEXT, hidden INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)"
add "CREATE INDEX IF NOT EXISTS reviews_agent ON reviews (agent_id, hidden)"
add "CREATE TABLE IF NOT EXISTS samples (agent_id INTEGER PRIMARY KEY, account TEXT, per_day INTEGER NOT NULL DEFAULT 10, enabled INTEGER NOT NULL DEFAULT 0, signer TEXT, signed_at TEXT, updated_at TEXT NOT NULL)"
# Standing orders: scheduled runs and price watches.
add "CREATE TABLE IF NOT EXISTS subs (id TEXT PRIMARY KEY, account TEXT NOT NULL, agent_id INTEGER NOT NULL, input TEXT NOT NULL, every TEXT NOT NULL, hour INTEGER NOT NULL DEFAULT 0, dow INTEGER NOT NULL DEFAULT 0, watch TEXT, armed INTEGER NOT NULL DEFAULT 0, max_price INTEGER NOT NULL, webhook TEXT, status TEXT NOT NULL DEFAULT 'on', reason TEXT, fails INTEGER NOT NULL DEFAULT 0, runs INTEGER NOT NULL DEFAULT 0, next_at TEXT NOT NULL, last_at TEXT, created_at TEXT NOT NULL)"
add "CREATE INDEX IF NOT EXISTS subs_account ON subs (account, status)"
add "CREATE INDEX IF NOT EXISTS subs_due ON subs (status, every, next_at)"
add "CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY, sub_id TEXT NOT NULL, account TEXT NOT NULL, agent_id INTEGER NOT NULL, run_id TEXT, ticket TEXT NOT NULL, input TEXT NOT NULL, note TEXT, status TEXT NOT NULL, output TEXT, paid INTEGER, error TEXT, review TEXT, tries INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, finished_at TEXT)"
add "CREATE INDEX IF NOT EXISTS deliveries_account ON deliveries (account, created_at)"
add "CREATE INDEX IF NOT EXISTS deliveries_status ON deliveries (status, created_at)"
# Long jobs: an agent run in steps on one piece of work.
add "CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, account TEXT NOT NULL, agent_id INTEGER NOT NULL, goal TEXT NOT NULL, max_steps INTEGER NOT NULL, max_price INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'working', reason TEXT, next TEXT, wrap INTEGER NOT NULL DEFAULT 0, steps INTEGER NOT NULL DEFAULT 0, paid INTEGER NOT NULL DEFAULT 0, report TEXT, run_id TEXT, review TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, finished_at TEXT)"
add "CREATE TABLE IF NOT EXISTS job_steps (id TEXT PRIMARY KEY, job_id TEXT NOT NULL, seq INTEGER NOT NULL, n INTEGER NOT NULL, round INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL, ticket TEXT NOT NULL, input TEXT NOT NULL, status TEXT NOT NULL, title TEXT, output TEXT, paid INTEGER, run_id TEXT, error TEXT, tries INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, finished_at TEXT)"
add "CREATE INDEX IF NOT EXISTS jobs_account ON jobs (account, created_at)"
add "CREATE INDEX IF NOT EXISTS jobs_status ON jobs (status, updated_at)"
add "CREATE INDEX IF NOT EXISTS job_steps_job ON job_steps (job_id, seq)"
# Files a customer attaches to a request.
add "CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, note TEXT, size INTEGER NOT NULL, chars INTEGER NOT NULL DEFAULT 0, text TEXT, data BLOB, created_at TEXT NOT NULL, keep_until TEXT NOT NULL)"
add "CREATE INDEX IF NOT EXISTS files_keep ON files (keep_until)"
# Recordings (src/hear.js): what writing one out cost, how long it is, and the run that paid for it.
add "ALTER TABLE files ADD COLUMN cost INTEGER NOT NULL DEFAULT 0"
add "ALTER TABLE files ADD COLUMN secs REAL NOT NULL DEFAULT 0"
add "ALTER TABLE files ADD COLUMN charged TEXT"
# Where results are sent: a webhook or Telegram, per credit account.
add "CREATE TABLE IF NOT EXISTS routes (account TEXT PRIMARY KEY, webhook TEXT, tg_chat TEXT, tg_code TEXT, tg_code_at TEXT, updated_at TEXT NOT NULL)"
add "CREATE INDEX IF NOT EXISTS routes_code ON routes (tg_code)"
# Talking to an agent in Telegram (src/chat.js): what a connected chat may do, and the messages waiting on an answer.
add "ALTER TABLE routes ADD COLUMN tg_spend INTEGER NOT NULL DEFAULT 0"
add "ALTER TABLE routes ADD COLUMN tg_agent INTEGER"
add "ALTER TABLE routes ADD COLUMN tg_price INTEGER"
add "ALTER TABLE routes ADD COLUMN tg_last TEXT"
add "ALTER TABLE routes ADD COLUMN tg_code_agent INTEGER"
add "CREATE INDEX IF NOT EXISTS routes_chat ON routes (tg_chat)"
add "CREATE TABLE IF NOT EXISTS tg_runs (id TEXT PRIMARY KEY, chat TEXT NOT NULL, account TEXT NOT NULL, agent_id INTEGER NOT NULL, ticket TEXT NOT NULL, input TEXT NOT NULL, after TEXT, status TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, lease TEXT, run_id TEXT, error TEXT, created_at TEXT NOT NULL, finished_at TEXT)"
add "CREATE INDEX IF NOT EXISTS tg_runs_status ON tg_runs (status, created_at)"
add "CREATE INDEX IF NOT EXISTS tg_runs_chat ON tg_runs (chat, status)"
# Files an agent hands back (src/outfile.js).
add "CREATE TABLE IF NOT EXISTS outfiles (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, agent_id INTEGER NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, body BLOB NOT NULL, created_at TEXT NOT NULL)"
# Charts (src/chart.js): what each chart was drawn from, beside its picture in images.
add "CREATE TABLE IF NOT EXISTS charts (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, agent_id INTEGER NOT NULL, spec TEXT NOT NULL, created_at TEXT NOT NULL)"
# The library (src/library.js): documents an owner gives an agent, and the full-text index of their passages.
add "CREATE TABLE IF NOT EXISTS library_docs (id TEXT PRIMARY KEY, agent_id INTEGER, name TEXT NOT NULL, sha256 TEXT NOT NULL, chars INTEGER NOT NULL, passages INTEGER NOT NULL, created_at TEXT NOT NULL)"
add "CREATE INDEX IF NOT EXISTS library_docs_agent ON library_docs (agent_id, created_at)"
add "CREATE VIRTUAL TABLE IF NOT EXISTS library_fts USING fts5(doc, n UNINDEXED, place UNINDEXED, body, tokenize='porter unicode61 remove_diacritics 2')"
add "CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)"
add "CREATE TABLE IF NOT EXISTS copying (agent_id INTEGER PRIMARY KEY, off INTEGER NOT NULL DEFAULT 0, signer TEXT, signed_at TEXT NOT NULL, updated_at TEXT NOT NULL)"
# Verified agents: who signed the request that paid for a run, the owner's switch, and used signatures.
add "ALTER TABLE runs ADD COLUMN tap TEXT"
# The fee on the price (src/take.js): the part of a run's cost set aside for it.
add "ALTER TABLE runs ADD COLUMN take INTEGER NOT NULL DEFAULT 0"
add "CREATE TABLE IF NOT EXISTS tap_only (agent_id INTEGER PRIMARY KEY, required INTEGER NOT NULL DEFAULT 0, signer TEXT, signed_at TEXT NOT NULL, updated_at TEXT NOT NULL)"
add "CREATE TABLE IF NOT EXISTS tap_nonces (id TEXT PRIMARY KEY, run TEXT NOT NULL, expires INTEGER NOT NULL)"
# Paid tools (src/paytools.js): payments runs made to outside tools over x402.
add "CREATE TABLE IF NOT EXISTS tool_payments (id INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL, agent_id INTEGER NOT NULL, tool TEXT NOT NULL, host TEXT NOT NULL, pay_to TEXT NOT NULL, amount INTEGER NOT NULL, nonce TEXT NOT NULL, status TEXT NOT NULL, tx TEXT, at TEXT NOT NULL)"
add "CREATE INDEX IF NOT EXISTS tool_payments_run ON tool_payments (run)"
add "CREATE INDEX IF NOT EXISTS tool_payments_at ON tool_payments (at)"
# The tool shelf (src/shelf.js): paid tools listed for any builder to add.
add "CREATE TABLE IF NOT EXISTS shelf (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, url TEXT NOT NULL, method TEXT NOT NULL, example TEXT, price INTEGER NOT NULL, pay_to TEXT NOT NULL, host TEXT NOT NULL, lister TEXT NOT NULL, signature TEXT, signed_at TEXT, status TEXT NOT NULL DEFAULT 'listed', fails INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, checked_at TEXT NOT NULL)"
# Lessons an agent writes for itself (src/learn.js).
add "CREATE TABLE IF NOT EXISTS lessons (id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id INTEGER NOT NULL, text TEXT NOT NULL, run_id TEXT, created_at TEXT NOT NULL)"
add "CREATE INDEX IF NOT EXISTS lessons_agent ON lessons (agent_id, id)"
add "CREATE TABLE IF NOT EXISTS guards (address TEXT PRIMARY KEY, label TEXT NOT NULL, created_at TEXT NOT NULL)"
add "ALTER TABLE runs ADD COLUMN learned TEXT"
add "ALTER TABLE runs ADD COLUMN code_notes TEXT"
add "ALTER TABLE runs ADD COLUMN thought INTEGER"
add "ALTER TABLE runs ADD COLUMN phase TEXT"
add "CREATE TABLE IF NOT EXISTS usdg_topups (id TEXT PRIMARY KEY, account TEXT NOT NULL, payer TEXT NOT NULL, amount INTEGER NOT NULL, state TEXT NOT NULL, tx TEXT, created_at TEXT NOT NULL)"
add "ALTER TABLE subs ADD COLUMN only_changes INTEGER NOT NULL DEFAULT 0"
add "ALTER TABLE subs ADD COLUMN notebook TEXT"
add "ALTER TABLE subs ADD COLUMN noted_at TEXT"
add "ALTER TABLE deliveries ADD COLUMN quiet INTEGER NOT NULL DEFAULT 0"
add "CREATE TABLE IF NOT EXISTS base_payments (id TEXT PRIMARY KEY, agent_id INTEGER NOT NULL, payer TEXT NOT NULL, nonce TEXT NOT NULL, amount INTEGER NOT NULL, state TEXT NOT NULL, tx TEXT, created_at TEXT NOT NULL, settled_at TEXT)"
add "ALTER TABLE guards ADD COLUMN controller TEXT"
add "ALTER TABLE guards ADD COLUMN owns TEXT"
add "CREATE TABLE IF NOT EXISTS guard_events (id INTEGER PRIMARY KEY AUTOINCREMENT, guard TEXT NOT NULL, block INTEGER NOT NULL, log INTEGER NOT NULL, tx TEXT NOT NULL, kind TEXT NOT NULL, call_id TEXT, epoch INTEGER, ready_at INTEGER, detail TEXT NOT NULL, at TEXT NOT NULL, told INTEGER NOT NULL DEFAULT 0, reminded INTEGER NOT NULL DEFAULT 0, UNIQUE (tx, log))"
add "CREATE INDEX IF NOT EXISTS guard_events_guard ON guard_events (guard, kind, call_id)"
add "CREATE TABLE IF NOT EXISTS own_skills (id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id INTEGER NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, body TEXT NOT NULL, run_id TEXT, uses INTEGER NOT NULL DEFAULT 0, rev INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (agent_id, name))"
# Follow-ups (src/follow.js): a run's request, kept a day beside its answer, and the run it followed.
add "ALTER TABLE runs ADD COLUMN asked TEXT"
add "ALTER TABLE runs ADD COLUMN follows TEXT"
add "ALTER TABLE runs ADD COLUMN thread TEXT"
# An agent's own tests (src/tests.js): the signed list, the latest verdicts, and which test a run was sent as.
add "ALTER TABLE runs ADD COLUMN test INTEGER"
add "CREATE TABLE IF NOT EXISTS agent_tests (agent_id INTEGER PRIMARY KEY, tests TEXT NOT NULL, signer TEXT, signed_at TEXT NOT NULL, updated_at TEXT NOT NULL)"
add "CREATE TABLE IF NOT EXISTS test_results (agent_id INTEGER NOT NULL, n INTEGER NOT NULL, run_id TEXT NOT NULL, pass INTEGER NOT NULL, why TEXT, rev INTEGER NOT NULL DEFAULT 1, test_hash TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (agent_id, n))"
add "CREATE INDEX IF NOT EXISTS test_results_run ON test_results (run_id)"
# Proof pages (src/proofs.js): published answers, and the tools a run used.
add "ALTER TABLE runs ADD COLUMN steps TEXT"
add "CREATE TABLE IF NOT EXISTS proofs (run_id TEXT PRIMARY KEY, agent_id INTEGER NOT NULL, output TEXT NOT NULL, output_hash TEXT NOT NULL, canon_hash TEXT NOT NULL, steps TEXT, published_at TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, chain_ok INTEGER NOT NULL DEFAULT 0)"
add "CREATE INDEX IF NOT EXISTS proofs_canon ON proofs (canon_hash)"
add "CREATE INDEX IF NOT EXISTS proofs_agent ON proofs (agent_id, published_at)"
add "CREATE TABLE IF NOT EXISTS tx_intents (id TEXT PRIMARY KEY, run_id TEXT, agent_id INTEGER, intent TEXT NOT NULL, warnings TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL);"
# Limit orders that fill themselves (src/limit.js).
add "CREATE TABLE IF NOT EXISTS limit_orders (id INTEGER PRIMARY KEY, owner TEXT NOT NULL, symbol TEXT NOT NULL, buy INTEGER NOT NULL, amount_in TEXT NOT NULL, min_out TEXT NOT NULL, fills INTEGER NOT NULL, fills_left INTEGER NOT NULL, every_s INTEGER NOT NULL, expiry INTEGER NOT NULL, state TEXT NOT NULL, note TEXT, tries INTEGER NOT NULL DEFAULT 0, last_try INTEGER, not_before INTEGER, last_fill INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)"
add "CREATE INDEX IF NOT EXISTS limit_orders_owner ON limit_orders (owner, id)"
add "CREATE INDEX IF NOT EXISTS limit_orders_state ON limit_orders (state, id)"
add "CREATE TABLE IF NOT EXISTS limit_fills (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, tx TEXT NOT NULL, paid TEXT NOT NULL, received TEXT NOT NULL, at TEXT NOT NULL)"
add "CREATE UNIQUE INDEX IF NOT EXISTS limit_fills_once ON limit_fills (order_id, tx)"
echo "Database ready."
npx wrangler deploy
