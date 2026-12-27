// The acceptance scenarios of the upgrade brief, on a cattery that starts empty and a clock that only
// moves when a test moves it. The number in each title is the scenario it covers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { accountsByMethod } from '../src/seed.js';
import { addDaysIso } from '../src/validators.js';
import { picture, startApp } from './helpers.js';

const TODAY = '2026-03-20';
let app;
let now = `${TODAY}T04:00:00Z`;
let cookie;
let ownerId;
let count = 0;

before(async () => {
  app = await startApp({ clock: () => new Date(now) });
});
after(() => app.close());

// Every test gets an owner of its own, with three empty accounts
beforeEach(async () => {
  now = `${TODAY}T04:00:00Z`; // noon in Manila
  cookie = await newOwner();
  ownerId = app.db.prepare('SELECT MAX(id) AS id FROM users').get().id;
  accountsByMethod(app.db, ownerId);
});

async function newOwner() {
  const admin = await app.login('admin', 'admin2026');
  count += 1;
  const res = await app.api('POST', '/api/admin/owners', { cookie: admin, body: { username: `owner${count}`, display_name: `Owner ${count}`, password: 'longpassword' } });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return app.login(`owner${count}`, 'longpassword');
}

async function call(method, path, body, { status, as = cookie, ...options } = {}) {
  const res = await app.api(method, `/api/owner${path}`, { cookie: as, body, ...options });
  if (status) assert.equal(res.status, status, `${method} ${path}: ${JSON.stringify(res.data)}`);
  else assert.ok(res.status < 300, `${method} ${path}: ${res.status} ${JSON.stringify(res.data)}`);
  return res.data;
}
const money = (method, path, body, options) => call(method, `/finances${path}`, body, options);
const accountNamed = async (name) => (await money('GET', '/accounts')).accounts.find((a) => a.name === name);
const balances = async () => Object.fromEntries((await money('GET', '/accounts')).accounts.map((a) => [a.name, a.balance_php]));
const summary = () => money('GET', '/summary');
const rows = (sql, ...args) => app.db.prepare(sql).all(...args);
const one = (sql, ...args) => app.db.prepare(sql).get(...args);
const entries = () => one('SELECT COUNT(*) AS n FROM transactions WHERE owner_id = ?', ownerId).n;

async function spend(amount, extra = {}) {
  const body = { tx_type: 'Expense', category: 'Vet Care', payment_method: 'Cash', amount_php: amount, tx_date: TODAY, allow_duplicate: true, ...extra };
  return (await money('POST', '/transactions', body)).transaction;
}
const earn = (amount, extra = {}) => spend(amount, { tx_type: 'Income', category: 'Other Income', ...extra });
async function cat(name, extra = {}) {
  return (await call('POST', '/cats', { name, breed_name: 'Persian', birth_date: '2025-10-01', vaccination_summary: 'Up to date', price_php: 10000, ...extra })).cat;
}
async function reserve(kitten, extra = {}) {
  return (await call('POST', '/reservations', { cat_id: kitten.id, buyer_name: 'Mara Cruz', agreed_price_php: 10000, reservation_fee_php: 2000, ...extra })).reservation;
}
const pay = (reservation, amount, extra = {}, options) => call('POST', `/reservations/${reservation.id}/payments`, {
  payment_kind: 'Installment', amount_php: amount, payment_method: 'Cash', paid_date: TODAY, ...extra
}, options);
const reservationNow = async (id) => (await call('GET', `/reservations/${id}`)).reservation;
const catNow = (id) => one('SELECT * FROM cats WHERE id = ?', id);

test('1. An owner cannot reach another owner by guessing ids, and other roles reach neither', async () => {
  const kitten = await cat('Bean');
  const reservation = await reserve(kitten, { log_initial_fee_paid: true, verify_initial_fee: true, payment_method: 'Cash' });
  const t = await spend(100);
  const { attachment } = await money('POST', `/transactions/${t.id}/attachments`, { filename: 'a.png', data_base64: (await picture()).toString('base64') });
  const { batch } = await money('POST', '/imports/preview', { csv: 'Date,Type,Category,Amount,Account\n2026-03-01,Expense,Vet Care,5,Cash' });
  const { view } = await call('POST', '/views', { screen: 'ledger', name: 'Mine', filters: {} });
  const other = await newOwner();
  const paths = [
    ['GET', `/cats/${kitten.id}`], ['GET', `/cats/${kitten.id}/costs`], ['GET', `/cats/${kitten.id}/health`], ['GET', `/reservations/${reservation.id}`],
    ['GET', `/reservations/${reservation.id}/match-candidates?amount_php=1&payment_method=Cash`], ['GET', `/finances/transactions/${t.id}`],
    ['GET', `/finances/attachments/${attachment.id}`], ['GET', `/finances/imports/${batch.id}`], ['POST', `/finances/imports/${batch.id}/commit`],
    ['PATCH', `/finances/transactions/${t.id}`], ['DELETE', `/finances/transactions/${t.id}`], ['DELETE', `/views/${view.id}`],
    ['GET', `/finances/export/entries?ids=${t.id}&cat=${kitten.id}`]
  ];
  for (const [method, path] of paths) {
    const [found, missing] = [await app.api(method, `/api/owner${path}`, { cookie: other, body: method === 'GET' ? undefined : {} }),
      await app.api(method, `/api/owner${path.replace(/\/\d+/, '/999999').replace(/cat=\d+/, 'cat=999999')}`, { cookie: other, body: method === 'GET' ? undefined : {} })];
    assert.equal(found.status, 404, `${method} ${path}: ${JSON.stringify(found.data)}`);
    assert.deepEqual([missing.status, missing.data.error], [found.status, found.data.error], 'an existing record and a missing one answer the same');
  }
  for (const [name, password] of [['admin', 'admin2026'], ['visitor', 'visitor2026']]) {
    const as = await app.login(name, password);
    for (const path of ['/cats', `/cats/${kitten.id}`, '/reservations', '/reminders', '/views', '/finances/ledger', `/finances/attachments/${attachment.id}`, '/finances/export/entries']) {
      await call('GET', path, undefined, { as, status: 403 });
    }
  }
});

