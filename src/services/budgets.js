import { nowIso } from '../clock.js';
import { logAudit } from '../db.js';
import { failField } from '../errors.js';
import { roundHalfUp, sqlCentavos, sum, toCentavos, toPhp } from '../money.js';
import { periodAround } from '../schedule.js';
import { VALID_EXPENSE_CATEGORIES, addDaysIso, cleanText, daysBetween } from '../validators.js';
import { checkLabelIds, optionalDate, positiveAmount } from './entries.js';
import { checkVersion, findOwned, insertRow, updateVersioned } from './operations.js';
import { pendingUntil } from './plans.js';

const HISTORY_DAYS = 90;
const MIN_HISTORY_DAYS = 30;
const MIN_EXPENSE_DATES = 3;
export const PERIODS = ['Weekly', 'Monthly', 'Yearly', 'One-Time'];

const inflate = (raw) => ({ ...raw, categories: JSON.parse(raw.categories), label_ids: JSON.parse(raw.label_ids), account_ids: JSON.parse(raw.account_ids) });

/** Category or label, then account. No category and no label means every expense. */
const matches = (budget, entry) => (budget.account_ids.length === 0 || budget.account_ids.includes(entry.account_id))
  && ((budget.categories.length === 0 && budget.label_ids.length === 0)
    || budget.categories.includes(entry.category)
    || entry.label_ids.some((id) => budget.label_ids.includes(id)));

function expensesBetween(db, ownerId, from, to) {
  return db.prepare(`
    SELECT t.id, ${sqlCentavos('t.amount_php')} AS cents, t.amount_php, t.category, t.account_id, t.tx_date, t.description, t.planned_id,
      (SELECT GROUP_CONCAT(label_id) FROM transaction_labels tl WHERE tl.transaction_id = t.id) AS labels
    FROM transactions t
    WHERE t.owner_id = ? AND t.is_void = 0 AND t.tx_type = 'Expense' AND t.tx_date BETWEEN ? AND ?
    ORDER BY t.tx_date DESC, t.tx_time DESC, t.id DESC
  `).all(ownerId, from, to).map(({ labels, ...t }) => ({ ...t, label_ids: labels ? labels.split(',').map(Number) : [] }));
}

// ---------- Limits over time ----------

/** This period's own limit, else the latest change that already applied, else the original amount. */
export function limitFor(db, budget, periodStart) {
  const own = db.prepare('SELECT amount_centavos AS c FROM budget_period_overrides WHERE budget_id = ? AND period_start = ?').get(budget.id, periodStart);
  if (own) return { cents: own.c, from: 'period' };
  const changed = db.prepare(`
    SELECT amount_centavos AS c FROM budget_default_limits WHERE budget_id = ? AND effective_period_start <= ? ORDER BY effective_period_start DESC LIMIT 1
  `).get(budget.id, periodStart);
  return changed ? { cents: changed.c, from: 'default' } : { cents: toCentavos(budget.amount_php), from: 'original' };
}

const limitHistory = (db, id) => ({
  defaults: db.prepare('SELECT effective_period_start AS from_period, amount_centavos FROM budget_default_limits WHERE budget_id = ? ORDER BY effective_period_start').all(id)
    .map((l) => ({ from_period: l.from_period, amount_php: toPhp(l.amount_centavos) })),
  overrides: db.prepare('SELECT period_start, amount_centavos FROM budget_period_overrides WHERE budget_id = ? ORDER BY period_start').all(id)
    .map((l) => ({ period_start: l.period_start, amount_php: toPhp(l.amount_centavos) }))
});

/**
 * Changes the limit for this period only, or for this period and the later ones. Earlier periods keep
 * the limit they had. Returns later periods that keep a limit of their own.
 */
