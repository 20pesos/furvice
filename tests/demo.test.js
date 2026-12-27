import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createDb } from '../src/db.js';
import { seedDemo } from '../src/demo.js';
import { accountBalances } from '../src/ledger.js';
import { addDaysIso, todayIso } from '../src/validators.js';
import { startApp } from './helpers.js';

const today = todayIso();
let db;
const all = (sql, ...args) => db.prepare(sql).all(...args).map((r) => ({ ...r }));

before(() => {
  db = createDb(':memory:');
  seedDemo(db);
});
after(() => db.close());

test('The demo is consistent, and only fills an empty database', () => {
  const count = () => all('SELECT (SELECT COUNT(*) FROM cats) AS cats, (SELECT COUNT(*) FROM transactions) AS entries')[0];
  const first = count();
  seedDemo(db);
  assert.deepEqual(count(), first);
  assert.ok(first.cats > 20 && first.entries > 150);
  assert.deepEqual(all('PRAGMA foreign_key_check'), []);
});

test('Demo photos stay placeholders', () => {
  assert.deepEqual(all("SELECT name FROM cats WHERE photo_path IS NOT NULL OR placeholder_label NOT LIKE 'Photo Placeholder%'"), []);
});

test('Every demo account stays above zero on every day', () => {
  for (const { id: owner } of all("SELECT id FROM users WHERE role = 'owner'")) {
    for (const account of accountBalances(db, owner)) {
      const changes = all(`
        SELECT tx_date AS day, SUM(CASE tx_type WHEN 'Income' THEN amount_php ELSE -amount_php END) AS php
          FROM transactions WHERE account_id = ? AND is_void = 0 GROUP BY tx_date
        UNION ALL SELECT tx_date, amount_php FROM money_moves WHERE to_account_id = ?
        UNION ALL SELECT tx_date, -amount_php FROM money_moves WHERE from_account_id = ?
        ORDER BY day`, account.id, account.id, account.id);
      const byDay = new Map();
      for (const c of changes) byDay.set(c.day, (byDay.get(c.day) || 0) + c.php);
      let balance = account.opening_php;
      for (const [day, php] of byDay) {
        balance += php;
        assert.ok(balance >= 0, `${account.name} of owner ${owner} is ${balance} on ${day}`);
      }
      assert.equal(Math.round(balance * 100) / 100, account.balance_php);
    }
  }
});

test('Demo entries, shares and dates add up', () => {
  assert.deepEqual(all(`
    SELECT t.id FROM transactions t JOIN transaction_allocations a ON a.transaction_id = t.id
    GROUP BY t.id HAVING ABS(SUM(a.allocated_amount_php) - t.amount_php) > 0.001`), []);
  assert.deepEqual(all(`
    SELECT t.id FROM transactions t WHERE (t.grouping_mode = 'Unassigned') = EXISTS (SELECT 1 FROM transaction_allocations a WHERE a.transaction_id = t.id)`), []);
  assert.deepEqual(all('SELECT id FROM transactions WHERE tx_date > ? OR substr(created_at, 1, 10) > ?', today, addDaysIso(today, 1)), []);
  assert.deepEqual(all(`
    SELECT c.name FROM cats c JOIN cats p ON p.id IN (c.mother_id, c.father_id) WHERE p.birth_date > date(c.birth_date, '-300 days') OR p.owner_id != c.owner_id`), []);
  assert.deepEqual(all('SELECT h.id FROM health_logs h JOIN cats c ON c.id = h.cat_id WHERE h.administered_date < c.birth_date'), []);
  // A mother needs at least five months between litters
  assert.deepEqual(all(`
    SELECT a.name FROM cats a JOIN cats b ON a.mother_id = b.mother_id AND a.birth_date < b.birth_date AND b.birth_date < date(a.birth_date, '+150 days')`), []);
});

test('Demo reservations match their cats and payments', () => {
  assert.deepEqual(all(`
    SELECT c.name, c.status, (SELECT r.status FROM reservations r WHERE r.cat_id = c.id AND r.status != 'Cancelled') AS sale FROM cats c
    WHERE c.status != CASE sale WHEN 'Completed' THEN 'Rehomed' WHEN 'Confirmed' THEN 'Reserved' ELSE CASE c.status WHEN 'Adult' THEN 'Adult' ELSE 'Available' END END`), []);
  assert.deepEqual(all(`
    SELECT r.id FROM reservations r JOIN cats c ON c.id = r.cat_id
    WHERE r.status = 'Completed' AND (julianday(r.release_date) - julianday(c.birth_date) < 90
      OR r.agreed_price_php != (SELECT SUM(p.amount_php) FROM reservation_payments p WHERE p.reservation_id = r.id AND p.verified = 1))`), []);
});

test('Every page opens with the demo data', async () => {
  const app = await startApp({ seed: seedDemo });
  try {
    for (const username of ['hannah', 'claire']) {
      const cookie = await app.login(username, 'hannya2026');
      const get = async (path) => {
        const res = await app.api('GET', `/api/owner/${path}`, { cookie });
        assert.equal(res.status, 200, path);
        return res.data;
      };
      const entries = (await get('finances/transactions')).transactions.length;
      for (const page of ['cats', 'groups', 'reservations', 'finances/summary', 'finances/accounts', 'finances/budgets', 'finances/planned', 'finances/goals', 'finances/debts', 'finances/report', 'finances/audit', 'finances/templates']) await get(page);
      const reminders = await get('reminders');
      assert.ok(reminders.total_count > 0 && reminders.total_count < 15, `${reminders.total_count} reminders`);
      assert.equal((await get('finances/transactions')).transactions.length, entries, 'no automatic payment was left behind');
    }
    const cards = await app.api('GET', '/api/visitor/cards', { cookie: await app.login('visitor', 'visitor2026') });
    assert.deepEqual(cards.data.cards.map((c) => c.available), [true, true]);
  } finally {
    await app.close();
  }
});