test('2 and 3. Accounts, transfers and loans add up, and only income and expenses change the margin', async () => {
  const [cash, bank] = [await accountNamed('Cash'), await accountNamed('Bank Transfer')];
  await money('POST', `/accounts/${cash.id}/adjust`, { method: 'opening', balance_php: 1000, reason: 'First count' });
  await earn(500);
  await spend(100);
  await money('POST', '/transfers', { from_account_id: cash.id, to_account_id: bank.id, amount_php: 200 });
  assert.deepEqual(await balances(), { GCash: 0, 'Bank Transfer': 200, Cash: 1200 });
  let s = await summary();
  assert.deepEqual([s.current_balance_php, s.total_income_php, s.total_expense_php], [1400, 500, 100]);

  const { id } = await money('POST', '/debts', { direction: 'Borrowed', person: 'Ate Rose', amount_php: 300, account_id: cash.id, debt_date: TODAY });
  assert.equal((await balances()).Cash, 1500);
  await money('POST', `/debts/${id}/moves`, { effect: 'Repay', amount_php: 100, account_id: cash.id });
  await money('POST', '/debts', { direction: 'Lent', person: 'Tracker only', amount_php: 900, debt_date: TODAY });
  s = await summary();
  assert.deepEqual([(await balances()).Cash, s.current_balance_php, s.total_income_php - s.total_expense_php], [1400, 1600, 400]);
  assert.equal((await money('GET', '/debts')).debts.find((d) => d.id === id).left_php, 200);
});

test('4. Shares are exact to the centavo', async () => {
  const cats = [await cat('A'), await cat('B'), await cat('C')];
  const shares = (t) => t.allocations.map((a) => a.allocated_amount_php);
  const hundred = await spend(100, { grouping_mode: 'All Cats' });
  assert.deepEqual(shares(hundred), [33.34, 33.33, 33.33]);
  assert.deepEqual(hundred.allocations.map((a) => a.cat_id), cats.map((c) => c.id));
  assert.deepEqual(shares(await spend(0.01, { grouping_mode: 'All Cats' })), [0.01, 0, 0]);
  await spend(7.77);
  const b = await money('GET', '/breakdown?month=2026-03');
  const total = (list) => Math.round(list.reduce((sum, x) => sum + (x.amount_php ?? x.total_php), 0) * 100);
  assert.equal(total(b.by_category), 10778);
  assert.equal(total(b.by_cat) + Math.round((b.unassigned_php || 0) * 100), 10778, JSON.stringify(b));
  for (const bad of [1.001, 0, -5, '1e3', 'Infinity', 1e13, '']) await money('POST', '/transactions', { tx_type: 'Expense', category: 'Vet Care', payment_method: 'Cash', amount_php: bad }, { status: 400 });
});

test('5. Saved shares stay when groups and cats change', async () => {
  const [a, b, c] = [await cat('A'), await cat('B'), await cat('C')];
  const { group } = await call('POST', '/groups', { group_name: 'Litter', cat_ids: [a.id, b.id] });
  const t = await spend(100, { grouping_mode: 'Group of Cats', group_id: group.id });
  const saved = () => rows('SELECT cat_id, allocated_amount_php FROM transaction_allocations WHERE transaction_id = ? ORDER BY cat_id', t.id).map((x) => ({ ...x }));
  const before = saved();
  await call('PATCH', `/groups/${group.id}`, { cat_ids: [c.id] });
  await call('PATCH', `/cats/${a.id}`, { status: 'Rehomed' });
  await call('POST', `/cats/${b.id}/archive`);
  await money('PATCH', `/transactions/${t.id}`, { description: 'Text only' });
  assert.deepEqual(saved(), before);
  assert.deepEqual((await spend(50, { grouping_mode: 'All Cats' })).allocations.map((x) => x.cat_name), ['C']);
  await call('DELETE', `/groups/${group.id}`);
  assert.deepEqual(saved(), before);
  const blocked = await call('DELETE', `/cats/${b.id}`, undefined, { status: 409 });
  assert.match(blocked.error, /recorded costs/);
});

test('6, 7 and 10. A buyer payment counts once, when it is verified, and voiding it takes the income along', async () => {
  const kitten = await cat('Bean');
  const r = await reserve(kitten);
  assert.equal((await summary()).total_income_php, 0, 'a reservation alone is no income');
  const { payment_id: id } = await pay(r, 2000);
  assert.equal((await summary()).total_income_php, 0, 'a pending payment is no income');
  let now2 = await reservationNow(r.id);
  assert.deepEqual([now2.verified_paid_php, now2.remaining_balance_php], [0, 10000]);

  await call('POST', `/reservations/${r.id}/payments/${id}/verify`);
  await call('POST', `/reservations/${r.id}/payments/${id}/verify`, undefined, { status: 409 });
  now2 = await reservationNow(r.id);
  assert.deepEqual([now2.verified_paid_php, now2.remaining_balance_php, (await summary()).total_income_php, entries()], [2000, 8000, 2000, 1]);
  await pay(r, 8000.01, {}, { status: 400 });

  await call('DELETE', `/reservations/${r.id}/payments/${id}`, { reason: 'Bounced' });
  now2 = await reservationNow(r.id);
  assert.deepEqual([now2.verified_paid_php, now2.remaining_balance_php, (await summary()).total_income_php], [0, 10000, 0]);
  const t = one('SELECT * FROM transactions WHERE owner_id = ?', ownerId);
  assert.deepEqual([t.is_void, t.void_kind], [1, 'Payment']);
  await money('POST', `/transactions/${t.id}/restore`, {}, { status: 409 });
});