function setLimit(db, budget, periodStart, cents, scope) {
  const now = nowIso(db);
  if (scope === 'period') {
    db.prepare(`
      INSERT INTO budget_period_overrides (budget_id, period_start, amount_centavos, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(budget_id, period_start) DO UPDATE SET amount_centavos = excluded.amount_centavos, created_at = excluded.created_at
    `).run(budget.id, periodStart, cents, now);
    return [];
  }
  db.prepare(`
    INSERT INTO budget_default_limits (budget_id, effective_period_start, amount_centavos, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(budget_id, effective_period_start) DO UPDATE SET amount_centavos = excluded.amount_centavos, created_at = excluded.created_at
  `).run(budget.id, periodStart, cents, now);
  // The new limit replaces one set for this period alone; later ones were chosen on purpose and stay
  db.prepare('DELETE FROM budget_period_overrides WHERE budget_id = ? AND period_start = ?').run(budget.id, periodStart);
  return db.prepare('SELECT period_start, amount_centavos FROM budget_period_overrides WHERE budget_id = ? AND period_start > ? ORDER BY period_start')
    .all(budget.id, periodStart).map((o) => ({ period_start: o.period_start, amount_php: toPhp(o.amount_centavos) }));
}

// ---------- Forecast ----------

/**
 * The usual daily spend on ordinary (not planned) expenses in the last 90 days, times the days left.
 * Null when there is too little to go on: fewer than three expense dates, or less than 30 days of them.
 */
function usualSpending(history, today, remainingDays) {
  if (history.length === 0) return { cents: null, dates: 0, observed_days: 0 };
  const earliest = history.reduce((min, t) => (t.tx_date < min ? t.tx_date : min), today);
  const span = daysBetween(earliest, today);
  const dates = new Set(history.map((t) => t.tx_date)).size;
  const observed = Math.min(HISTORY_DAYS, Math.max(MIN_HISTORY_DAYS, span));
  if (dates < MIN_EXPENSE_DATES || span < MIN_HISTORY_DAYS) return { cents: null, dates, observed_days: span };
  return { cents: roundHalfUp((sum(history, (t) => t.cents) / observed) * remainingDays), dates, observed_days: observed };
}

