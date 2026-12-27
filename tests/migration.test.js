import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createDb } from '../src/db.js';

const NOW = '2026-01-01T00:00:00.000Z';

function insert(db, table, row) {
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...Object.values(row));
}

test('A version 1 database is upgraded once, with a backup and the same totals', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'furvice-test-migration-'));
  const file = path.join(dir, 'furvice.db');
  try {
    const old = new DatabaseSync(file);
    old.exec(fs.readFileSync(new URL('./fixtures/v1-schema.sql', import.meta.url), 'utf8'));
    insert(old, 'users', { id: 1, username: 'ana', display_name: 'Ana', password_hash: 'x', role: 'owner', created_at: NOW });
    insert(old, 'breeds', { id: 1, owner_id: 1, name: 'Persian', created_at: NOW });
    insert(old, 'litters', { id: 7, owner_id: 1, litter_name: 'First Litter', litter_date: '2026-01-01', parent_breeds: 'Persian', notes: 'Kept', created_at: NOW });
    for (const [id, litterId] of [[1, 7], [2, 7], [3, null]]) {
      insert(old, 'cats', {
        id, cat_code: `CAT-${id}`, owner_id: 1, litter_id: litterId, name: `Cat ${id}`, breed_id: 1, birth_date: '2025-06-01',
        placeholder_label: 'x', created_at: NOW, updated_at: NOW
      });
    }
    const tx = (row) => insert(old, 'transactions', {
      owner_id: 1, tx_type: 'Expense', category: 'Vet Care', payment_method: 'Cash', tx_date: '2026-01-02', created_at: NOW, updated_at: NOW, ...row
    });
    tx({ id: 1, amount_php: 100, grouping_mode: 'Litter', litter_id: 7 });
    tx({ id: 2, amount_php: 30, grouping_mode: 'Activity', activity_label: 'Food' });
    tx({ id: 3, amount_php: 20, cat_id: 3 });
    tx({ id: 4, amount_php: 5 });
    tx({ id: 5, amount_php: 900, tx_type: 'Income', category: 'Other Income' });
    for (const [id, catId, share] of [[1, 1, 50], [1, 2, 50], [2, 1, 15], [2, 3, 15]]) {
      insert(old, 'transaction_allocations', { transaction_id: id, cat_id: catId, allocated_amount_php: share });
    }
    old.close();

    createDb(file).close();
    const db = createDb(file); // opening it again must not upgrade twice
    const all = (sql) => db.prepare(sql).all().map((r) => ({ ...r }));

    assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.bak')).length, 1);
    assert.deepEqual(all('SELECT tx_type, SUM(amount_php) AS total FROM transactions GROUP BY tx_type ORDER BY tx_type'), [
      { tx_type: 'Expense', total: 155 }, { tx_type: 'Income', total: 900 }
    ]);
    assert.deepEqual(all('SELECT id, grouping_mode AS mode, group_id FROM transactions ORDER BY id'), [
      { id: 1, mode: 'Group of Cats', group_id: 7 },
      { id: 2, mode: 'Group of Cats', group_id: null },
      { id: 3, mode: 'One Cat', group_id: null },
      { id: 4, mode: 'Unassigned', group_id: null },
      { id: 5, mode: 'Unassigned', group_id: null }
    ]);
    assert.deepEqual(all('SELECT transaction_id AS t, SUM(allocated_amount_php) AS total FROM transaction_allocations GROUP BY t'), [
      { t: 1, total: 100 }, { t: 2, total: 30 }, { t: 3, total: 20 }
    ]);
    assert.deepEqual(all('SELECT group_name, notes FROM cat_groups'), [{ group_name: 'First Litter', notes: 'Kept' }]);
    assert.deepEqual(all('SELECT cat_id FROM cat_group_members ORDER BY cat_id'), [{ cat_id: 1 }, { cat_id: 2 }]);
    assert.ok(all('SELECT breed_name FROM cats').every((c) => c.breed_name === 'Persian'));
    // Version 3: every entry lands in the account of its payment method
    assert.deepEqual(all('SELECT name FROM accounts ORDER BY id'), [{ name: 'GCash' }, { name: 'Bank Transfer' }, { name: 'Cash' }]);
    assert.deepEqual(all('SELECT DISTINCT a.name FROM transactions t LEFT JOIN accounts a ON a.id = t.account_id'), [{ name: 'Cash' }]);
    assert.deepEqual(all('PRAGMA foreign_key_check'), []);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('40. A version 3 database keeps every id and centavo, and unclear refunds are flagged instead of guessed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'furvice-test-migration-'));
  const file = path.join(dir, 'furvice.db');
  try {
    const old = new DatabaseSync(file);
    old.exec(fs.readFileSync(new URL('./fixtures/v3-schema.sql', import.meta.url), 'utf8'));
    insert(old, 'users', { id: 1, username: 'ana', display_name: 'Ana', password_hash: 'x', role: 'owner', created_at: NOW });
    old.exec("UPDATE accounts SET opening_php = 100.1 WHERE kind = 'Cash'"); // the accounts themselves come with the owner
    assert.equal(old.prepare("SELECT id FROM accounts WHERE kind = 'Cash'").get().id, 3);
    for (const id of [1, 2]) {
      insert(old, 'cats', {
        id, cat_code: `CAT-${id}`, owner_id: 1, name: `Cat ${id}`, breed_name: 'Persian', birth_date: '2025-06-01', placeholder_label: 'x', created_at: NOW, updated_at: NOW
      });
      insert(old, 'reservations', {
        id, owner_id: 1, cat_id: id, buyer_name: `Buyer ${id}`, agreed_price_php: 5000, reservation_fee_php: 1000, status: 'Cancelled', reserved_at: '2026-01-01',
        refunded_amount_php: 1000, created_at: NOW, updated_at: NOW
      });
    }
    const tx = (row) => insert(old, 'transactions', {
      owner_id: 1, tx_type: 'Expense', category: 'Vet Care', payment_method: 'Cash', account_id: 3, tx_date: '2026-01-02', created_at: NOW, updated_at: NOW, ...row
    });
    tx({ id: 10, amount_php: 33.35, grouping_mode: 'All Cats' });
    insert(old, 'transaction_allocations', { transaction_id: 10, cat_id: 1, allocated_amount_php: 16.68 });
    insert(old, 'transaction_allocations', { transaction_id: 10, cat_id: 2, allocated_amount_php: 16.67 });
    tx({ id: 11, amount_php: 1000, category: 'Refund' });
    tx({ id: 12, amount_php: 1000, category: 'Refund' });
    // Only the first cancellation says which entry was its refund
    for (const [id, after] of [[1, { refund_tx_id: 11 }], [2, {}]]) {
      insert(old, 'audit_logs', { owner_id: 1, entity_type: 'reservation', entity_id: id, action: 'REFUND_CANCEL', after_json: JSON.stringify(after), created_at: NOW });
    }
    insert(old, 'planned_payments', {
      id: 1, owner_id: 1, name: 'Rent', entry: JSON.stringify({ tx_type: 'Expense', category: 'Vet Care', amount_php: 5, account_id: 3 }), frequency: 'Monthly', every: 1,
      start_date: '2025-10-31', done_count: 3, is_automatic: 1, created_at: NOW
    });
    tx({ id: 13, amount_php: 5, tx_date: '2025-10-31', planned_id: 1 });
    old.close();

    createDb(file).close();
    const db = createDb(file);
    const all = (sql) => db.prepare(sql).all().map((r) => ({ ...r }));
    assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.bak')).length, 1);
    assert.deepEqual(all('SELECT id, amount_php, account_id FROM transactions ORDER BY id'), [
      { id: 10, amount_php: 33.35, account_id: 3 }, { id: 11, amount_php: 1000, account_id: 3 }, { id: 12, amount_php: 1000, account_id: 3 }, { id: 13, amount_php: 5, account_id: 3 }
    ]);
    assert.deepEqual(all('SELECT cat_id, allocated_amount_php AS php FROM transaction_allocations ORDER BY cat_id'), [{ cat_id: 1, php: 16.68 }, { cat_id: 2, php: 16.67 }]);
    assert.deepEqual(all('SELECT reservation_id, linked_transaction_id AS tx, amount_centavos AS cents FROM reservation_refunds'), [{ reservation_id: 1, tx: 11, cents: 100000 }]);
    assert.deepEqual(all('SELECT kind, entity_id FROM review_items'), [{ kind: 'refund-link', entity_id: 2 }]);
    // Version 5: the accounts stay as they are. Only owners added from now on start with a single one.
    assert.deepEqual(all('SELECT name, opening_php FROM accounts ORDER BY id'), [
      { name: 'GCash', opening_php: 0 }, { name: 'Bank Transfer', opening_php: 0 }, { name: 'Cash', opening_php: 100.1 }
    ]);
    insert(db, 'users', { id: 2, username: 'bea', display_name: 'Bea', password_hash: 'x', role: 'owner', created_at: NOW });
    assert.deepEqual(all('SELECT name FROM accounts WHERE owner_id = 2'), [{ name: 'Main Account' }]);
    // Handled dates are not recorded again, and only the entry on its exact date is linked
    assert.deepEqual(all("SELECT effective_due_date AS due, transaction_id AS tx, is_legacy FROM planned_occurrences WHERE state = 'Recorded' ORDER BY ordinal"), [
      { due: '2025-10-31', tx: 13, is_legacy: 0 }, { due: '2025-11-30', tx: null, is_legacy: 1 }, { due: '2025-12-31', tx: null, is_legacy: 1 }
    ]);
    assert.equal(all("SELECT MIN(effective_due_date) AS due FROM planned_occurrences WHERE state = 'Pending'")[0].due, '2026-01-31');
    assert.deepEqual(all('PRAGMA foreign_key_check'), []);
    assert.deepEqual(all('PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