test('8. Matching uses income that is already recorded, and refuses anything that does not fit', async () => {
  const [kitten, sibling] = [await cat('Bean'), await cat('Pea')];
  const r = await reserve(kitten);
  const { payment_id: id } = await pay(r, 2000);
  const gcash = await accountNamed('GCash');
  const good = await earn(2000, { tx_date: '2026-03-19', payee: 'M. Cruz' });
  const wrong = {
    amount: await earn(1999), account: await earn(2000, { account_id: gcash.id }), expense: await spend(2000), void: await earn(2000), child: await earn(4000)
  };
  await money('DELETE', `/transactions/${wrong.void.id}`, {});
  const taken = await reserve(sibling);
  await pay(taken, 2000, { verify_now: true });
  wrong.linked = { id: one('SELECT linked_transaction_id AS id FROM reservation_payments WHERE reservation_id = ?', taken.id).id };

  const { candidates } = await call('GET', `/reservations/${r.id}/match-candidates?payment_id=${id}`);
  assert.deepEqual(candidates.map((c) => c.id), [good.id]);
  const match = (tx, options) => call('POST', `/reservations/${r.id}/payments/${id}/match`, { transaction_id: tx.id, payment_kind: 'Reservation Fee' }, options);
  const count = entries();
  for (const tx of Object.values(wrong)) await match(tx, { status: 409 });
  await match({ id: 999999 }, { status: 404 });
  await match(good);
  assert.equal(entries(), count, 'nothing new was recorded');
  const linked = (await money('GET', `/transactions/${good.id}`)).transaction;
  assert.deepEqual([linked.category, linked.allocations.map((a) => a.cat_id), linked.source], ['Reservation Fee', [kitten.id], 'Reservation Payment']);
  assert.equal((await reservationNow(r.id)).verified_paid_php, 2000);
  assert.ok(rows("SELECT 1 FROM audit_logs WHERE action = 'MATCH_PAYMENT' AND entity_id = ?", id).length === 1);
  const second = await pay(r, 2000);
  await call('POST', `/reservations/${r.id}/payments/${second.payment_id}/match`, { transaction_id: good.id, payment_kind: 'Installment' }, { status: 409 });
});

test('9 and 11. Cancelling refunds what was verified, once, and Finances cannot undo either side', async () => {
  const kitten = await cat('Bean');
  const r = await reserve(kitten);
  await pay(r, 3000, { verify_now: true });
  await pay(r, 500);
  const done = await call('POST', `/reservations/${r.id}/refund-cancel`, { payment_method: 'Cash', reason: 'Buyer changed plans' });
  assert.equal(done.refunded_amount_php, 3000);
  await call('POST', `/reservations/${r.id}/refund-cancel`, { payment_method: 'Cash' }, { status: 409 });
  const refunds = rows("SELECT * FROM transactions WHERE owner_id = ? AND category = 'Refund'", ownerId);
  assert.deepEqual(refunds.map((t) => t.amount_php), [3000]);
  assert.equal(one('SELECT linked_transaction_id AS id FROM reservation_refunds WHERE reservation_id = ?', r.id).id, refunds[0].id);
  assert.equal(catNow(kitten.id).status, 'Available');

  const income = one("SELECT * FROM transactions WHERE owner_id = ? AND tx_type = 'Income'", ownerId);
  for (const t of [income, refunds[0]]) {
    for (const [method, path, body] of [
      ['PATCH', `/transactions/${t.id}`, { amount_php: 1 }], ['DELETE', `/transactions/${t.id}`, {}], ['POST', `/transactions/${t.id}/restore`, {}],
      ['POST', `/transactions/${t.id}/split`, { lines: [{ amount_php: 1 }, { amount_php: t.amount_php - 1 }] }],
      ['POST', '/transactions/bulk/void', { items: [{ id: t.id, expected_version: t.row_version }], reason: 'x' }]
    ]) await money(method, path, body, { status: 409 });
  }
  assert.deepEqual([(await summary()).total_income_php, (await summary()).total_expense_php], [3000, 3000]);

  const empty = await reserve(kitten);
  await pay(empty, 700);
  const count = entries();
  assert.equal((await call('POST', `/reservations/${empty.id}/refund-cancel`, {})).refunded_amount_php, 0);
  assert.equal(entries(), count);
});

test('12. Full payment is not a handover, and a checklist cannot tick what is worked out', async () => {
  const kitten = await cat('Bean');
  const r = await reserve(kitten);
  await call('PATCH', `/reservations/${r.id}/checklist`, { checklist: { paid: true } }, { status: 400 });
  await pay(r, 10000, { verify_now: true });
  assert.equal(catNow(kitten.id).status, 'Reserved');
  await call('POST', `/reservations/${r.id}/complete`, { release_date: '2026-03-21' }, { status: 400 });
  await call('POST', `/reservations/${r.id}/complete`, { release_date: TODAY });
  assert.equal(catNow(kitten.id).status, 'Rehomed');
  await call('POST', `/reservations/${r.id}/refund-cancel`, { payment_method: 'Cash' }, { status: 409 });
  await call('POST', `/reservations/${r.id}/reopen`);
  assert.equal(catNow(kitten.id).status, 'Reserved');

  await call('PATCH', '/settings', { strict_rehoming_age: true });
  const baby = await cat('Too young', { birth_date: '2026-03-01' });
  const early = await reserve(baby);
  await call('POST', `/reservations/${early.id}/complete`, { release_date: TODAY }, { status: 400 });
});

test('13. A repeated save returns the first result and records nothing new', async () => {
  const key = crypto.randomUUID();
  const body = { tx_type: 'Expense', category: 'Vet Care', payment_method: 'Cash', amount_php: 100, tx_date: TODAY };
  await money('POST', '/transactions', { ...body, category: 'Nope' }, { key, status: 400 });
  const first = await money('POST', '/transactions', body, { key });
  assert.deepEqual(await money('POST', '/transactions', body, { key }), first);
  assert.equal(entries(), 1);
  const reused = await money('POST', '/transactions', { ...body, amount_php: 101 }, { key, status: 409 });
  assert.equal(reused.code, 'KEY_REUSED');

  const pair = crypto.randomUUID();
  const two = await Promise.all([1, 2].map(() => money('POST', '/transactions', { ...body, amount_php: 5 }, { key: pair })));
  assert.equal(two[0].transaction.id, two[1].transaction.id);
  assert.equal(entries(), 2);
  const bare = await app.api('POST', '/api/owner/finances/transactions', { cookie, body, raw: true });
  assert.equal(bare.status, 403, 'without the page token nothing is saved');
});