function budgetView(db, ownerId, raw, today, pending, { detail = false } = {}) {
  const budget = inflate(raw);
  const { from, to } = periodAround(budget, today);
  const { cents: limit, from: limitSource } = limitFor(db, budget, from);
  const phase = today < from ? 'Future' : today > to ? 'Final' : 'Current';

  const entries = phase === 'Future' ? [] : expensesBetween(db, ownerId, from, to < today ? to : today).filter((t) => matches(budget, t));
  const actual = sum(entries, (t) => t.cents);

  const waiting = phase === 'Final' ? [] : pending.filter((p) => p.entry.tx_type === 'Expense' && p.date <= to && matches(budget, p.entry));
  const overdue = waiting.filter((p) => p.date < from);
  const inPeriod = waiting.filter((p) => p.date >= from);
  const overdueCents = sum(overdue, (p) => p.cents);
  const plannedCents = sum(inPeriod, (p) => p.cents);
  const outstanding = overdueCents + plannedCents;

  const recurring = budget.period !== 'One-Time';
  const daysAfterToday = phase === 'Current' ? daysBetween(today, to) : 0;
  const usual = recurring && phase === 'Current'
    ? usualSpending(expensesBetween(db, ownerId, addDaysIso(today, -HISTORY_DAYS), addDaysIso(today, -1)).filter((t) => t.planned_id === null && matches(budget, t)), today, daysAfterToday)
    : { cents: null, dates: 0, observed_days: 0 };

  const forecast = phase === 'Final' ? actual : actual + outstanding + (usual.cents || 0);
  const needsHistory = recurring && phase === 'Current' && usual.cents === null && daysAfterToday > 0;
  const status = actual > limit ? 'Over Budget'
    : phase === 'Final' ? 'Final'
      : forecast > limit ? 'Trending Over'
        : phase === 'Future' ? 'Not Started'
          : needsHistory ? 'Needs History' : 'On Track';
  const daysLeft = phase === 'Current' ? daysAfterToday + 1 : 0;

  const view = {
    ...budget,
    amount_php: toPhp(limit),
    original_amount_php: raw.amount_php,
    limit_source: limitSource,
    from,
    to,
    phase,
    spent_php: toPhp(actual),
    planned_php: toPhp(plannedCents),
    overdue_php: toPhp(overdueCents),
    usual_php: usual.cents === null ? null : toPhp(usual.cents),
    usual_basis: { expense_dates: usual.dates, observed_days: usual.observed_days, available: usual.cents !== null },
    expected_php: toPhp(forecast),
    left_php: toPhp(limit - actual),
    days_left: daysLeft,
    daily_allowance_php: daysLeft > 0 ? toPhp(Math.floor(Math.max(0, limit - actual - outstanding) / daysLeft)) : 0,
    status,
    at_limit: actual === limit,
    past_75: actual * 4 >= limit * 3
  };
  if (!detail) return view;

  const past = [];
  if (recurring) {
    for (let day = addDaysIso(from, -1); past.length < 6; day = addDaysIso(past[0].from, -1)) {
      const p = periodAround(budget, day);
      const spent = sum(expensesBetween(db, ownerId, p.from, p.to).filter((t) => matches(budget, t)), (t) => t.cents);
      past.unshift({ ...p, spent_php: toPhp(spent), limit_php: toPhp(limitFor(db, budget, p.from).cents) });
    }
  }
  const asLine = (p) => ({ plan_id: p.plan_id, occurrence_id: p.occurrence_id, name: p.name, date: p.date, amount_php: toPhp(p.cents) });
  return {
    ...view,
    entries: entries.map(({ cents: _c, ...t }) => t),
    planned: inPeriod.map(asLine),
    overdue_planned: overdue.map(asLine),
    past,
    limits: limitHistory(db, budget.id),
    archived_labels: db.prepare('SELECT id, name FROM labels WHERE owner_id = ? AND is_archived = 1').all(ownerId).filter((l) => budget.label_ids.includes(l.id))
  };
}

const lastDayNeeded = (today) => `${today.slice(0, 4)}-12-31`;

function pendingFor(db, ownerId, budgets, today) {
  // Far enough for a weekly period that runs into January, or a one-time budget that ends later
  const until = budgets.reduce((max, b) => (b.end_date && b.end_date > max ? b.end_date : max), addDaysIso(lastDayNeeded(today), 7));
  return pendingUntil(db, ownerId, until);
}

export function listBudgets(db, ownerId, today, { activeOnly = false } = {}) {
  const rows = db.prepare(`SELECT * FROM budgets WHERE owner_id = ? ${activeOnly ? 'AND is_archived = 0' : ''} ORDER BY is_archived, id`).all(ownerId);
  if (rows.length === 0) return [];
  const pending = pendingFor(db, ownerId, rows, today);
  return rows.map((b) => budgetView(db, ownerId, b, today, pending));
}

export function budgetDetail(db, ownerId, id, today) {
  const row = findOwned(db, 'budgets', ownerId, id, 'budget');
  return budgetView(db, ownerId, row, today, pendingFor(db, ownerId, [row], today), { detail: true });
}

// ---------- Saving ----------

