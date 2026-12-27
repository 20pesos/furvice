import { requireOwner } from '../auth.js';
import { logAudit, withTransaction } from '../db.js';
import { readJsonBody, sendJson } from '../http.js';
import { accountBalances, createEntry, ownLabelIds, parseEntry, recordPlanned, runDuePayments } from '../ledger.js';
import { dueDates, nextDate, periodAround } from '../schedule.js';
import {
  VALID_EXPENSE_CATEGORIES,
  VALID_PAYMENT_METHODS,
  addDaysIso,
  cleanText,
  daysBetween,
  isValidIsoDate,
  isValidTime,
  roundMoney,
  todayIso
} from '../validators.js';

// Same colors as the charts, which are checked for color-blind separation
const LABEL_COLORS = ['#AE5932', '#00929C', '#C08A1A', '#2F6DB0', '#728F2E', '#B0406A'];
const HISTORY_DAYS = 90;
const MAX_IMPORT_ROWS = 2000;

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function need(text, message) {
  return text || fail(message);
}

function money(raw, message, { min = 0.01 } = {}) {
  const amount = raw === null || raw === '' || raw === undefined ? NaN : roundMoney(raw);
  return Number.isFinite(amount) && amount >= min && amount < 1e12 ? amount : fail(message);
}

function optionalDate(raw, message) {
  if (raw === null || raw === undefined || raw === '') return null;
  return isValidIsoDate(raw) ? raw : fail(message);
}

function pastDate(raw) {
  const date = raw === undefined ? todayIso() : raw;
  return isValidIsoDate(date) && date <= todayIso() ? date : fail('The date must be today or earlier.');
}

function insert(db, table, row) {
  const cols = Object.keys(row);
  return Number(db.prepare(`
    INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
  `).run(...Object.values(row)).lastInsertRowid);
}

function update(db, table, id, row) {
  db.prepare(`UPDATE ${table} SET ${Object.keys(row).map((c) => `${c} = ?`).join(', ')} WHERE id = ?`)
    .run(...Object.values(row), id);
}

function find(db, table, ownerId, id, what) {
  return db.prepare(`SELECT * FROM ${table} WHERE id = ? AND owner_id = ?`).get(Number(id) || 0, ownerId)
    || fail(`That ${what} was not found.`, 404);
}

function openAccount(db, ownerId, id) {
  const account = find(db, 'accounts', ownerId, id, 'account');
  return account.is_archived ? fail(`${account.name} is archived. Choose another account.`) : account;
}

function checkName(db, table, ownerId, raw, id = 0) {
  const name = need(cleanText(raw, 80), 'Give it a name.');
  const taken = db.prepare(`SELECT 1 FROM ${table} WHERE owner_id = ? AND LOWER(name) = LOWER(?) AND id != ?`).get(ownerId, name, id);
  return taken ? fail(`"${name}" already exists.`, 409) : name;
}

// ---------- Saved entries, shared by templates and planned payments ----------

function parseSavedEntry(db, ownerId, raw, { amountOptional = false } = {}) {
  const entry = raw && typeof raw === 'object' ? raw : {};
  const noAmount = amountOptional && !entry.amount_php;
  const parsed = parseEntry(db, ownerId, { ...entry, tx_date: todayIso(), ...(noAmount ? { amount_php: 1 } : {}) }, null, { allowArchived: true });
  if (parsed.error) fail(parsed.error, parsed.status);
  const { tx_date: _date, tx_time: _time, ...value } = parsed.value;
  return JSON.stringify({
    ...value,
    amount_php: noAmount ? null : value.amount_php,
    cat_id: value.grouping_mode === 'One Cat' ? parsed.catIds[0] : null,
    label_ids: parsed.labelIds || []
  });
}

function planView(plan, accounts) {
  const today = todayIso();
  const entry = JSON.parse(plan.entry);
  const next = nextDate(plan);
  return {
    ...plan,
    entry,
    account_name: accounts.get(entry.account_id) || '',
    next_date: next,
    days_until: next ? daysBetween(today, next) : null,
    overdue_count: next ? dueDates(plan, addDaysIso(today, -1)).length : 0
  };
}

export function listPlans(db, ownerId) {
  const accounts = new Map(accountBalances(db, ownerId).map((a) => [a.id, a.name]));
  return db.prepare('SELECT * FROM planned_payments WHERE owner_id = ? ORDER BY id').all(ownerId)
    .map((p) => planView(p, accounts))
    .sort((a, b) => (a.next_date || '9999').localeCompare(b.next_date || '9999'));
}