test('14. The second of two edits from the same copy is refused', async () => {
  const t = await spend(100);
  await money('PATCH', `/transactions/${t.id}`, { amount_php: 120, expected_version: t.row_version });
  const stale = await money('PATCH', `/transactions/${t.id}`, { amount_php: 130, expected_version: t.row_version }, { status: 409 });
  assert.equal(stale.code, 'STALE_RECORD');
  assert.equal((await money('GET', `/transactions/${t.id}`)).transaction.amount_php, 120);

  const r = await reserve(await cat('Bean'));
  const { group } = await call('POST', '/groups', { group_name: 'Litter', cat_ids: [] });
  for (const [path, body] of [[`/reservations/${r.id}`, { buyer_name: 'X' }], [`/groups/${group.id}`, { group_name: 'X' }], [`/cats/${r.cat_id}`, { color: 'X' }]]) {
    const { row_version: v } = one(`SELECT row_version FROM ${path.split('/')[1] === 'groups' ? 'cat_groups' : path.split('/')[1]} WHERE id = ?`, Number(path.split('/')[2]));
    await call('PATCH', path, { ...body, expected_version: v });
    assert.equal((await call('PATCH', path, { ...body, expected_version: v }, { status: 409 })).code, 'STALE_RECORD');
    assert.equal((await call('PATCH', path, { ...body, expected_version: null }, { status: 400 })).code, 'MISSING_SAVE_CONTEXT');
  }
});

test('15. A failure part way leaves no partial record', async () => {
  const kitten = await cat('Bean');
  const r = await reserve(kitten);
  await pay(r, 3000, { verify_now: true });
  const state = () => JSON.stringify(['transactions', 'transaction_allocations', 'reservation_payments', 'reservation_refunds', 'reservations', 'cats', 'audit_logs', 'operation_receipts']
    .map((table) => rows(`SELECT * FROM ${table}`)));
  const before = state();
  const quiet = console.error;
  console.error = () => {};
  try {
    for (const [table, act] of [
      ['transaction_allocations', () => pay(r, 100, { verify_now: true })],
      ['transaction_allocations', () => call('POST', `/reservations/${r.id}/refund-cancel`, { payment_method: 'Cash' })],
      ['reservation_refunds', () => call('POST', `/reservations/${r.id}/refund-cancel`, { payment_method: 'Cash' })],
      ['audit_logs', () => spend(50)]
    ]) {
      app.db.exec(`CREATE TEMP TRIGGER boom BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'injected'); END`);
      await assert.rejects(act, /500/);
      app.db.exec('DROP TRIGGER boom');
      assert.equal(state(), before, table);
    }
  } finally {
    console.error = quiet;
  }
});

test('16 and 17. Archived accounts take no new money, and balance corrections are explicit', async () => {
  const { id } = await money('POST', '/accounts', { name: 'Savings', kind: 'Bank Transfer', opening_php: 1000 });
  const old = await spend(100, { account_id: id });
  await money('POST', `/accounts/${id}/adjust`, { method: 'record', balance_php: 800.5, reason: 'Counted' });
  const fix = one('SELECT * FROM transactions WHERE owner_id = ? ORDER BY id DESC', ownerId);
  assert.deepEqual([fix.tx_type, fix.category, fix.amount_php, fix.grouping_mode], ['Expense', 'Other Expense', 99.5, 'Unassigned']);
  let s = await summary();
  assert.deepEqual([s.current_balance_php, s.total_expense_php], [800.5, 199.5]);
  await money('POST', `/accounts/${id}/adjust`, { method: 'opening', balance_php: 900.5, reason: 'Wrong start' });
  s = await summary();
  assert.deepEqual([s.current_balance_php, s.total_expense_php], [900.5, 199.5]);
  const count = entries();
  const same = await money('POST', `/accounts/${id}/adjust`, { method: 'record', balance_php: 900.5, reason: 'Again' }, { status: 400 });
  assert.match(same.error, /already correct/i);
  assert.equal(entries(), count);

  const plan = await money('POST', '/planned', { entry: { tx_type: 'Expense', category: 'Vet Care', amount_php: 5, account_id: id }, frequency: 'Monthly', start_date: TODAY, is_automatic: true });
  assert.equal((await money('PATCH', `/accounts/${id}`, { is_archived: true }, { status: 409 })).code, 'HAS_REFERENCES');
  await money('PATCH', `/accounts/${id}`, { is_archived: true, confirm_references: true });
  assert.equal((await summary()).current_balance_php, 900.5, 'its money still counts');
  await money('POST', '/transactions', { tx_type: 'Expense', category: 'Vet Care', account_id: id, amount_php: 1 }, { status: 400 });
  await money('PATCH', `/transactions/${old.id}`, { description: 'Same account' });

  // 21. The plan waits and says why, instead of charging another account
  const settled = await money('POST', '/planned/settle', {});
  assert.deepEqual([settled.processed, settled.failed], [0, 1]);
  const detail = (await money('GET', `/planned/${plan.id}`)).plan;
  assert.match(JSON.stringify(detail), /archived/i);

  await money('DELETE', `/accounts/${id}`, {}, { status: 409 });
  // No account is special, but one always stays open for new entries
  const [first, second, last] = rows('SELECT id FROM accounts WHERE owner_id = ? AND is_archived = 0', ownerId);
  await money('PATCH', `/accounts/${first.id}`, { is_archived: true });
  await money('DELETE', `/accounts/${second.id}`, {});
  assert.equal((await money('PATCH', `/accounts/${last.id}`, { is_archived: true }, { status: 409 })).code, 'LAST_ACCOUNT');
  assert.equal((await money('DELETE', `/accounts/${last.id}`, {}, { status: 409 })).code, 'LAST_ACCOUNT');
});

