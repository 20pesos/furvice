import { failField } from '../errors.js';
import { roundHalfUp, sqlCentavos, sum, toCentavos, toPhp } from '../money.js';
import { addDaysIso, daysBetween } from '../validators.js';
import { balanceTrend, listAccounts } from './accounts.js';
import { catShare, matchingEntries } from './ledger.js';
import { pendingUntil } from './plans.js';

const CENTS = `t.id, t.tx_type, t.category, t.account_id, t.tx_date, ${sqlCentavos('t.amount_php')} AS cents`;
const byTotal = (a, b) => b.total_php - a.total_php || a.label.localeCompare(b.label);
const group = (rows, key) => rows.reduce((map, r) => map.set(key(r), (map.get(key(r)) || 0) + r.cents), new Map());

/** Expenses by category and by cat over the same entries, so both add up to the same total. */
export function expenseStructure(db, ownerId, filters = {}, dates = { from: null, to: null }) {
  const rows = matchingEntries(db, ownerId, { ...filters, kind: ['Expense'], status: 'active' }, dates, CENTS, 't.id');
  const total = sum(rows, (r) => r.cents);
  const byCategory = [...group(rows, (r) => r.category)].map(([label, cents]) => ({ label, total_php: toPhp(cents) })).sort(byTotal);

  const ids = new Set(rows.map((r) => r.id));
  const cats = new Map();
  let shared = 0;
  for (const a of db.prepare(`
    SELECT a.transaction_id, a.cat_id, c.name, c.is_archived, c.status, ${sqlCentavos('a.allocated_amount_php')} AS cents
    FROM transaction_allocations a JOIN cats c ON c.id = a.cat_id JOIN transactions t ON t.id = a.transaction_id
    WHERE t.owner_id = ? AND t.is_void = 0 AND t.tx_type = 'Expense'
  `).all(ownerId)) {
    if (!ids.has(a.transaction_id)) continue;
    // A cat filter keeps the chosen cats' own shares, not the whole expense
    if (filters.cat && !filters.cat.includes(a.cat_id)) continue;
    if (!cats.has(a.cat_id)) cats.set(a.cat_id, { label: a.name, cat_id: a.cat_id, is_archived: a.is_archived === 1, status: a.status, cents: 0 });
    cats.get(a.cat_id).cents += a.cents;
    shared += a.cents;
  }
  const byCat = [...cats.values()].map(({ cents, ...c }) => ({ ...c, total_php: toPhp(cents) })).sort(byTotal);
  if (!filters.cat && total - shared !== 0) byCat.push({ label: 'Unassigned', cat_id: null, total_php: toPhp(total - shared) });
  return { total_php: toPhp(total), by_category: byCategory, by_cat: byCat };
}

const totals = (rows) => {
  const income = sum(rows.filter((r) => r.tx_type === 'Income'), (r) => r.cents);
  const expense = sum(rows.filter((r) => r.tx_type === 'Expense'), (r) => r.cents);
  return { income_php: toPhp(income), expense_php: toPhp(expense), net_php: toPhp(income - expense), count: rows.length };
};

const PERIOD_DAYS = [30, 7, 1];

/** What came in, what went out and where it went, over the last `days` days. */
function periodSummary(db, ownerId, filters, today, days) {
  const from = addDaysIso(today, 1 - days);
  const { income_php: income, expense_php: expense, net_php: net } = totals(
    matchingEntries(db, ownerId, { ...filters, status: 'active' }, { from, to: today }, CENTS, 't.id')
  );
  return { days, from, to: today, income_php: income, expense_php: expense, cash_margin_php: net, expense_structure: expenseStructure(db, ownerId, filters, { from, to: today }) };
}

