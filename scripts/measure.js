// Fills a throwaway database with 100 cats and 10,000 entries, starts Furvice on it and times the
// busiest requests. The numbers describe this machine only. See "Measured speed" in docs/operations.md.
//   node scripts/measure.js            times the requests and removes the database
//   node scripts/measure.js --keep     leaves the server running, to look at it in a browser
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createAppServer } from '../server.js';
import { ownerToday } from '../src/clock.js';
import { finishSeed, withTransaction } from '../src/db.js';
import { splitCentavos } from '../src/money.js';
import { ensureDefaultTerms, inserter, seedAccounts } from '../src/seed.js';
import { addDaysIso } from '../src/validators.js';
import { run } from './common.js';

const CATS = 100;
const ENTRIES = 10_000;
const DAYS = 730;
const EXPENSES = ['Food - Wet', 'Food - Dry', 'Potty Litter', 'Vet Care', 'Cleaning Supplies', 'Grooming Items'];

function fill(db) {
  ensureDefaultTerms(db);
  const now = new Date().toISOString();
  const { hannahId: owner } = seedAccounts(db, now);
  const insert = inserter(db);
  const today = ownerToday(db, owner);
  const accounts = db.prepare('SELECT id, kind FROM accounts WHERE owner_id = ? ORDER BY id').all(owner);
  withTransaction(db, () => {
    const cats = Array.from({ length: CATS }, (_, i) => insert('cats', {
      owner_id: owner, cat_code: `TC-${i + 1}`, name: `Test Cat ${i + 1}`, breed_name: 'Ragdoll', placeholder_label: 'Test cat', status: i % 3 === 0 ? 'Adult' : 'Available', birth_date: addDaysIso(today, -400 + i), created_at: now, updated_at: now
    }));
    for (let i = 0; i < ENTRIES; i++) {
      const income = i % 10 === 0;
      const account = accounts[i % accounts.length];
      const cents = 5000 + ((i * 7919) % 250_000);
      const id = insert('transactions', {
        owner_id: owner, tx_type: income ? 'Income' : 'Expense', category: income ? 'Other Income' : EXPENSES[i % EXPENSES.length], amount_php: cents / 100,
        payment_method: account.kind, account_id: account.id, tx_date: addDaysIso(today, -Math.floor((i * DAYS) / ENTRIES)), tx_time: `${String(8 + (i % 12)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`,
        description: `Test entry ${i}`, grouping_mode: income ? 'Unassigned' : i % 5 === 0 ? 'One Cat' : 'Group of Cats', created_at: now, updated_at: now
      });
      if (income) continue;
      const chosen = Array.from({ length: 1 + (i % 5) }, (_, n) => cats[(i * 13 + n * 17) % CATS]);
      splitCentavos(cents, chosen.length).forEach((share, n) => insert('transaction_allocations', { transaction_id: id, cat_id: chosen[n], allocated_amount_php: share / 100 }));
    }
  });
  finishSeed(db);
  db.exec('ANALYZE');
}

// Thirty exports in a row would run into the limit that is there for people
const noLimits = { hit() {}, check() {}, clear() {} };

const REQUESTS = [
  ['Finances overview', '/api/owner/finances/summary'],
  ['Ledger, first page', '/api/owner/finances/ledger?limit=50'],
  ['Ledger, search', '/api/owner/finances/ledger?limit=50&q=9876'],
  ['Ledger, one cat and one category', '/api/owner/finances/ledger?limit=50&cat=5&category=Vet%20Care'],
  ['Report, all dates', '/api/owner/finances/report?preset=all'],
  ['Report, this month', '/api/owner/finances/report?preset=month'],
  ['Accounts', '/api/owner/finances/accounts'],
  ['Budgets', '/api/owner/finances/budgets'],
  ['Cats', '/api/owner/cats'],
  ['Reminders', '/api/owner/reminders'],
  ['CSV export, everything', '/api/owner/finances/export/entries?preset=all']
];

run(async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'furvice-measure-'));
  const started = performance.now();
  let server;
  try {
    server = createAppServer({ dbPath: path.join(folder, 'furvice.db'), uploadsDir: path.join(folder, 'uploads'), seed: fill, limiter: noLimits });
  } catch (err) {
    fs.rmSync(folder, { recursive: true, force: true });
    throw err;
  }
  const port = Number(process.env.PORT || 0);
  await new Promise((resolve) => { server.listen(port, '127.0.0.1', resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = async () => {
    server.closeAllConnections();
    await server.closeAll();
    fs.rmSync(folder, { recursive: true, force: true });
  };
  console.log(`${ENTRIES} entries and ${CATS} cats written in ${((performance.now() - started) / 1000).toFixed(1)} s. Node ${process.version}, ${os.cpus().length} CPUs.`);
  if (process.argv.includes('--keep')) {
    console.log(`Running on ${base}. Sign in as hannah / hannya2026. Stop with Ctrl+C.`);
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    return;
  }
  try {
    const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'hannah', password: 'hannya2026' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    console.log('\n| Request | Median ms | 95th percentile ms | KB |\n|---|---|---|---|');
    for (const [name, url] of REQUESTS) {
      const times = [];
      let size = 0;
      for (let i = 0; i < 31; i++) {
        const t = performance.now();
        const res = await fetch(base + url, { headers: { cookie } });
        size = (await res.arrayBuffer()).byteLength;
        if (!res.ok) throw new Error(`${url} answered ${res.status}`);
        if (i > 0) times.push(performance.now() - t); // the first one warms up
      }
      times.sort((a, b) => a - b);
      console.log(`| ${name} | ${times[15].toFixed(1)} | ${times[28].toFixed(1)} | ${(size / 1024).toFixed(0)} |`);
    }
  } finally {
    await stop();
  }
});