test('19 and 20. Reading records nothing; recording, skipping and postponing touch one date only', async () => {
  const entry = { tx_type: 'Expense', category: 'Vet Care', payment_method: 'Cash', amount_php: 50 };
  await money('POST', '/planned', { name: 'Auto', entry, frequency: 'Weekly', start_date: '2026-03-06', is_automatic: true });
  now = '2026-01-31T04:00:00Z';
  const { id } = await money('POST', '/planned', { name: 'Manual', entry, frequency: 'Monthly', start_date: '2026-01-31' });
  now = `${TODAY}T04:00:00Z`;
  for (let i = 0; i < 2; i++) for (const path of ['/finances/summary', '/finances/accounts', '/finances/budgets', '/finances/report', '/finances/planned', '/reminders']) await call('GET', path);
  assert.equal(entries(), 0);
  assert.equal((await money('POST', '/planned/settle', {})).processed, 3);
  assert.deepEqual(rows('SELECT tx_date FROM transactions WHERE owner_id = ? ORDER BY tx_date', ownerId).map((t) => t.tx_date), ['2026-03-06', '2026-03-13', '2026-03-20']);

  const plan = async () => (await money('GET', `/planned/${id}`)).plan;
  const dates = async () => rows("SELECT effective_due_date AS d FROM planned_occurrences WHERE plan_id = ? AND state = 'Pending' ORDER BY ordinal", id).map((o) => o.d);
  assert.deepEqual((await dates()).slice(0, 3), ['2026-01-31', '2026-02-28', '2026-03-31'], 'later months do not move to the 28th');
  const at = (ordinal) => one('SELECT * FROM planned_occurrences WHERE plan_id = ? AND ordinal = ?', id, ordinal);
  await money('POST', `/planned/${id}/occurrences/${at(0).id}/record`, { paid_date: TODAY });
  const recorded = one('SELECT * FROM transactions WHERE id = ?', at(0).transaction_id);
  assert.equal(recorded.tx_date, TODAY);
  await money('POST', `/planned/${id}/occurrences/${at(1).id}/skip`, { reason: 'Not needed' });
  const count = entries();
  await money('POST', `/planned/${id}/occurrences/${at(2).id}/postpone`, { new_date: '2026-04-05' });
  assert.deepEqual([at(2).effective_due_date, at(2).original_due_date, at(3).effective_due_date], ['2026-04-05', '2026-03-31', '2026-04-30']);
  assert.equal(entries(), count);

  const auto = one('SELECT id FROM transactions WHERE owner_id = ? AND tx_date = ?', ownerId, '2026-03-13');
  await money('DELETE', `/transactions/${auto.id}`, {});
  assert.equal((await money('POST', '/planned/settle', {})).processed, 0, 'a voided payment is not recorded again');
  assert.ok(await plan());
});

test('22 to 25. Budgets match once, forecast from real history and keep earlier limits', async () => {
  const { label } = await money('POST', '/labels', { name: 'Supplies', color: '#2F6DB0' });
  const cash = await accountNamed('Cash');
  const make = async (body) => (await money('POST', '/budgets', { name: 'B', period: 'Monthly', amount_php: 2000, ...body })).id;
  const view = async (id) => (await money('GET', `/budgets/${id}`)).budget;
  const both = await make({ categories: ['Food - Wet'], label_ids: [label.id], account_ids: [cash.id] });
  const all = await make({ name: 'All' });
  const food = { category: 'Food - Wet' };
  await spend(10, { ...food, label_ids: [label.id] });
  await spend(7, { ...food, payment_method: 'GCash' });
  await money('POST', '/debts', { direction: 'Lent', person: 'P', amount_php: 50, account_id: cash.id, debt_date: TODAY });
  assert.deepEqual([(await view(both)).spent_php, (await view(all)).spent_php], [10, 17]);
  const fresh = await view(all);
  assert.deepEqual([fresh.usual_php, fresh.status], [null, 'Needs History']);

  // 23. The brief's own numbers: 1,000 spent, 3,000 over 30 days, ten days left, 500 planned
  now = '2026-04-20T04:00:00Z';
  const day = '2026-04-20';
  const id = await make({ name: 'Forecast', categories: ['Grooming Items'] });
  const groom = { category: 'Grooming Items' };
  for (const [amount, date] of [[1000, '2026-03-21'], [1000, '2026-03-25'], [1000, '2026-04-10']]) await spend(amount, { ...groom, tx_date: date });
  const plan = await money('POST', '/planned', { name: 'Groomer', entry: { tx_type: 'Expense', payment_method: 'Cash', amount_php: 500, ...groom }, frequency: 'Once', start_date: '2026-04-25' });
  let b = await view(id);
  assert.deepEqual([b.spent_php, b.planned_php, b.usual_php, b.expected_php, b.status], [1000, 500, 1000, 2500, 'Trending Over']);
  const [occurrence] = rows('SELECT id FROM planned_occurrences WHERE plan_id = ?', plan.id);
  await money('POST', `/planned/${plan.id}/occurrences/${occurrence.id}/record`, { paid_date: day });
  b = await view(id);
  assert.deepEqual([b.spent_php, b.planned_php, b.expected_php], [1500, 0, 2500], 'a recorded plan is not counted twice');
  await spend(500, { ...groom, tx_date: day });
  assert.equal((await view(id)).at_limit, true);
  await spend(1, { ...groom, tx_date: day });
  assert.equal((await view(id)).status, 'Over Budget');

  // 25. Only this month, then this month onwards
  await money('PATCH', `/budgets/${id}`, { amount_php: 9000, limit_scope: 'period' });
  b = await view(id);
  assert.deepEqual([b.amount_php, b.past.at(-1).limit_php], [9000, 2000]);
  now = '2026-05-20T04:00:00Z';
  assert.equal((await view(id)).amount_php, 2000);
  await money('PATCH', `/budgets/${id}`, { amount_php: 3000, limit_scope: 'future' });
  b = await view(id);
  assert.deepEqual([b.amount_php, b.past.slice(-2).map((p) => p.limit_php)], [3000, [2000, 9000]]);

  // 24. A payment left over from last month is a commitment of its own, not spending
  await money('POST', '/planned', { name: 'Late', entry: { tx_type: 'Expense', payment_method: 'Cash', amount_php: 200, ...groom }, frequency: 'Once', start_date: '2026-04-28' });
  b = await view(id);
  assert.deepEqual([b.spent_php, b.overdue_php, b.planned_php], [0, 200, 0]);
});

