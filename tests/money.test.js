import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { periodAround, slotDate, slotsUntil } from '../src/schedule.js';
import { addDaysIso, daysBetween, todayIso } from '../src/validators.js';
import { startApp } from './helpers.js';

const today = todayIso();
let app;
let claire;
let hannah;

before(async () => {
  app = await startApp();
  claire = await app.login('claire', 'hannya2026');
  hannah = await app.login('hannah', 'hannya2026');
});
after(() => app.close());

async function call(method, path, body, { cookie = claire, status } = {}) {
  const res = await app.api(method, `/api/owner/finances${path}`, { cookie, body });
  const expected = status || (method === 'POST' ? 201 : 200);
  assert.equal(res.status, expected, `${method} ${path}: ${JSON.stringify(res.data)}`);
  return res.data;
}
const accounts = async () => (await call('GET', '/accounts')).accounts;
const account = async (name) => (await accounts()).find((a) => a.name === name);
const total = async () => (await call('GET', '/summary')).current_balance_php;
const expense = (body) => ({ tx_type: 'Expense', category: 'Vet Care', payment_method: 'Cash', amount_php: 100, ...body });

test('Due dates do not drift and stop when the plan ends', () => {
  const plan = { frequency: 'Monthly', every: 1, start_date: '2026-01-31', end_date: null, end_count: null };
  const dates = (p, until) => slotsUntil(p, 0, until).map((s) => s.date);
  assert.deepEqual(dates(plan, '2026-05-01'), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  assert.equal(slotDate({ ...plan, frequency: 'Yearly', start_date: '2024-02-29' }, 4), '2028-02-29');
  assert.equal(slotDate({ ...plan, frequency: 'Weekly', every: 2 }, 1), '2026-02-14');
  assert.equal(slotDate({ ...plan, frequency: 'Once' }, 1), null);
  assert.deepEqual(dates({ ...plan, end_count: 2 }, '2027-01-01'), ['2026-01-31', '2026-02-28']);
  assert.deepEqual(dates({ ...plan, end_date: '2026-03-30' }, '2027-01-01'), ['2026-01-31', '2026-02-28']);
  assert.deepEqual(periodAround({ period: 'Weekly' }, '2026-12-27'), { from: '2026-12-21', to: '2026-12-27' });
  assert.deepEqual(periodAround({ period: 'Monthly' }, '2024-02-10'), { from: '2024-02-01', to: '2024-02-29' });
});

test('Accounts, transfers and corrections keep the balance right', async () => {
  const start = await total();
  assert.equal((await accounts()).length, 3, 'one account per payment method');
  assert.equal(Math.round((await accounts()).reduce((sum, a) => sum + a.balance_php, 0) * 100) / 100, start);

  const { id: savings } = await call('POST', '/accounts', { name: 'Savings', kind: 'Bank Transfer', opening_php: 5000 });
  assert.equal(await total(), start + 5000);
  await call('POST', '/accounts', { name: 'savings', kind: 'Cash' }, { status: 409 });

  const cash = await account('Cash');
  await call('POST', '/transfers', { from_account_id: savings, to_account_id: cash.id, amount_php: 1200.5 });
  assert.equal((await account('Savings')).balance_php, 3799.5);
  assert.equal((await account('Cash')).balance_php, cash.balance_php + 1200.5);
  const summary = await call('GET', '/summary');
  assert.equal(summary.current_balance_php, start + 5000, 'a transfer changes no total');
  assert.equal(summary.other_money_php, 5000);
  await call('POST', '/transfers', { from_account_id: savings, to_account_id: savings, amount_php: 1 }, { status: 400 });

  const expensesBefore = summary.total_expense_php;
  await call('POST', `/accounts/${savings}/adjust`, { balance_php: 3700, method: 'record', reason: 'Counted again' });
  assert.equal((await account('Savings')).balance_php, 3700);
  assert.equal((await call('GET', '/summary')).total_expense_php, expensesBefore + 99.5);
  await call('POST', `/accounts/${savings}/adjust`, { balance_php: 4000, method: 'opening' }, { status: 400 }); // a reason is needed
  await call('POST', `/accounts/${savings}/adjust`, { balance_php: 4000, method: 'opening', reason: 'Wrong start' });
  assert.equal((await account('Savings')).balance_php, 4000);
  assert.equal((await call('GET', '/summary')).total_expense_php, expensesBefore + 99.5);

  await call('DELETE', `/accounts/${savings}`, undefined, { status: 409 });
  await call('PATCH', `/accounts/${savings}`, { is_archived: true });
  await call('POST', '/transactions', expense({ account_id: savings }), { status: 400 });
});

test('An entry follows its account, and keeps it through unrelated edits', async () => {
  const { id } = await call('POST', '/accounts', { name: 'Second GCash', kind: 'GCash' });
  const { transaction: t } = await call('POST', '/transactions', expense({ account_id: id, payee: 'Dr. Lim' }));
  assert.equal(t.payment_method, 'GCash');
  assert.equal((await call('PATCH', `/transactions/${t.id}`, { description: 'x' })).transaction.account_id, id);
  assert.equal((await call('PATCH', `/transactions/${t.id}`, { payment_method: 'Cash' })).transaction.account_id, (await account('Cash')).id);
});

test('Automatic planned payments are recorded once for each due date, and never by opening a page', async () => {
  const entry = expense({ amount_php: 50, category: 'Potty Litter', grouping_mode: 'All Cats' });
  const { id } = await call('POST', '/planned', { name: 'Litter', entry, frequency: 'Weekly', start_date: addDaysIso(today, -14), is_automatic: true });
  const recorded = async () => (await call('GET', '/transactions')).transactions.filter((t) => t.planned_id === id);
  for (const page of ['/planned', '/summary', '/accounts', '/budgets', '/report']) await call('GET', page);
  await app.api('GET', '/api/owner/reminders', { cookie: claire });
  assert.equal((await recorded()).length, 0, 'reading saves nothing');

  const settled = await call('POST', '/planned/settle', {}, { status: 200 });
  assert.deepEqual([settled.processed, settled.failed, settled.remaining], [3, 0, 0]);
  assert.equal((await call('POST', '/planned/settle', {}, { status: 200 })).processed, 0);
  const made = await recorded();
  assert.deepEqual(made.map((t) => t.tx_date), [today, addDaysIso(today, -7), addDaysIso(today, -14)]);
  assert.equal(made[0].allocations.length, 2, 'split between the cats like any other expense');
  assert.equal((await call('GET', '/planned')).planned.find((p) => p.id === id).next_date, addDaysIso(today, 7));
});

test('All Cats leaves out rehomed cats, and old entries keep theirs', async () => {
  const all = expense({ amount_php: 100, category: 'Cleaning Supplies', grouping_mode: 'All Cats' });
  const cats = async (cookie) => (await app.api('GET', '/api/owner/cats', { cookie })).data.cats;
  const { transaction } = await call('POST', '/transactions', all, { cookie: hannah });
  const names = transaction.allocations.map((a) => a.cat_name).sort();
  assert.deepEqual(names, (await cats(hannah)).filter((c) => c.status !== 'Rehomed').map((c) => c.name).sort());
  assert.equal(names.includes('Sesame'), false);

  // Rehoming a cat afterwards leaves the entry alone, even when its text is edited
  const reservation = (await app.api('GET', '/api/owner/reservations', { cookie: hannah })).data.reservations.find((r) => r.cat_name === 'Matcha');
  const handover = await app.api('POST', `/api/owner/reservations/${reservation.id}/complete`, { cookie: hannah, body: { release_date: today } });
  assert.equal(handover.status, 200, JSON.stringify(handover.data));
  const edited = await call('PATCH', `/transactions/${transaction.id}`, { description: 'Mop' }, { cookie: hannah });
  assert.deepEqual(edited.transaction.allocations.map((a) => a.cat_name).sort(), names);
  const next = await call('POST', '/transactions', { ...all, amount_php: 90 }, { cookie: hannah });
  assert.deepEqual(next.transaction.allocations.map((a) => a.cat_name).sort(), names.filter((n) => n !== 'Matcha'));
});

test('Manual planned payments wait, and a repeated click records only one', async () => {
  const { id } = await call('POST', '/planned', { entry: expense({ amount_php: 75 }), frequency: 'Monthly', start_date: today, end_count: 2 });
  const plan = async () => (await call('GET', '/planned')).planned.find((p) => p.id === id);
  assert.equal((await plan()).next_date, today);
  await call('POST', `/planned/${id}/confirm`, { due_date: today });
  await call('POST', `/planned/${id}/confirm`, { due_date: today }, { status: 409 });
  assert.equal((await call('GET', '/transactions')).transactions.filter((t) => t.planned_id === id).length, 1);
  await call('POST', `/planned/${id}/skip`, { due_date: (await plan()).next_date });
  assert.equal((await plan()).next_date, null);
  await call('DELETE', `/planned/${id}`);
  assert.ok((await call('GET', '/transactions')).transactions.some((t) => t.amount_php === 75), 'recorded payments stay');
});

test('Budgets count spending, planned payments and labels', async () => {
  const { label } = await call('POST', '/labels', { name: 'Cat Show', color: '#2F6DB0' });
  const ends = addDaysIso(today, 5);
  const { id } = await call('POST', '/budgets', { name: 'Show', period: 'One-Time', amount_php: 1000, label_ids: [label.id], start_date: today, end_date: ends });
  const budget = async () => (await call('GET', `/budgets/${id}`)).budget;

  await call('POST', '/transactions', expense({ amount_php: 300, category: 'Grooming Items', label_ids: [label.id] }));
  await call('POST', '/transactions', expense({ amount_php: 999, category: 'Grooming Items' }));
  assert.equal((await budget()).spent_php, 300);
  assert.equal((await budget()).status, 'On Track');
  assert.equal((await budget()).daily_allowance_php, 116.66, 'rounded down');

  await call('POST', '/planned', { entry: expense({ amount_php: 800, label_ids: [label.id] }), frequency: 'Once', start_date: ends });
  const b = await budget();
  assert.deepEqual([b.planned_php, b.usual_php, b.expected_php, b.status], [800, null, 1100, 'Trending Over']);
  await call('POST', '/transactions', expense({ amount_php: 701, category: 'Grooming Items', label_ids: [label.id] }));
  assert.equal((await budget()).status, 'Over Budget');
  assert.equal((await budget()).entries.length, 2);
  await call('DELETE', `/labels/${label.id}`, undefined, { status: 409 });

  const reminders = await app.api('GET', '/api/owner/reminders', { cookie: claire });
  assert.ok(reminders.data.money.some((m) => m.title === 'Show' && m.urgency === 'Over Budget'));
});

test('Loans change balances but never profit', async () => {
  const cash = await account('Cash');
  const before = await call('GET', '/summary');
  const { id } = await call('POST', '/debts', { direction: 'Borrowed', person: 'Ate Rose', amount_php: 2000, account_id: cash.id });
  const after1 = await call('GET', '/summary');
  assert.equal(after1.current_balance_php, before.current_balance_php + 2000);
  assert.deepEqual(after1.profits, before.profits);

  await call('POST', `/debts/${id}/moves`, { effect: 'Repay', amount_php: 2001, account_id: cash.id }, { status: 400 });
  await call('POST', `/debts/${id}/moves`, { effect: 'Repay', amount_php: 500, account_id: cash.id });
  assert.equal(await total(), before.current_balance_php + 1500);
  await call('POST', `/debts/${id}/moves`, { effect: 'Repay', amount_php: 1500 });
  const debt = (await call('GET', '/debts')).debts.find((d) => d.id === id);
  assert.deepEqual([debt.status, debt.left_php], ['Paid', 0]);
  const kept = await total();
  await call('DELETE', `/debts/${id}`);
  assert.equal(await total(), kept, 'putting a debt away keeps the money that moved');
  assert.equal((await call('GET', '/debts')).debts.find((d) => d.id === id).is_archived, 1);

  const lent = await call('POST', '/debts', { direction: 'Lent', person: 'Kuya Ben', amount_php: 300, account_id: cash.id });
  assert.equal(await total(), kept - 300);
  await call('PATCH', `/debts/${lent.id}`, { status: 'Forgiven' });
  assert.equal(await total(), kept - 300);
});

test('Goals track savings without moving money', async () => {
  const before = await total();
  const { id } = await call('POST', '/goals', { name: 'Vet fund', target_php: 1000, saved_php: 400, target_date: addDaysIso(today, 60) });
  await call('POST', `/goals/${id}/savings`, { amount_php: 401, take_out: true }, { status: 400 });
  const view = async () => (await call('GET', '/goals')).goals.find((g) => g.id === id);
  assert.equal((await view()).expected_date, null, 'the starting amount is not a pace');
  await call('POST', `/goals/${id}/savings`, { amount_php: 100 });
  const goal = await view();
  assert.equal(goal.expected_date, addDaysIso(today, 150));
  assert.deepEqual([goal.saved_php, goal.left_php], [500, 500]);
  assert.ok(goal.needed_per_month_php > 250 && goal.needed_per_month_php < 256);
  assert.equal(await total(), before);
});

test('Reports agree with the entries and the balance', async () => {
  const from = addDaysIso(today, -29);
  const r = await call('GET', `/report?from=${from}&to=${today}`);
  const mine = (await call('GET', '/transactions')).transactions.filter((t) => t.tx_date >= from);
  const spent = mine.filter((t) => t.tx_type === 'Expense').reduce((sum, t) => sum + t.amount_php, 0);
  assert.equal(r.expense_php, Math.round(spent * 100) / 100);
  assert.equal(r.balance_trend.at(-1).balance_php, await total());
  assert.equal(daysBetween(r.previous.from, r.previous.to), 29);
  assert.equal(r.outlook.points.length, 31);
  await call('GET', '/report');
  await call('GET', '/report?from=2026-02-30', undefined, { status: 400 });
});

test('Templates may leave the amount open', async () => {
  await call('POST', '/templates', { name: 'Vet visit', entry: expense({ amount_php: null }) });
  await call('POST', '/templates', { name: 'Bad', entry: { tx_type: 'Expense', category: 'Nope' } }, { status: 400 });
  assert.equal((await call('GET', '/templates')).templates[0].entry.amount_php, null);
});

test("One owner cannot reach another owner's money", async () => {
  const cash = await account('Cash');
  const { budgets } = await call('GET', '/budgets');
  const { goals } = await call('GET', '/goals');
  const { debts } = await call('GET', '/debts');
  const { planned } = await call('GET', '/planned');
  const { labels } = await call('GET', '/labels');
  const as = { cookie: hannah, status: 404 };
  await call('PATCH', `/accounts/${cash.id}`, { name: 'x' }, as);
  await call('POST', '/transactions', expense({ account_id: cash.id }), as);
  await call('GET', `/budgets/${budgets[0].id}`, undefined, as);
  await call('POST', `/goals/${goals[0].id}/savings`, { amount_php: 1 }, as);
  await call('POST', `/debts/${debts[0].id}/moves`, { amount_php: 1 }, as);
  await call('POST', `/planned/${planned[0].id}/skip`, {}, as);
  await call('GET', `/report?label_id=${labels[0].id}`, undefined, as);
  await call('POST', '/transactions', expense({ label_ids: [labels[0].id] }), as);
  const visitor = await app.login('visitor', 'visitor2026');
  for (const path of ['/accounts', '/budgets', '/planned', '/goals', '/debts', '/labels', '/templates', '/report']) {
    await call('GET', path, undefined, { cookie: visitor, status: 403 });
  }
});

test('New owners start with one account, and each account keeps its own figures', async () => {
  const google = await app.login('admin', 'admin2026');
  await app.api('POST', '/api/admin/owners', { cookie: google, body: { username: 'fresh', display_name: 'New Owner', password: 'freshcats' } });
  const cookie = await app.login('fresh', 'freshcats');
  const own = (method, path, body, options) => call(method, path, body, { cookie, ...options });
  const [main, ...others] = (await own('GET', '/accounts')).accounts;
  assert.deepEqual([main.name, others.length], ['Main Account', 0]);

  // Two accounts with records of their own, told apart by name only
  const { id: second } = await own('POST', '/accounts', { name: 'Show Money', opening_php: 500 });
  await own('POST', '/transactions', expense({ account_id: main.id, amount_php: 100 }));
  await own('POST', '/transactions', expense({ account_id: second, amount_php: 30, category: 'Grooming Items', tx_date: addDaysIso(today, -10) }));
  const view = async (query) => {
    const s = await own('GET', `/summary${query}`);
    return [s.current_balance_php, ...s.periods.map((p) => [p.days, p.expense_php, p.expense_structure.by_category.length])];
  };
  assert.deepEqual(await view(''), [370, [30, 130, 2], [7, 100, 1], [1, 100, 1]]);
  assert.deepEqual(await view(`?account=${main.id}`), [-100, [30, 100, 1], [7, 100, 1], [1, 100, 1]]);
  assert.deepEqual(await view(`?account=${second}`), [470, [30, 30, 1], [7, 0, 0], [1, 0, 0]]);
  await own('GET', `/summary?account=${(await account('Cash')).id}`, undefined, { status: 404 });

  // The account being looked at is remembered, and has to be one's own
  const prefer = (id) => app.api('PATCH', '/api/owner/preferences', { cookie, body: { current_account_id: id } });
  assert.equal((await prefer(second)).data.preferences.current_account_id, second);
  assert.equal((await prefer((await account('Cash')).id)).status, 404);
  assert.equal((await prefer(null)).data.preferences.current_account_id, null);

  const { transactions } = await call('GET', '/transactions', undefined, { cookie: hannah });
  assert.ok(transactions.filter((t) => t.is_reservation_linked).every((t) => t.account_name === t.payment_method));
});