/** The first page. `accountId` keeps every figure to one account; without it all accounts count together. */
export function overview(db, ownerId, today, accountId = null) {
  const accounts = listAccounts(db, ownerId).filter((a) => accountId === null || a.id === accountId);
  const filters = accountId === null ? {} : { account: [accountId] };
  const own = accountId === null ? '' : 'AND account_id = ?';
  const ownArgs = accountId === null ? [] : [accountId];
  const cash = sum(accounts, (a) => toCentavos(a.balance_php));
  const starts = { today, last_7_days: addDaysIso(today, -6), last_30_days: addDaysIso(today, -29) };
  const [year, month] = today.split('-').map(Number);
  const monthKeys = [5, 4, 3, 2, 1, 0].map((back) => new Date(Date.UTC(year, month - 1 - back, 1)).toISOString().slice(0, 7));

  const allTime = db.prepare(`
    SELECT tx_type, SUM(${sqlCentavos('amount_php')}) AS cents FROM transactions WHERE owner_id = ? AND is_void = 0 ${own} GROUP BY tx_type
  `).all(ownerId, ...ownArgs);
  const income = allTime.find((r) => r.tx_type === 'Income')?.cents || 0;
  const expense = allTime.find((r) => r.tx_type === 'Expense')?.cents || 0;

  const from = [`${monthKeys[0]}-01`, starts.last_30_days].sort()[0];
  const rows = db.prepare(`
    SELECT tx_type, tx_date, SUM(${sqlCentavos('amount_php')}) AS cents FROM transactions
    WHERE owner_id = ? AND is_void = 0 AND tx_date BETWEEN ? AND ? ${own} GROUP BY tx_type, tx_date
  `).all(ownerId, from, today, ...ownArgs);
  const signed = (r) => (r.tx_type === 'Income' ? r.cents : -r.cents);
  const margins = Object.fromEntries(Object.entries(starts).map(([key, start]) => [key, toPhp(sum(rows.filter((r) => r.tx_date >= start), signed))]));

  return {
    as_of_date: today,
    account_id: accountId,
    current_balance_php: toPhp(cash),
    total_income_php: toPhp(income),
    total_expense_php: toPhp(expense),
    // Opening balances and loans: part of the balance, but neither earned nor spent
    other_money_php: toPhp(cash - income + expense),
    cash_margin: margins,
    profits: margins, // the same figures under their old name, for existing API clients
    periods: PERIOD_DAYS.map((days) => periodSummary(db, ownerId, filters, today, days)),
    expense_structure: expenseStructure(db, ownerId, filters),
    month_over_month: monthKeys.map((key) => {
      const inMonth = rows.filter((r) => r.tx_date.startsWith(key));
      const [inc, exp] = ['Income', 'Expense'].map((type) => sum(inMonth.filter((r) => r.tx_type === type), (r) => r.cents));
      return { month: key, income: toPhp(inc), expense: toPhp(exp), net_profit: toPhp(inc - exp) };
    })
  };
}

/** Income, spending, cats and balances for one period and one set of filters, next to the period before it. */
export function report(db, ownerId, { filters, dates, today }) {
  const first = db.prepare('SELECT MIN(tx_date) AS day FROM transactions WHERE owner_id = ? AND is_void = 0').get(ownerId).day || today;
  const from = dates.from || first;
  const to = dates.to || today;
  if (from > to) failField('from', 'The start date must be before the end date.');
  if (from < '1990-01-01' || to > addDaysIso(today, 366)) failField('from', 'Choose dates between 1990 and a year from now.');
  const days = daysBetween(from, to) + 1;
  const previous = { from: addDaysIso(from, -days), to: addDaysIso(from, -1) };
  const active = { ...filters, status: 'active' };
  const rows = matchingEntries(db, ownerId, active, { from, to }, CENTS, 't.id');
  const before = matchingEntries(db, ownerId, active, previous, CENTS, 't.id');

  const categories = new Map();
  const add = (row, key) => {
    const id = `${row.tx_type}:${row.category}`;
    if (!categories.has(id)) categories.set(id, { tx_type: row.tx_type, category: row.category, count: 0, now: 0, before: 0 });
    const c = categories.get(id);
    c[key] += row.cents;
    if (key === 'now') c.count += 1;
  };
  rows.forEach((r) => add(r, 'now'));
  before.forEach((r) => add(r, 'before'));

  const byId = new Map(rows.map((r) => [r.id, r]));
  const labels = new Map();
  for (const l of db.prepare(`
    SELECT tl.transaction_id, l.id, l.name, l.color, l.is_archived FROM transaction_labels tl JOIN labels l ON l.id = tl.label_id WHERE l.owner_id = ? ORDER BY l.name
  `).all(ownerId)) {
    const row = byId.get(l.transaction_id);
    if (!row) continue;
    if (!labels.has(l.id)) labels.set(l.id, { id: l.id, name: l.name, color: l.color, is_archived: l.is_archived === 1, income: 0, expense: 0 });
    labels.get(l.id)[row.tx_type === 'Income' ? 'income' : 'expense'] += row.cents;
  }

  const now = totals(rows);
  const structure = expenseStructure(db, ownerId, filters, { from, to });
  return {
    from,
    to,
    as_of_date: today,
    ...now,
    average_income_per_day_php: toPhp(roundHalfUp(toCentavos(now.income_php) / days)),
    average_expense_per_day_php: toPhp(roundHalfUp(toCentavos(now.expense_php) / days)),
    previous: { ...previous, ...totals(before) },
    categories: [...categories.values()].map(({ now: total, before: old, ...c }) => ({ ...c, total_php: toPhp(total), previous_php: toPhp(old) }))
      .sort((a, b) => b.total_php - a.total_php || b.previous_php - a.previous_php),
    labels: [...labels.values()].map(({ income, expense, ...l }) => ({ ...l, income_php: toPhp(income), expense_php: toPhp(expense) })),
    by_cat: structure.by_cat,
    cat_share: catShare(db, ownerId, filters, { from, to }),
    accounts: listAccounts(db, ownerId).filter((a) => !filters.account || filters.account.includes(a.id))
      .map((a) => ({ id: a.id, name: a.name, is_archived: a.is_archived === 1, balance_php: a.balance_php })),
    balance_trend: balanceTrend(db, ownerId, from, to, filters.account || null)
  };
}