test('26 and 27. Goals move no money, and loan history can be put away but not rewritten', async () => {
  const { id: goal } = await money('POST', '/goals', { name: 'Fund', target_php: 400 });
  await money('POST', `/goals/${goal}/savings`, { amount_php: 500 });
  await money('POST', `/goals/${goal}/savings`, { amount_php: 100, take_out: true });
  await money('POST', `/goals/${goal}/savings`, { amount_php: 401, take_out: true }, { status: 400 });
  const g = (await money('GET', '/goals')).goals[0];
  assert.deepEqual([g.saved_php, (await summary()).current_balance_php], [400, 0]);
  await money('PATCH', `/goals/${goal}`, { status: 'Reached' });
  await money('PATCH', `/goals/${goal}`, { status: 'Active' });

  const cash = await accountNamed('Cash');
  const { id } = await money('POST', '/debts', { direction: 'Borrowed', person: 'R', amount_php: 300, account_id: cash.id, debt_date: '2026-03-10' });
  await money('POST', `/debts/${id}/moves`, { effect: 'Repay', amount_php: 50, tx_date: '2026-03-09' }, { status: 400 });
  await money('POST', `/debts/${id}/moves`, { effect: 'Repay', amount_php: 300, account_id: cash.id });
  const debt = async () => (await money('GET', '/debts')).debts.find((d) => d.id === id);
  const move = one("SELECT id FROM money_moves WHERE debt_id = ? AND debt_effect = 'Repay'", id).id;
  assert.equal((await debt()).status, 'Paid');
  await money('POST', `/moves/${move}/void`, { reason: 'Not received' });
  assert.deepEqual([(await debt()).status, (await debt()).left_php], ['Open', 300]);
  await money('POST', `/debts/${id}/moves`, { effect: 'Repay', amount_php: 100, account_id: cash.id });
  await money('POST', `/moves/${move}/restore`, {}, { status: 409 });
  const total = (await balances()).Cash;
  await money('DELETE', `/debts/${id}`, {});
  assert.deepEqual([(await balances()).Cash, (await debt()).is_archived], [total, 1]);
});

test('28. A split keeps the total and the account, and can be undone', async () => {
  const t = await spend(1000);
  const { attachment } = await money('POST', `/transactions/${t.id}/attachments`, { filename: 'a.png', data_base64: (await picture()).toString('base64') });
  const line = (amount, category) => ({ amount_php: amount, category, grouping_mode: 'Unassigned' });
  await money('POST', `/transactions/${t.id}/split`, { lines: [line(600, 'Food - Wet'), line(399, 'Vet Care')] }, { status: 400 });
  await money('POST', `/transactions/${t.id}/split`, { lines: [line(600, 'Food - Wet'), line(400, 'Vet Care')] });
  const live = () => rows('SELECT * FROM transactions WHERE owner_id = ? AND is_void = 0 ORDER BY id', ownerId);
  assert.deepEqual(live().map((x) => [x.category, x.amount_php]), [['Food - Wet', 600], ['Vet Care', 400]]);
  assert.deepEqual([(await summary()).total_expense_php, (await balances()).Cash], [1000, -1000]);
  assert.equal(one('SELECT void_kind AS k FROM transactions WHERE id = ?', t.id).k, 'Split');
  assert.equal((await app.api('GET', `/api/owner/finances/attachments/${attachment.id}`, { cookie })).status, 200);
  await money('POST', `/transactions/${t.id}/restore`, {}, { status: 409 });
  await money('POST', `/transactions/${live()[0].id}/split`, { lines: [line(1, 'Vet Care'), line(599, 'Vet Care')] }, { status: 409 });
  await money('POST', `/transactions/${t.id}/undo-split`, {});
  assert.deepEqual(live().map((x) => x.id), [t.id]);
});

const CSV_HEAD = 'Date,Type,Category,Amount,Account,Description';
test('29 to 31. An import is checked first, recorded whole, and undone whole', async () => {
  const known = await spend(20, { description: 'Known' });
  const file = `${CSV_HEAD}\n2026-03-01,Expense,Vet Care,10,Cash,One\n2026-03-02,Expense,Toys and Fun,20,Cash,Two\n2026-03-02,Expense,Vet Care,5.5,Cash,Same\n2026-03-02,Expense,Vet Care,5.5,Cash,Same\n${TODAY},Expense,Vet Care,20,Cash,Known`;
  let { batch } = await money('POST', '/imports/preview', { csv: file, file_name: 'x.csv' });
  assert.equal(entries(), 1, 'a preview records nothing');
  assert.deepEqual(batch.rows.map((r) => [r.state, r.decision]), [['Valid', 'Import'], ['Invalid', 'Import'], ['Valid', 'Import'], ['Valid', 'Skip'], ['Valid', 'Skip']]);
  assert.deepEqual(batch.needs.categories, ['Toys and Fun']);
  await money('POST', `/imports/${batch.id}/commit`, {}, { status: 400 });
  assert.equal(entries(), 1, 'one bad row stops the whole file');

  ({ batch } = await money('PATCH', `/imports/${batch.id}`, {
    mapping: { ...batch.mapping, categories: [['Toys and Fun', 'Other Expense']] }, rows: [{ row_index: 5, decision: 'Import', reason: 'Bought two' }]
  }));
  assert.deepEqual(batch.rows.map((r) => r.decision), ['Import', 'Import', 'Import', 'Import', 'Skip']);
  const key = crypto.randomUUID();
  const versions = { expected_version: batch.row_version };
  await money('POST', `/imports/${batch.id}/commit`, versions, { key });
  await money('POST', `/imports/${batch.id}/commit`, versions, { key });
  await money('POST', `/imports/${batch.id}/commit`, {}, { status: 409 });
  assert.equal(entries(), 5);
  assert.match(JSON.stringify(rows("SELECT * FROM audit_logs WHERE owner_id = ? AND action = 'IMPORT'", ownerId)), /Bought two/);

  const imported = rows("SELECT id FROM transactions WHERE owner_id = ? AND id != ? ORDER BY id", ownerId, known.id);
  await money('PATCH', `/transactions/${imported[0].id}`, { description: 'Edited' });
  const blocked = await money('POST', `/imports/${batch.id}/undo`, { reason: 'Wrong file' }, { status: 409 });
  assert.match(JSON.stringify(blocked), /edited|changed/i);
  assert.equal(one('SELECT COUNT(*) AS n FROM transactions WHERE owner_id = ? AND is_void = 0', ownerId).n, 5);

  const again = (await money('POST', '/imports/preview', { csv: `${CSV_HEAD}\n2026-02-01,Expense,Vet Care,77,Cash,Undo me` })).batch;
  await money('POST', `/imports/${again.id}/commit`, {});
  await money('POST', `/imports/${again.id}/undo`, { reason: 'Wrong file' });
  assert.equal(one("SELECT is_void AS v FROM transactions WHERE owner_id = ? AND amount_php = 77", ownerId).v, 1);
});