function parsePlan(db, ownerId, body, existing = null) {
  const pick = (key, dflt = null) => (body[key] !== undefined ? body[key] : existing ? existing[key] : dflt);
  const entry = body.entry !== undefined || !existing ? parseSavedEntry(db, ownerId, body.entry) : existing.entry;
  const fields = JSON.parse(entry);
  const row = {
    name: cleanText(pick('name', ''), 80) || fields.description || fields.category,
    entry,
    frequency: pick('frequency', 'Monthly'),
    every: Number(pick('every', 1)),
    is_automatic: pick('is_automatic', 0) ? 1 : 0
  };
  if (!['Once', 'Daily', 'Weekly', 'Monthly', 'Yearly'].includes(row.frequency)) fail('Choose how often it repeats.');
  if (!Number.isInteger(row.every) || row.every < 1 || row.every > 99) fail('Repeat every 1 to 99.');

  const scheduleKeys = ['frequency', 'every', 'start_date', 'end_date', 'end_count'];
  if (!existing || scheduleKeys.some((k) => body[k] !== undefined)) {
    // A changed schedule starts counting again from its next due date
    const start = optionalDate(body.start_date ?? (existing && nextDate(existing)), 'Choose the next due date.')
      || fail('Choose the next due date.');
    if (start < addDaysIso(todayIso(), -31) && start !== (existing && nextDate(existing))) {
      fail('The due date can be up to 31 days in the past.');
    }
    const endDate = optionalDate(body.end_date, 'Choose a valid end date.');
    if (endDate && endDate < start) fail('The end date must be on or after the next due date.');
    const endCount = body.end_count === undefined || body.end_count === null || body.end_count === '' ? null : Number(body.end_count);
    if (endCount !== null && (!Number.isInteger(endCount) || endCount < 1 || endCount > 999)) fail('Enter 1 to 999 payments.');
    Object.assign(row, { start_date: start, end_date: endDate, end_count: endCount, done_count: 0 });
  }
  return row;
}

// ---------- Budgets ----------

const matches = (budget, entry) => (budget.categories.length === 0 && budget.label_ids.length === 0)
  || budget.categories.includes(entry.category)
  || entry.label_ids.some((id) => budget.label_ids.includes(id));

function expensesBetween(db, ownerId, from, to) {
  return db.prepare(`
    SELECT t.id, t.amount_php, t.category, t.tx_date, t.description, t.planned_id,
      (SELECT GROUP_CONCAT(label_id) FROM transaction_labels tl WHERE tl.transaction_id = t.id) AS labels
    FROM transactions t
    WHERE t.owner_id = ? AND t.is_void = 0 AND t.tx_type = 'Expense' AND t.tx_date BETWEEN ? AND ?
    ORDER BY t.tx_date DESC, t.tx_time DESC, t.id DESC
  `).all(ownerId, from, to).map(({ labels, ...t }) => ({ ...t, label_ids: labels ? labels.split(',').map(Number) : [] }));
}

const total = (rows) => roundMoney(rows.reduce((sum, r) => sum + r.amount_php, 0));

/**
 * Expected total for the period = spent so far + planned payments still to come
 * + the usual daily spend for the days left. One-time budgets leave out the last part.
 */
function budgetView(db, ownerId, raw, plans, { detail = false } = {}) {
  const today = todayIso();
  const budget = { ...raw, categories: JSON.parse(raw.categories), label_ids: JSON.parse(raw.label_ids) };
  const { from, to } = periodAround(budget, today);
  const entries = expensesBetween(db, ownerId, from, to).filter((t) => matches(budget, t));
  const spent = total(entries);

  let planned = 0;
  for (const plan of plans) {
    if (plan.entry.tx_type !== 'Expense' || !matches(budget, plan.entry)) continue;
    planned += dueDates(plan, to).filter((d) => d >= from).length * plan.entry.amount_php;
  }
  planned = roundMoney(planned);

  const started = today >= from;
  const ended = today > to;
  const daysAfterToday = ended ? 0 : daysBetween(started ? today : addDaysIso(from, -1), to);
  let usual = 0;
  if (budget.period !== 'One-Time' && daysAfterToday > 0) {
    const history = expensesBetween(db, ownerId, addDaysIso(today, -HISTORY_DAYS), addDaysIso(today, -1))
      .filter((t) => t.planned_id === null && matches(budget, t));
    if (history.length > 0) {
      const span = Math.max(30, daysBetween(history[history.length - 1].tx_date, today));
      usual = roundMoney((total(history) / span) * daysAfterToday);
    }
  }
  const expected = roundMoney(spent + planned + usual);
  const left = roundMoney(budget.amount_php - spent);
  const daysLeft = ended ? 0 : daysAfterToday + (started ? 1 : 0);
  const view = {
    ...budget,
    from,
    to,
    spent_php: spent,
    planned_php: planned,
    usual_php: usual,
    expected_php: expected,
    left_php: left,
    days_left: daysLeft,
    daily_allowance_php: daysLeft > 0 ? roundMoney(Math.max(0, left - planned) / daysLeft) : 0,
    status: spent > budget.amount_php ? 'Over Budget' : expected > budget.amount_php ? 'Trending Over' : 'On Track'
  };
  if (!detail) return view;

  const past = [];
  if (budget.period !== 'One-Time') {
    for (let day = addDaysIso(from, -1); past.length < 6; day = addDaysIso(past[0].from, -1)) {
      const p = periodAround(budget, day);
      past.unshift({ ...p, spent_php: total(expensesBetween(db, ownerId, p.from, p.to).filter((t) => matches(budget, t))) });
    }
  }
  return { ...view, entries, past };
}