function parseBudget(db, ownerId, body) {
  const list = (raw) => (Array.isArray(raw) ? raw : []);
  const accountIds = [...new Set(list(body.account_ids).map(Number))];
  const own = new Set(db.prepare('SELECT id FROM accounts WHERE owner_id = ?').all(ownerId).map((a) => a.id));
  if (accountIds.some((id) => !own.has(id))) failField('account_ids', 'One of those accounts was not found.', 404);
  const unknown = list(body.categories).filter((c) => !VALID_EXPENSE_CATEGORIES.includes(c));
  if (unknown.length > 0) failField('categories', 'A budget can only follow expense categories.');
  const row = {
    name: cleanText(body.name, 80) || failField('name', 'Give the budget a name.'),
    period: PERIODS.includes(body.period) ? body.period : failField('period', 'Choose a budget period.'),
    purpose: cleanText(body.purpose, 240),
    categories: JSON.stringify(VALID_EXPENSE_CATEGORIES.filter((c) => list(body.categories).includes(c))),
    label_ids: JSON.stringify(checkLabelIds(db, ownerId, list(body.label_ids))),
    account_ids: JSON.stringify(accountIds),
    warn_at_75: body.warn_at_75 ? 1 : 0,
    start_date: null,
    end_date: null
  };
  if (row.period === 'One-Time') {
    row.start_date = optionalDate(body.start_date, 'start_date', 'Choose a valid start date.') || failField('start_date', 'Choose a start date.');
    row.end_date = optionalDate(body.end_date, 'end_date', 'Choose a valid end date.') || failField('end_date', 'Choose an end date.');
    if (row.end_date < row.start_date) failField('end_date', 'The end date must be on or after the start date.');
  }
  return row;
}

export function createBudget(db, ownerId, body) {
  const cents = positiveAmount(body.amount_php, 'amount_php', 'Enter a budget amount greater than zero.');
  const row = { ...parseBudget(db, ownerId, body), amount_php: toPhp(cents) };
  const id = insertRow(db, 'budgets', { owner_id: ownerId, ...row, created_at: nowIso(db) });
  logAudit(db, { ownerId, entityType: 'budget', entityId: id, action: 'CREATE', afterObj: row, note: `Budget: ${row.name}` });
  return { id, row_version: 1 };
}

export function updateBudget(db, ownerId, id, body, today) {
  const stored = findOwned(db, 'budgets', ownerId, id, 'budget');
  checkVersion(stored, body.expected_version);
  const budget = inflate(stored);
  const row = parseBudget(db, ownerId, { ...budget, ...body });
  if (body.is_archived !== undefined) row.is_archived = body.is_archived ? 1 : 0;

  const { from } = periodAround(row, today);
  const before = limitFor(db, budget, periodAround(budget, today).from).cents;
  const periodChanged = row.period !== budget.period || (row.period === 'One-Time' && row.start_date !== budget.start_date);
  let kept = [];
  let after = before;
  if (body.amount_php !== undefined) after = positiveAmount(body.amount_php, 'amount_php', 'Enter a budget amount greater than zero.');
  if (after !== before || periodChanged) {
    const scope = body.limit_scope ?? 'future';
    if (!['period', 'future'].includes(scope)) failField('limit_scope', 'Choose this period only, or this and future periods.');
    // A one-time budget has a single period, and a new kind of period starts its own line of limits
    kept = setLimit(db, budget, from, after, row.period === 'One-Time' ? 'future' : scope);
  }
  const version = updateVersioned(db, 'budgets', { id, ownerId, version: stored.row_version }, row);
  const archive = body.is_archived !== undefined && row.is_archived !== stored.is_archived;
  logAudit(db, {
    ownerId, entityType: 'budget', entityId: id, action: archive ? (row.is_archived ? 'ARCHIVE' : 'UNARCHIVE') : 'UPDATE',
    beforeObj: { ...row, name: stored.name, limit_php: toPhp(before) },
    afterObj: { ...row, limit_php: toPhp(after), ...(after === before ? {} : { limit_scope: body.limit_scope ?? 'future', period_start: from }) },
    note: `Budget: ${row.name}`
  });
  return { ok: true, row_version: version, kept_overrides: kept };
}

export function deleteBudget(db, ownerId, id, body) {
  const budget = findOwned(db, 'budgets', ownerId, id, 'budget');
  checkVersion(budget, body.expected_version);
  db.prepare('DELETE FROM budgets WHERE id = ?').run(id);
  logAudit(db, { ownerId, entityType: 'budget', entityId: id, action: 'DELETE', beforeObj: budget, note: `Budget: ${budget.name}` });
  return { ok: true };
}