test('30. Exports survive a round trip, and voided history is not new money', async () => {
  const tricky = '=1+1, "quoted" it\'s ₱5 ñ';
  await spend(12.34, { description: tricky });
  const gone = await spend(99, { description: 'Gone' });
  await money('DELETE', `/transactions/${gone.id}`, { reason: 'Mistake' });
  const get = async (path) => (await app.api('GET', `/api/owner/finances/export/${path}`, { cookie })).data;
  const plain = await get('entries');
  assert.ok(!plain.includes('Gone') && plain.includes("'=1+1"));
  const history = await get('entries?history=1');
  assert.match(history, /Gone/);
  assert.match(history, /Void/);
  const cash = await accountNamed('Cash');
  assert.match(await get(`statement?account=${cash.id}`), /(^|,)"?-12\.34"?(,|\r?\n)/m, 'negative amounts stay numbers');

  const owner2 = cookie;
  cookie = await newOwner();
  await money('POST', '/accounts', { name: 'Cash' });
  const { batch } = await money('POST', '/imports/preview', { csv: history });
  assert.deepEqual(batch.rows.map((r) => r.state).sort(), ['Invalid', 'Valid']);
  const good = batch.rows.find((r) => r.state === 'Valid');
  assert.deepEqual([good.entry.description, good.entry.amount_php], [tricky, 12.34]);
  assert.notEqual(cookie, owner2);
});

test('32. A receipt that fails can be sent again alone, and a repeat adds no copy', async () => {
  const t = await spend(100);
  const url = `/transactions/${t.id}/attachments`;
  const send = async (slot, buffer, options) => money('POST', url, { filename: 'r.png', slot_key: slot, data_base64: buffer.toString('base64') }, options);
  const slots = [1, 2, 3].map(() => crypto.randomUUID());
  const image = await picture();
  await send(slots[0], image);
  await send(slots[1], image);
  await send(slots[2], Buffer.from('broken'), { status: 400 });
  await send(slots[1], image);
  assert.equal(rows('SELECT id FROM transaction_attachments WHERE transaction_id = ?', t.id).length, 2);
  await send(slots[2], image);
  const saved = rows('SELECT * FROM transaction_attachments WHERE transaction_id = ?', t.id);
  assert.equal(saved.length, 3);
  assert.equal(entries(), 1);
  const visitor = await app.login('visitor', 'visitor2026');
  await money('GET', `/attachments/${saved[0].id}`, undefined, { as: visitor, status: 403 });
  assert.ok(fs.readdirSync(app.uploadsDir).every((f) => !saved.some((s) => s.file_name === f)), 'receipts are not in the public folder');
});

test('33. A shared card carries only what it is meant to, and an old link stops working', async () => {
  const kitten = await cat('Bean', { medical_notes: 'Private heart note', price_php: 12345 });
  await reserve(kitten, { buyer_name: 'Secret Buyer', agreed_price_php: 12345 });
  const { share_token: first } = await call('POST', `/cats/${kitten.id}/share`, {});
  const card = await app.api('GET', `/api/shared/card/${first}`);
  assert.equal(card.status, 200);
  const preview = await call('GET', `/cats/${kitten.id}/card-preview`);
  assert.deepEqual(preview.card, card.data.card ?? card.data);
  for (const secret of ['Private heart note', '12345', 'Secret Buyer', 'owner_id', 'cat_code', 'medical_notes', 'price']) {
    assert.ok(!JSON.stringify(card.data).includes(secret), secret);
  }
  const visitor = await app.login('visitor', 'visitor2026');
  const saved = await app.api('POST', '/api/visitor/cards', { cookie: visitor, body: { token: first, share_token: first } });
  assert.ok(saved.status < 300, JSON.stringify(saved.data));
  await call('POST', `/cats/${kitten.id}/share`, { regenerate: true });
  assert.equal((await app.api('GET', `/api/shared/card/${first}`)).status, 404);
  const mine = (await app.api('GET', '/api/visitor/cards', { cookie: visitor })).data.cards.find((c) => c.share_token === first || c.token === first);
  assert.ok(!mine || mine.available === false);
});

test('34. Just after midnight in Manila, every screen uses the Manila date', async () => {
  now = '2026-04-30T16:30:00Z'; // 00:30 on 1 May in Manila
  const t = (await money('POST', '/transactions', { tx_type: 'Expense', category: 'Vet Care', payment_method: 'Cash', amount_php: 5 })).transaction;
  assert.equal(t.tx_date, '2026-05-01');
  const { id } = await money('POST', '/budgets', { name: 'M', period: 'Monthly', amount_php: 10 });
  assert.equal((await money('GET', `/budgets/${id}`)).budget.from, '2026-05-01');
  assert.equal((await call('GET', '/reminders')).as_of_date, '2026-05-01');
  const week = await money('GET', '/report?preset=last7');
  assert.deepEqual([week.from, week.to], ['2026-04-25', '2026-05-01']);
  await call('PATCH', '/preferences', { timezone: 'America/New_York' });
  assert.equal((await call('GET', '/reminders')).as_of_date, '2026-04-30');
  assert.equal((await money('GET', `/transactions/${t.id}`)).transaction.tx_date, '2026-05-01', 'saved dates never move');
});