export function listBudgets(db, ownerId) {
  const plans = listPlans(db, ownerId);
  return db.prepare('SELECT * FROM budgets WHERE owner_id = ? ORDER BY is_archived, id').all(ownerId)
    .map((b) => budgetView(db, ownerId, b, plans));
}

function parseBudget(db, ownerId, body) {
  const row = {
    name: need(cleanText(body.name, 80), 'Give the budget a name.'),
    period: body.period,
    amount_php: money(body.amount_php, 'Enter a budget amount greater than zero.'),
    categories: JSON.stringify(VALID_EXPENSE_CATEGORIES.filter((c) => Array.isArray(body.categories) && body.categories.includes(c))),
    label_ids: JSON.stringify(ownLabelIds(db, ownerId, body.label_ids)),
    start_date: null,
    end_date: null
  };
  if (!['Weekly', 'Monthly', 'Yearly', 'One-Time'].includes(row.period)) fail('Choose a budget period.');
  if (row.period === 'One-Time') {
    row.start_date = optionalDate(body.start_date, 'Choose a valid start date.') || fail('Choose a start date.');
    row.end_date = optionalDate(body.end_date, 'Choose a valid end date.') || fail('Choose an end date.');
    if (row.end_date < row.start_date) fail('The end date must be on or after the start date.');
  }
  return row;
}

// ---------- Goals and debts ----------

function goalView(db, goal) {
  const savings = db.prepare('SELECT * FROM goal_savings WHERE goal_id = ? ORDER BY saved_date DESC, id DESC').all(goal.id);
  const saved = total(savings);
  const left = roundMoney(Math.max(0, goal.target_php - saved));
  const today = todayIso();
  const first = savings.length > 0 ? savings[savings.length - 1].saved_date : today;
  // What was there at the start says nothing about how fast it grows
  const added = total(savings.filter((s) => !s.is_start));
  const perDay = added / Math.max(30, daysBetween(first, today) + 1);
  const days = left > 0 && perDay > 0 ? Math.ceil(left / perDay) : null;
  return {
    ...goal,
    savings,
    saved_php: saved,
    left_php: left,
    expected_date: days !== null && days < 36500 ? addDaysIso(today, days) : null,
    needed_per_month_php: left > 0 && goal.target_date > today
      ? roundMoney(Math.min(left, (left / daysBetween(today, goal.target_date)) * 30.4375))
      : null
  };
}

function debtView(db, debt) {
  const moves = db.prepare(`
    SELECT m.id, m.amount_php, m.debt_effect, m.tx_date, m.note, a.name AS account_name
    FROM money_moves m LEFT JOIN accounts a ON a.id = COALESCE(m.from_account_id, m.to_account_id)
    WHERE m.debt_id = ? ORDER BY m.tx_date DESC, m.id DESC
  `).all(debt.id);
  const sum = (effect) => total(moves.filter((m) => m.debt_effect === effect));
  const amount = sum('Increase');
  const repaid = sum('Repay');
  return { ...debt, moves, amount_php: amount, repaid_php: repaid, left_php: roundMoney(amount - repaid) };
}

export function listDebts(db, ownerId) {
  return db.prepare(`
    SELECT * FROM debts WHERE owner_id = ? ORDER BY status != 'Open', due_date IS NULL, due_date, id
  `).all(ownerId).map((d) => debtView(db, d));
}

// Borrowing and being repaid bring money in; lending and repaying send it out
function addDebtMove(db, debt, effect, body) {
  const account = body.account_id ? openAccount(db, debt.owner_id, body.account_id) : null;
  const moneyIn = (debt.direction === 'Borrowed') === (effect === 'Increase');
  insert(db, 'money_moves', {
    owner_id: debt.owner_id,
    kind: 'Debt',
    amount_php: money(body.amount_php, 'Enter an amount greater than zero.'),
    from_account_id: account && !moneyIn ? account.id : null,
    to_account_id: account && moneyIn ? account.id : null,
    debt_id: debt.id,
    debt_effect: effect,
    tx_date: pastDate(body.tx_date),
    note: cleanText(body.note, 240),
    created_at: new Date().toISOString()
  });
}

function parseDebt(body) {
  const row = {
    person: need(cleanText(body.person, 120), 'Enter who this is with.'),
    note: cleanText(body.note, 240),
    debt_date: pastDate(body.debt_date),
    due_date: optionalDate(body.due_date, 'Choose a valid due date.')
  };
  if (row.due_date && row.due_date < row.debt_date) fail('The due date must be on or after the start date.');
  return row;
}

// ---------- Reports ----------