/**
 * Cash over the next 30 days if every planned date happens. Overdue ones count today and are named
 * separately. Nothing is guessed: usual spending and unplanned buyer payments are left out.
 */
export function outlook(db, ownerId, today, accountIds = null) {
  const until = addDaysIso(today, 30);
  const start = sum(listAccounts(db, ownerId).filter((a) => !accountIds || accountIds.includes(a.id)), (a) => toCentavos(a.balance_php));
  const payments = pendingUntil(db, ownerId, until).filter((p) => !accountIds || accountIds.includes(p.entry.account_id)).map((p) => ({
    plan_id: p.plan_id,
    occurrence_id: p.occurrence_id,
    name: p.name,
    due_date: p.date,
    date: p.date < today ? today : p.date,
    is_overdue: p.date < today,
    cents: p.entry.tx_type === 'Income' ? p.cents : -p.cents
  }));
  const points = [];
  let balance = start;
  let lowest = null;
  for (let day = today; day <= until; day = addDaysIso(day, 1)) {
    balance += sum(payments.filter((p) => p.date === day), (p) => p.cents);
    points.push({ date: day, balance_php: toPhp(balance) });
    if (!lowest || balance < lowest.cents) lowest = { date: day, cents: balance };
  }
  const overdue = payments.filter((p) => p.is_overdue);
  const asPhp = ({ cents, ...p }) => ({ ...p, amount_php: toPhp(cents) });
  return {
    start_php: toPhp(start),
    points,
    payments: payments.sort((a, b) => a.date.localeCompare(b.date)).map(asPhp),
    overdue_php: toPhp(sum(overdue, (p) => p.cents)),
    overdue_count: overdue.length,
    lowest: { date: lowest.date, balance_php: toPhp(lowest.cents) }
  };
}

/**
 * What a cat, or a set of cats, cost: saved shares only, each counted once. Income is what buyers paid
 * for these cats through Reservations, less what was refunded.
 */
export function catCosts(db, ownerId, catIds, { from = null, to = null } = {}) {
  const ids = [...new Set(catIds)];
  if (ids.length === 0) return { cat_ids: [], spent_php: 0, income_php: 0, refunded_php: 0, cash_margin_php: 0, by_category: [], by_month: [], by_cat: [] };
  const marks = ids.map(() => '?').join(', ');
  const range = `${from ? 'AND t.tx_date >= ?' : ''} ${to ? 'AND t.tx_date <= ?' : ''}`;
  const args = [ownerId, ...ids, ...(from ? [from] : []), ...(to ? [to] : [])];
  const shares = db.prepare(`
    SELECT t.category, substr(t.tx_date, 1, 7) AS month, a.cat_id, c.name, ${sqlCentavos('a.allocated_amount_php')} AS cents, rf.id AS refund_id, t.tx_type, rp.id AS payment_id
    FROM transaction_allocations a JOIN transactions t ON t.id = a.transaction_id JOIN cats c ON c.id = a.cat_id
      LEFT JOIN reservation_refunds rf ON rf.linked_transaction_id = t.id LEFT JOIN reservation_payments rp ON rp.linked_transaction_id = t.id
    WHERE t.owner_id = ? AND t.is_void = 0 AND a.cat_id IN (${marks}) ${range}
  `).all(...args);
  const costs = shares.filter((s) => s.tx_type === 'Expense' && s.refund_id === null);
  const refunds = shares.filter((s) => s.refund_id !== null);
  const income = shares.filter((s) => s.tx_type === 'Income' && s.payment_id !== null);
  const [spent, refunded, earned] = [costs, refunds, income].map((list) => sum(list, (s) => s.cents));
  const list = (rows, key, name) => [...group(rows, key)].map(([k, cents]) => ({ [name]: k, total_php: toPhp(cents) }));
  return {
    cat_ids: ids,
    spent_php: toPhp(spent),
    income_php: toPhp(earned),
    refunded_php: toPhp(refunded),
    cash_margin_php: toPhp(earned - refunded - spent),
    by_category: list(costs, (s) => s.category, 'category').sort((a, b) => b.total_php - a.total_php),
    by_month: list(costs, (s) => s.month, 'month').sort((a, b) => b.month.localeCompare(a.month)),
    by_cat: ids.map((id) => {
      const own = costs.filter((s) => s.cat_id === id);
      return { cat_id: id, name: db.prepare('SELECT name FROM cats WHERE id = ?').get(id).name, total_php: toPhp(sum(own, (s) => s.cents)) };
    }).sort((a, b) => b.total_php - a.total_php)
  };
}