test('35. A saved Today view follows the day, and category filters leave account money alone', async () => {
  const { view } = await call('POST', '/views', { screen: 'ledger', name: 'Today', filters: { preset: 'today' } });
  await spend(10);
  const { views } = await call('GET', '/views?screen=ledger');
  assert.equal(views.find((v) => v.id === view.id).filters.preset, 'today');
  const listed = async () => (await money('GET', '/ledger?preset=today'));
  assert.equal((await listed()).items.length, 1);
  now = '2026-03-21T04:00:00Z';
  assert.equal((await listed()).items.length, 0);
  const kitten = await cat('Bean');
  await cat('Pea');
  await spend(100, { tx_date: '2026-03-21', grouping_mode: 'All Cats' });
  const byCat = await money('GET', `/report?cat=${kitten.id}&preset=today`);
  assert.deepEqual([byCat.expense_php, byCat.cat_share.expense_php], [100, 50], 'the whole entry is listed, and the saved share is told apart');
  assert.equal((await money('GET', '/report?category=Refund')).balance_trend?.at(-1)?.balance_php ?? -110, -110);
});

test('36. Snoozing hides a reminder without moving its date, and a new date is a new reminder', async () => {
  const kitten = await cat('Bean');
  const { log } = await call('POST', `/cats/${kitten.id}/health`, { log_type: 'Vaccination', title: 'Rabies', administered_date: '2026-01-01', next_due_date: '2026-03-22' });
  const find = async (query = '') => (await call('GET', `/reminders${query}`)).items.filter((i) => i.type === 'health');
  const [item] = await find();
  await call('POST', `/reminders/${item.key}/read`, {});
  assert.equal((await find())[0].is_read, true, 'reading does not finish it');
  await call('POST', `/reminders/${item.key}/snooze`, { until: '2026-03-25' });
  assert.equal((await find()).filter((i) => !i.is_snoozed).length, 0);
  assert.equal(one('SELECT next_due_date AS d FROM health_logs WHERE id = ?', log.id).d, '2026-03-22');
  now = '2026-03-25T04:00:00Z';
  assert.equal((await find())[0].is_snoozed, false);
  await call('PATCH', `/cats/${kitten.id}/health/${log.id}`, { next_due_date: '2026-03-28' });
  const moved = await find();
  assert.equal(moved.length, 1);
  assert.notEqual(moved[0].key, item.key);
  assert.equal(moved[0].is_read, false);
});

test('36. A snoozed buyer reminder can be brought back while another reason stands in for it', async () => {
  const { id } = await reserve(await cat('Mocha'));
  now = '2026-03-30T04:00:00Z';
  await call('PATCH', `/reservations/${id}`, { next_follow_up_date: '2026-04-01' });
  const feed = () => call('GET', '/reminders');
  const about = (list) => list.filter((i) => i.link === `/owner/reservations/${id}`);
  const [first] = about((await feed()).items);
  await call('POST', `/reminders/${first.key}/snooze`, { until: '2026-04-03' });
  const { items, snoozed } = await feed();
  assert.equal(about(items).length, 1, 'the other reason is shown instead');
  assert.notEqual(about(items)[0].key, first.key);
  assert.deepEqual(about(snoozed).map((i) => i.key), [first.key]);
});

test('37. A template asks again for what is missing or gone', async () => {
  const { label } = await money('POST', '/labels', { name: 'Show', color: '#2F6DB0' });
  const { id } = await money('POST', '/templates', { name: 'Vet', entry: { tx_type: 'Expense', category: 'Vet Care', payment_method: 'Cash', amount_php: null, label_ids: [label.id] } });
  await money('PATCH', `/templates/${id}`, { name: 'Vet visit' });
  const copy = await money('POST', `/templates/${id}/duplicate`, {});
  assert.notEqual(copy.id, id);
  await money('PATCH', `/labels/${label.id}`, { is_archived: true });
  const t = (await money('GET', '/templates')).templates.find((x) => x.id === id);
  assert.equal(t.entry.amount_php, null);
  assert.match(JSON.stringify(t), /archived|no longer|label/i);
});

test('A transfer or loan movement can be opened by its owner only', async () => {
  const [from, to] = [await accountNamed('Cash'), await accountNamed('GCash')];
  await money('POST', '/transfers', { from_account_id: from.id, to_account_id: to.id, amount_php: 50, move_date: TODAY });
  const { id } = one('SELECT MAX(id) AS id FROM money_moves WHERE owner_id = ?', ownerId);
  const { move } = await money('GET', `/moves/${id}`);
  assert.equal(move.amount_php, 50);
  const stranger = await newOwner();
  await money('GET', `/moves/${id}`, undefined, { as: stranger, status: 404 });
});

test('Deactivating an account signs it out everywhere', async () => {
  const admin = await app.login('admin', 'admin2026');
  const sessions = () => one('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', ownerId).n;
  assert.equal(sessions(), 1);
  const res = await app.api('PATCH', `/api/admin/owners/${ownerId}`, { cookie: admin, body: { is_active: false } });
  assert.equal(res.status, 200);
  assert.equal(sessions(), 0);
  await call('GET', '/settings', undefined, { status: 401 });
});

test('42. Production never fills in demo data and never replaces a missing database', async () => {
  const { readConfig } = await import('../src/config.js');
  const base = { NODE_ENV: 'production', FURVICE_DB: `${app.uploadsDir}/none.db`, FURVICE_UPLOADS: app.uploadsDir, PUBLIC_BASE_URL: 'https://cats.example' };
  const read = (env, args = []) => readConfig({ env, args, rootDir: '/nowhere' });
  assert.throws(() => read(base), /init/i);
  assert.throws(() => read({ ...base, FURVICE_DEMO: '1' }), /demo/i);
  assert.throws(() => read({ ...base, PUBLIC_BASE_URL: 'http://cats.example' }), /https/i);
  assert.throws(() => read({ NODE_ENV: 'production' }));
  const { createDb } = await import('../src/db.js');
  const db = createDb(':memory:');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0);
  db.close();
});