function report(db, ownerId, { from, to, accountId, labelId }) {
  const rowsBetween = (a, b) => db.prepare(`
    SELECT t.id, t.tx_type, t.amount_php, t.category, t.account_id, t.tx_date FROM transactions t
    WHERE t.owner_id = ? AND t.is_void = 0 AND t.tx_date BETWEEN ? AND ?
      ${accountId ? 'AND t.account_id = ?' : ''}
      ${labelId ? 'AND t.id IN (SELECT transaction_id FROM transaction_labels WHERE label_id = ?)' : ''}
  `).all(...[ownerId, a, b, accountId, labelId].filter(Boolean));
  const totals = (rows) => {
    const income = total(rows.filter((r) => r.tx_type === 'Income'));
    const expense = total(rows.filter((r) => r.tx_type === 'Expense'));
    return { income_php: income, expense_php: expense, net_php: roundMoney(income - expense), count: rows.length };
  };

  const days = daysBetween(from, to) + 1;
  const rows = rowsBetween(from, to);
  const before = rowsBetween(addDaysIso(from, -days), addDaysIso(from, -1));

  const byCategory = new Map();
  const add = (row, key) => {
    const id = `${row.tx_type}:${row.category}`;
    if (!byCategory.has(id)) byCategory.set(id, { tx_type: row.tx_type, category: row.category, count: 0, total_php: 0, previous_php: 0 });
    const c = byCategory.get(id);
    c[key] = roundMoney(c[key] + row.amount_php);
    if (key === 'total_php') c.count += 1;
  };
  rows.forEach((r) => add(r, 'total_php'));
  before.forEach((r) => add(r, 'previous_php'));

  const ids = new Set(rows.map((r) => r.id));
  const byLabel = new Map();
  for (const l of db.prepare(`
    SELECT tl.transaction_id, l.id, l.name, l.color, t.tx_type, t.amount_php
    FROM transaction_labels tl JOIN labels l ON l.id = tl.label_id JOIN transactions t ON t.id = tl.transaction_id
    WHERE l.owner_id = ? ORDER BY l.name
  `).all(ownerId)) {
    if (!ids.has(l.transaction_id)) continue;
    if (!byLabel.has(l.id)) byLabel.set(l.id, { id: l.id, name: l.name, color: l.color, income_php: 0, expense_php: 0 });
    const key = l.tx_type === 'Income' ? 'income_php' : 'expense_php';
    byLabel.get(l.id)[key] = roundMoney(byLabel.get(l.id)[key] + l.amount_php);
  }

  const now = totals(rows);
  return {
    from,
    to,
    ...now,
    average_income_per_day_php: roundMoney(now.income_php / days),
    average_expense_per_day_php: roundMoney(now.expense_php / days),
    previous: { from: addDaysIso(from, -days), to: addDaysIso(from, -1), ...totals(before) },
    categories: [...byCategory.values()].sort((a, b) => b.total_php - a.total_php || b.previous_php - a.previous_php),
    labels: [...byLabel.values()],
    balance_trend: balanceTrend(db, ownerId, from, to, accountId)
  };
}

function balanceTrend(db, ownerId, from, to, accountId) {
  const accounts = accountBalances(db, ownerId).filter((a) => !accountId || a.id === accountId);
  const own = new Set(accounts.map((a) => a.id));
  const changes = new Map();
  const add = (day, amount) => changes.set(day, (changes.get(day) || 0) + amount);
  for (const t of db.prepare('SELECT account_id, tx_type, amount_php, tx_date FROM transactions WHERE owner_id = ? AND is_void = 0').all(ownerId)) {
    if (own.has(t.account_id)) add(t.tx_date, t.tx_type === 'Income' ? t.amount_php : -t.amount_php);
  }
  for (const m of db.prepare('SELECT from_account_id, to_account_id, amount_php, tx_date FROM money_moves WHERE owner_id = ?').all(ownerId)) {
    if (own.has(m.to_account_id)) add(m.tx_date, m.amount_php);
    if (own.has(m.from_account_id)) add(m.tx_date, -m.amount_php);
  }

  let balance = accounts.reduce((sum, a) => sum + a.opening_php, 0);
  for (const [day, amount] of changes) if (day < from) balance += amount;
  const step = Math.max(1, Math.ceil((daysBetween(from, to) + 1) / 120));
  const points = [];
  let day = from;
  for (let i = 0; day <= to; i++, day = addDaysIso(day, 1)) {
    balance += changes.get(day) || 0;
    if (i % step === 0 || day === to) points.push({ date: day, balance_php: roundMoney(balance) });
  }
  return points;
}

/** Balance for the next 30 days if every planned payment happens on its due date. */
function outlook(db, ownerId, accountId) {
  const today = todayIso();
  const until = addDaysIso(today, 30);
  let balance = roundMoney(accountBalances(db, ownerId).filter((a) => !accountId || a.id === accountId)
    .reduce((sum, a) => sum + a.balance_php, 0));
  const payments = [];
  for (const plan of listPlans(db, ownerId)) {
    if (accountId && plan.entry.account_id !== accountId) continue;
    for (const due of dueDates(plan, until)) {
      payments.push({
        plan_id: plan.id,
        name: plan.name,
        date: due < today ? today : due,
        amount_php: plan.entry.tx_type === 'Income' ? plan.entry.amount_php : -plan.entry.amount_php
      });
    }
  }
  payments.sort((a, b) => a.date.localeCompare(b.date));
  const points = [];
  let lowest = null;
  for (let day = today; day <= until; day = addDaysIso(day, 1)) {
    balance = roundMoney(payments.filter((p) => p.date === day).reduce((sum, p) => sum + p.amount_php, balance));
    points.push({ date: day, balance_php: balance });
    if (!lowest || balance < lowest.balance_php) lowest = { date: day, balance_php: balance };
  }
  return { points, payments, lowest };
}

// ---------- Routes ----------

export function registerMoneyRoutes(router) {
  const base = '/api/owner/finances';
  // Every route here is for a signed-in owner, on their own records
  const route = (method, path, handle) => router.add(method, `${base}${path}`, async (ctx) => {
    if (!requireOwner(ctx)) return;
    const large = path === '/import' ? [5 * 1024 * 1024] : [];
    const body = method === 'GET' || method === 'DELETE' ? {} : await readJsonBody(ctx.req, ...large);
    const result = handle({ db: ctx.db, owner: ctx.user.id, id: Number(ctx.params.id) || 0, body, query: ctx.query });
    sendJson(ctx.res, method === 'POST' ? 201 : 200, result);
  });
  const log = (db, ownerId, entityType, entityId, action, name) => logAudit(db, {
    ownerId, entityType, entityId, action, note: `${entityType[0].toUpperCase()}${entityType.slice(1)}: ${name}`
  });
  const ok = { ok: true };
  const now = () => new Date().toISOString();

  // Accounts
  route('GET', '/accounts', ({ db, owner }) => {
    runDuePayments(db, owner);
    return {
      accounts: accountBalances(db, owner),
      transfers: db.prepare(`
        SELECT m.id, m.amount_php, m.tx_date, m.tx_time, m.note, f.name AS from_name, t.name AS to_name
        FROM money_moves m JOIN accounts f ON f.id = m.from_account_id JOIN accounts t ON t.id = m.to_account_id
        WHERE m.owner_id = ? AND m.kind = 'Transfer' ORDER BY m.tx_date DESC, m.tx_time DESC, m.id DESC
      `).all(owner)
    };
  });
  const accountRow = (db, owner, body, id = 0) => ({
    name: checkName(db, 'accounts', owner, body.name, id),
    opening_php: body.opening_php === null || body.opening_php === undefined ? 0
      : money(body.opening_php, 'Enter a valid opening balance.', { min: -1e12 }),
    low_balance_php: body.low_balance_php === null || body.low_balance_php === undefined ? null
      : money(body.low_balance_php, 'Enter a valid low balance.', { min: 0 })
  });
  route('POST', '/accounts', ({ db, owner, body }) => {
    if (!VALID_PAYMENT_METHODS.includes(body.kind)) fail('Choose GCash, Bank Transfer or Cash.');
    const row = accountRow(db, owner, body);
    const id = insert(db, 'accounts', { owner_id: owner, ...row, kind: body.kind, created_at: now() });
    log(db, owner, 'account', id, 'CREATE', row.name);
    return { id };
  });
  route('PATCH', '/accounts/:id', ({ db, owner, id, body }) => {
    const account = find(db, 'accounts', owner, id, 'account');
    const row = accountRow(db, owner, { ...account, ...body }, id);
    if (body.is_archived !== undefined) {
      if (body.is_archived && account.is_default) fail(`${account.name} receives reservation payments, so it cannot be archived.`);
      row.is_archived = body.is_archived ? 1 : 0;
    }
    update(db, 'accounts', id, row);
    log(db, owner, 'account', id, 'UPDATE', row.name);
    return ok;
  });
  route('DELETE', '/accounts/:id', ({ db, owner, id }) => {
    const account = find(db, 'accounts', owner, id, 'account');
    if (account.is_default) fail(`${account.name} receives reservation payments, so it cannot be deleted.`);
    const used = db.prepare(`
      SELECT 1 FROM transactions WHERE account_id = ?1
      UNION SELECT 1 FROM money_moves WHERE from_account_id = ?1 OR to_account_id = ?1
      UNION SELECT 1 FROM planned_payments WHERE json_extract(entry, '$.account_id') = ?1
      UNION SELECT 1 FROM templates WHERE json_extract(entry, '$.account_id') = ?1
    `).get(id);
    if (used) fail(`${account.name} is in use. Archive it instead to keep its records.`, 409);
    db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
    log(db, owner, 'account', id, 'DELETE', account.name);
    return ok;
  });
  // Corrects a balance, either with an entry for the difference or by changing the opening amount
  route('POST', '/accounts/:id/adjust', ({ db, owner, id, body }) => {
    const account = accountBalances(db, owner).find((a) => a.id === id) || fail('That account was not found.', 404);
    const difference = roundMoney(money(body.balance_php, 'Enter the correct balance.', { min: -1e12 }) - account.balance_php);
    if (difference === 0) fail('The balance is already correct.');
    if (body.method === 'opening') {
      update(db, 'accounts', id, { opening_php: roundMoney(account.opening_php + difference) });
      log(db, owner, 'account', id, 'UPDATE', `${account.name}, opening balance corrected`);
      return ok;
    }
    const parsed = parseEntry(db, owner, {
      tx_type: difference > 0 ? 'Income' : 'Expense',
      category: difference > 0 ? 'Other Income' : 'Other Expense',
      amount_php: Math.abs(difference),
      account_id: id,
      description: 'Balance adjustment'
    });
    if (parsed.error) fail(parsed.error, parsed.status);
    withTransaction(db, () => createEntry(db, owner, parsed));
    return ok;
  });

  // Transfers
  route('POST', '/transfers', ({ db, owner, body }) => {
    const from = openAccount(db, owner, body.from_account_id);
    const to = openAccount(db, owner, body.to_account_id);
    if (from.id === to.id) fail('Choose two different accounts.');
    const time = cleanText(body.tx_time, 5);
    if (time && !isValidTime(time)) fail('The time must look like 14:30.');
    const id = insert(db, 'money_moves', {
      owner_id: owner,
      kind: 'Transfer',
      amount_php: money(body.amount_php, 'Enter an amount greater than zero.'),
      from_account_id: from.id,
      to_account_id: to.id,
      tx_date: pastDate(body.tx_date),
      tx_time: time,
      note: cleanText(body.note, 240),
      created_at: now()
    });
    log(db, owner, 'transfer', id, 'CREATE', `${from.name} to ${to.name}`);
    return { id };
  });
  route('DELETE', '/transfers/:id', ({ db, owner, id }) => {
    const move = find(db, 'money_moves', owner, id, 'transfer');
    if (move.kind !== 'Transfer') fail('That transfer was not found.', 404);
    db.prepare('DELETE FROM money_moves WHERE id = ?').run(id);
    log(db, owner, 'transfer', id, 'DELETE', `₱${move.amount_php}`);
    return ok;
  });

  // Labels
  const labelRow = (db, owner, body, id) => ({
    name: checkName(db, 'labels', owner, body.name, id),
    color: LABEL_COLORS.includes(body.color) ? body.color : fail('Choose one of the label colors.')
  });
  route('GET', '/labels', ({ db, owner }) => ({
    labels: db.prepare('SELECT id, name, color FROM labels WHERE owner_id = ? ORDER BY LOWER(name)').all(owner),
    colors: LABEL_COLORS
  }));
  route('POST', '/labels', ({ db, owner, body }) => {
    const row = labelRow(db, owner, body, 0);
    return { label: { id: insert(db, 'labels', { owner_id: owner, ...row }), ...row } };
  });
  route('PATCH', '/labels/:id', ({ db, owner, id, body }) => {
    const row = labelRow(db, owner, { ...find(db, 'labels', owner, id, 'label'), ...body }, id);
    update(db, 'labels', id, row);
    return { label: { id, ...row } };
  });
  route('DELETE', '/labels/:id', ({ db, owner, id }) => {
    find(db, 'labels', owner, id, 'label');
    // A budget that followed only this label would otherwise start counting every expense
    const budget = db.prepare('SELECT name, label_ids FROM budgets WHERE owner_id = ?').all(owner)
      .find((b) => JSON.parse(b.label_ids).includes(id));
    if (budget) fail(`The budget "${budget.name}" uses this label. Remove it there first.`, 409);
    db.prepare('DELETE FROM labels WHERE id = ?').run(id);
    return ok;
  });

  // Templates
  route('GET', '/templates', ({ db, owner }) => ({
    templates: db.prepare('SELECT id, name, entry FROM templates WHERE owner_id = ? ORDER BY LOWER(name)').all(owner)
      .map((t) => ({ ...t, entry: JSON.parse(t.entry) }))
  }));
  route('POST', '/templates', ({ db, owner, body }) => ({
    id: insert(db, 'templates', {
      owner_id: owner,
      name: checkName(db, 'templates', owner, body.name),
      entry: parseSavedEntry(db, owner, body.entry, { amountOptional: true })
    })
  }));
  route('DELETE', '/templates/:id', ({ db, owner, id }) => {
    find(db, 'templates', owner, id, 'template');
    db.prepare('DELETE FROM templates WHERE id = ?').run(id);
    return ok;
  });

  // Planned payments
  route('GET', '/planned', ({ db, owner }) => {
    runDuePayments(db, owner);
    return { planned: listPlans(db, owner) };
  });
  route('POST', '/planned', ({ db, owner, body }) => {
    const row = parsePlan(db, owner, body);
    const id = insert(db, 'planned_payments', { owner_id: owner, ...row, created_at: now() });
    log(db, owner, 'planned payment', id, 'CREATE', row.name);
    return { id };
  });
  route('PATCH', '/planned/:id', ({ db, owner, id, body }) => {
    const row = parsePlan(db, owner, body, find(db, 'planned_payments', owner, id, 'planned payment'));
    update(db, 'planned_payments', id, row);
    log(db, owner, 'planned payment', id, 'UPDATE', row.name);
    return ok;
  });
  route('DELETE', '/planned/:id', ({ db, owner, id }) => {
    const plan = find(db, 'planned_payments', owner, id, 'planned payment');
    db.prepare('DELETE FROM planned_payments WHERE id = ?').run(id);
    log(db, owner, 'planned payment', id, 'DELETE', plan.name);
    return ok;
  });
  // `due_date` names the payment the owner was looking at, so a double click cannot record two
  const duePlan = (db, owner, id, body) => {
    const plan = find(db, 'planned_payments', owner, id, 'planned payment');
    const due = nextDate(plan) || fail('This planned payment has ended.', 409);
    if (body.due_date !== due) fail('This payment was already handled.', 409);
    return { plan, due };
  };
  route('POST', '/planned/:id/confirm', ({ db, owner, id, body }) => {
    const { plan, due } = duePlan(db, owner, id, body);
    const error = recordPlanned(db, plan, { tx_date: due < todayIso() ? due : todayIso() });
    return error ? fail(`It could not be recorded: ${error}`) : ok;
  });
  route('POST', '/planned/:id/skip', ({ db, owner, id, body }) => {
    const { plan, due } = duePlan(db, owner, id, body);
    update(db, 'planned_payments', id, { done_count: plan.done_count + 1 });
    log(db, owner, 'planned payment', id, 'UPDATE', `${plan.name}, skipped ${due}`);
    return ok;
  });

  // Budgets
  route('GET', '/budgets', ({ db, owner }) => {
    runDuePayments(db, owner);
    return { budgets: listBudgets(db, owner) };
  });
  route('GET', '/budgets/:id', ({ db, owner, id }) => ({
    budget: budgetView(db, owner, find(db, 'budgets', owner, id, 'budget'), listPlans(db, owner), { detail: true })
  }));
  route('POST', '/budgets', ({ db, owner, body }) => {
    const row = parseBudget(db, owner, body);
    const id = insert(db, 'budgets', { owner_id: owner, ...row, created_at: now() });
    log(db, owner, 'budget', id, 'CREATE', row.name);
    return { id };
  });
  route('PATCH', '/budgets/:id', ({ db, owner, id, body }) => {
    const budget = find(db, 'budgets', owner, id, 'budget');
    const row = parseBudget(db, owner, {
      ...budget, categories: JSON.parse(budget.categories), label_ids: JSON.parse(budget.label_ids), ...body
    });
    if (body.is_archived !== undefined) row.is_archived = body.is_archived ? 1 : 0;
    update(db, 'budgets', id, row);
    log(db, owner, 'budget', id, 'UPDATE', row.name);
    return ok;
  });
  route('DELETE', '/budgets/:id', ({ db, owner, id }) => {
    const budget = find(db, 'budgets', owner, id, 'budget');
    db.prepare('DELETE FROM budgets WHERE id = ?').run(id);
    log(db, owner, 'budget', id, 'DELETE', budget.name);
    return ok;
  });

  // Goals: a note of what is set aside. Saving toward a goal does not move money.
  const goalRow = (body) => ({
    name: need(cleanText(body.name, 80), 'Say what you are saving for.'),
    target_php: money(body.target_php, 'Enter a target greater than zero.'),
    target_date: optionalDate(body.target_date, 'Choose a valid target date.')
  });
  route('GET', '/goals', ({ db, owner }) => ({
    goals: db.prepare("SELECT * FROM goals WHERE owner_id = ? ORDER BY CASE status WHEN 'Active' THEN 0 WHEN 'Paused' THEN 1 ELSE 2 END, id")
      .all(owner).map((g) => goalView(db, g))
  }));
  route('POST', '/goals', ({ db, owner, body }) => withTransaction(db, () => {
    const row = goalRow(body);
    const saved = body.saved_php ? money(body.saved_php, 'Enter a valid saved amount.') : 0;
    const id = insert(db, 'goals', { owner_id: owner, ...row, created_at: now() });
    if (saved > 0) insert(db, 'goal_savings', { goal_id: id, amount_php: saved, saved_date: todayIso(), is_start: 1 });
    log(db, owner, 'goal', id, 'CREATE', row.name);
    return { id };
  }));
  route('PATCH', '/goals/:id', ({ db, owner, id, body }) => {
    const row = goalRow({ ...find(db, 'goals', owner, id, 'goal'), ...body });
    if (body.status !== undefined) {
      row.status = ['Active', 'Paused', 'Reached'].includes(body.status) ? body.status : fail('Unknown goal status.');
    }
    update(db, 'goals', id, row);
    log(db, owner, 'goal', id, 'UPDATE', row.name);
    return ok;
  });
  route('POST', '/goals/:id/savings', ({ db, owner, id, body }) => {
    const goal = goalView(db, find(db, 'goals', owner, id, 'goal'));
    const amount = money(body.amount_php, 'Enter an amount greater than zero.');
    if (body.take_out && amount > goal.saved_php) fail('That is more than you have saved.');
    insert(db, 'goal_savings', { goal_id: id, amount_php: body.take_out ? -amount : amount, saved_date: todayIso() });
    return ok;
  });
  route('DELETE', '/goals/:id', ({ db, owner, id }) => {
    const goal = find(db, 'goals', owner, id, 'goal');
    db.prepare('DELETE FROM goals WHERE id = ?').run(id);
    log(db, owner, 'goal', id, 'DELETE', goal.name);
    return ok;
  });

  // Debts
  route('GET', '/debts', ({ db, owner }) => ({ debts: listDebts(db, owner) }));
  route('POST', '/debts', ({ db, owner, body }) => withTransaction(db, () => {
    if (!['Lent', 'Borrowed'].includes(body.direction)) fail('Choose whether you lent or borrowed.');
    const row = parseDebt(body);
    const id = insert(db, 'debts', { owner_id: owner, direction: body.direction, ...row, created_at: now() });
    addDebtMove(db, find(db, 'debts', owner, id, 'debt'), 'Increase', { ...body, tx_date: row.debt_date, note: '' });
    log(db, owner, 'debt', id, 'CREATE', row.person);
    return { id };
  }));
  route('PATCH', '/debts/:id', ({ db, owner, id, body }) => {
    const debt = debtView(db, find(db, 'debts', owner, id, 'debt'));
    const row = parseDebt({ ...debt, ...body });
    if (body.status === 'Forgiven' && debt.left_php > 0) row.status = 'Forgiven';
    else if (body.status === 'Open' && debt.left_php > 0) row.status = 'Open';
    else if (body.status !== undefined) fail('That debt cannot be changed that way.');
    update(db, 'debts', id, row);
    log(db, owner, 'debt', id, 'UPDATE', row.status && row.status !== debt.status ? `${row.person}, now ${row.status.toLowerCase()}` : row.person);
    return ok;
  });
  route('POST', '/debts/:id/moves', ({ db, owner, id, body }) => withTransaction(db, () => {
    const debt = debtView(db, find(db, 'debts', owner, id, 'debt'));
    if (debt.status !== 'Open') fail('This debt is closed. Reopen it first.', 409);
    const effect = body.effect === 'Increase' ? 'Increase' : 'Repay';
    if (effect === 'Repay' && roundMoney(body.amount_php) > debt.left_php) fail('That is more than what is left to repay.');
    addDebtMove(db, debt, effect, body);
    const { left_php: left } = debtView(db, debt);
    if (left <= 0) update(db, 'debts', id, { status: 'Paid' });
    log(db, owner, 'debt', id, 'UPDATE', `${debt.person}, ${effect === 'Repay' ? 'repaid' : 'added'} ₱${roundMoney(body.amount_php)}`);
    return { left_php: left };
  }));
  route('DELETE', '/debts/:id', ({ db, owner, id }) => {
    const debt = find(db, 'debts', owner, id, 'debt');
    db.prepare('DELETE FROM debts WHERE id = ?').run(id);
    log(db, owner, 'debt', id, 'DELETE', debt.person);
    return ok;
  });

  // Reports
  route('GET', '/report', ({ db, owner, query }) => {
    runDuePayments(db, owner);
    const today = todayIso();
    const first = db.prepare('SELECT MIN(tx_date) AS day FROM transactions WHERE owner_id = ? AND is_void = 0').get(owner).day || today;
    const from = optionalDate(query.get('from'), 'Choose a valid start date.') || first;
    const to = optionalDate(query.get('to'), 'Choose a valid end date.') || today;
    if (from > to) fail('The start date must be before the end date.');
    if (from < '1990-01-01' || to > addDaysIso(today, 366)) fail('Choose dates between 1990 and a year from now.');
    const accountId = query.get('account_id') ? find(db, 'accounts', owner, query.get('account_id'), 'account').id : null;
    const labelId = query.get('label_id') ? find(db, 'labels', owner, query.get('label_id'), 'label').id : null;
    return { ...report(db, owner, { from, to, accountId, labelId }), outlook: outlook(db, owner, accountId) };
  });

  // Import: every row is checked first, and nothing is saved unless all of them are good
  route('POST', '/import', ({ db, owner, body }) => {
    const rows = Array.isArray(body.rows) ? body.rows : [];
    if (rows.length === 0) fail('The file has no entries.');
    if (rows.length > MAX_IMPORT_ROWS) fail(`Import up to ${MAX_IMPORT_ROWS} entries at a time.`);
    const accounts = new Map(accountBalances(db, owner).map((a) => [a.name.toLowerCase(), a.id]));
    const key = (t) => [t.tx_date, t.tx_time, t.tx_type, t.category, t.amount_php, t.account_id, t.description].join('|');
    const known = new Set(db.prepare('SELECT * FROM transactions WHERE owner_id = ? AND is_void = 0').all(owner).map(key));
    const ready = [];
    let skipped = 0;
    rows.forEach((raw, i) => {
      const row = raw && typeof raw === 'object' ? raw : {};
      const accountId = accounts.get(cleanText(row.account, 80).toLowerCase());
      if (!accountId) fail(`Row ${i + 2}: there is no account called "${cleanText(row.account, 80)}".`);
      const parsed = parseEntry(db, owner, {
        tx_type: row.tx_type,
        amount_php: row.amount_php,
        category: row.category,
        tx_date: String(row.tx_date ?? ''),
        tx_time: row.tx_time,
        payee: row.payee,
        place: row.place,
        description: row.description,
        account_id: accountId
      }, null, { allowArchived: true });
      if (parsed.error) fail(`Row ${i + 2}: ${parsed.error}`);
      if (known.has(key(parsed.value))) skipped += 1;
      else ready.push(parsed);
    });
    withTransaction(db, () => ready.forEach((parsed) => createEntry(db, owner, parsed, { note: 'Imported from a file' })));
    return { imported: ready.length, skipped };
  });
}
