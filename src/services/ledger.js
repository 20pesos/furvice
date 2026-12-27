import { fail } from '../errors.js';
import { sqlCentavos, toCentavos, toPhp } from '../money.js';
import { parseFilters, parseSort, resolveDates } from './filters.js';
import { findOwned } from './operations.js';
import { entryCapabilities, entryLinks, SOURCE_CASE, SOURCE_JOINS } from './sources.js';

// The ledger puts entries, transfers and loan movements in one list without copying them.
// Reports, cat costs and exports use the same conditions, so a total always matches its list.

const marks = (list) => list.map(() => '?').join(', ');
const like = (text) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Conditions on an income or expense (alias t, with SOURCE_JOINS). Returns null when nothing can match. */
export function entryConditions(ownerId, filters, dates) {
  const kinds = (filters.kind || ['Income', 'Expense']).filter((k) => k === 'Income' || k === 'Expense');
  if (kinds.length === 0) return null;
  const where = ['t.owner_id = ?', `t.tx_type IN (${marks(kinds)})`];
  const args = [ownerId, ...kinds];
  const add = (sql, ...values) => {
    where.push(sql);
    args.push(...values);
  };
  const status = filters.status || 'active';
  if (status !== 'all') add('t.is_void = ?', status === 'voided' ? 1 : 0);
  if (dates.from) add('t.tx_date >= ?', dates.from);
  if (dates.to) add('t.tx_date <= ?', dates.to);
  if (filters.category) add(`t.category IN (${marks(filters.category)})`, ...filters.category);
  if (filters.account) add(`t.account_id IN (${marks(filters.account)})`, ...filters.account);
  if (filters.grouping) add(`t.grouping_mode IN (${marks(filters.grouping)})`, ...filters.grouping);
  if (filters.group) add(`t.group_id IN (${marks(filters.group)})`, ...filters.group);
  if (filters.label) add(`EXISTS (SELECT 1 FROM transaction_labels fl WHERE fl.transaction_id = t.id AND fl.label_id IN (${marks(filters.label)}))`, ...filters.label);
  if (filters.cat) {
    // Saved shares decide, not who is in a group today
    const ids = filters.cat.filter((c) => c !== 'none');
    const any = [];
    if (ids.length > 0) any.push(`EXISTS (SELECT 1 FROM transaction_allocations fa WHERE fa.transaction_id = t.id AND fa.cat_id IN (${marks(ids)}))`);
    if (filters.cat.includes('none')) any.push('NOT EXISTS (SELECT 1 FROM transaction_allocations fa WHERE fa.transaction_id = t.id)');
    add(`(${any.join(' OR ')})`, ...ids);
  }
  if (filters.source) {
    const wanted = filters.source.filter((s) => s !== 'Transfer' && s !== 'Loan');
    if (wanted.length === 0) return null;
    add(`(${SOURCE_CASE}) IN (${marks(wanted)})`, ...wanted);
  }
  if (filters.has_receipt !== undefined) {
    add(`${filters.has_receipt ? '' : 'NOT '}EXISTS (SELECT 1 FROM transaction_attachments ta WHERE ta.transaction_id = COALESCE(t.split_parent_id, t.id))`);
  }
  if (filters.q) {
    const term = like(filters.q);
    add(`(t.description LIKE ? ESCAPE '\\' OR t.payee LIKE ? ESCAPE '\\' OR t.place LIKE ? ESCAPE '\\' OR t.category LIKE ? ESCAPE '\\')`, term, term, term, term);
  }
  return { sql: where.join(' AND '), args };
}

function moveConditions(ownerId, filters, dates) {
  // Transfers and loans have no category, label, cat or receipt, so such a filter leaves them out
  if (filters.category || filters.label || filters.cat || filters.group || filters.grouping || filters.has_receipt === true) return null;
  const pick = (list) => (list ? ['Transfer', 'Loan'].filter((k) => list.includes(k)) : ['Transfer', 'Loan']);
  const kinds = pick(filters.kind).filter((k) => pick(filters.source).includes(k));
  if (kinds.length === 0) return null;
  const stored = kinds.map((k) => (k === 'Loan' ? 'Debt' : k));
  const where = ['m.owner_id = ?', `m.kind IN (${marks(stored)})`];
  const args = [ownerId, ...stored];
  const add = (sql, ...values) => {
    where.push(sql);
    args.push(...values);
  };
  const status = filters.status || 'active';
  if (status !== 'all') add('m.is_void = ?', status === 'voided' ? 1 : 0);
  if (dates.from) add('m.tx_date >= ?', dates.from);
  if (dates.to) add('m.tx_date <= ?', dates.to);
  if (filters.account) {
    add(`(m.from_account_id IN (${marks(filters.account)}) OR m.to_account_id IN (${marks(filters.account)}))`, ...filters.account, ...filters.account);
  }
  if (filters.q) add("(m.note LIKE ? ESCAPE '\\' OR d.person LIKE ? ESCAPE '\\')", like(filters.q), like(filters.q));
  return { sql: where.join(' AND '), args };
}

/** The combined list as one SQL table: kind_rank 0 = entry, 1 = transfer or loan. `impact` is on the chosen accounts. */
function combined(ownerId, filters, dates) {
  const entry = entryConditions(ownerId, filters, dates);
  const move = moveConditions(ownerId, filters, dates);
  const own = filters.account ? `IN (${filters.account.join(', ')})` : 'IS NOT NULL'; // checked integers
  const parts = [];
  const args = [];
  if (entry) {
    parts.push(`SELECT 0 AS kind_rank, t.id, t.tx_date, t.tx_time, t.tx_type AS kind, t.is_void, ${sqlCentavos('t.amount_php')} AS cents,
      CASE t.tx_type WHEN 'Income' THEN 1 ELSE -1 END * ${sqlCentavos('t.amount_php')} AS impact
      FROM transactions t ${SOURCE_JOINS} WHERE ${entry.sql}`);
    args.push(...entry.args);
  }
  if (move) {
    parts.push(`SELECT 1 AS kind_rank, m.id, m.tx_date, m.tx_time, CASE m.kind WHEN 'Debt' THEN 'Loan' ELSE 'Transfer' END AS kind, m.is_void,
      ${sqlCentavos('m.amount_php')} AS cents,
      (CASE WHEN m.to_account_id ${own} THEN 1 ELSE 0 END - CASE WHEN m.from_account_id ${own} THEN 1 ELSE 0 END) * ${sqlCentavos('m.amount_php')} AS impact
      FROM money_moves m LEFT JOIN debts d ON d.id = m.debt_id WHERE ${move.sql}`);
    args.push(...move.args);
  }
  return parts.length > 0 ? { sql: parts.join(' UNION ALL '), args } : null;
}

/** What the chosen cats' own saved shares come to, next to totals that count whole entries. Null without a cat filter. */
export function catShare(db, ownerId, filters, dates) {
  const ids = (filters.cat || []).filter((c) => c !== 'none');
  const entry = ids.length > 0 && entryConditions(ownerId, { ...filters, status: 'active' }, dates);
  if (!entry) return null;
  const share = db.prepare(`
    SELECT COALESCE(SUM(CASE t.tx_type WHEN 'Income' THEN ${sqlCentavos('a.allocated_amount_php')} END), 0) AS income,
      COALESCE(SUM(CASE t.tx_type WHEN 'Expense' THEN ${sqlCentavos('a.allocated_amount_php')} END), 0) AS expense
    FROM transactions t ${SOURCE_JOINS} JOIN transaction_allocations a ON a.transaction_id = t.id AND a.cat_id IN (${marks(ids)}) WHERE ${entry.sql}
  `).get(...ids, ...entry.args);
  return { income_php: toPhp(share.income), expense_php: toPhp(share.expense) };
}

const encodeCursor = (values) => Buffer.from(JSON.stringify(values)).toString('base64url');
function decodeCursor(raw, length) {
  try {
    const values = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (Array.isArray(values) && values.length === length && values.every((v) => typeof v === 'string' || Number.isInteger(v))) return values;
  } catch {
    // handled below
  }
  return fail('That page of the list no longer exists. Start from the top.', 400, 'BAD_CURSOR');
}

const EMPTY_TOTALS = {
  income_php: 0, expense_php: 0, cash_margin_php: 0, transferred_php: 0, loans_in_php: 0, loans_out_php: 0, account_impact_php: 0
};

/** One page of the ledger, with totals over the whole filtered list. */
export function listLedger(db, ownerId, { filters, sort, today, limit = 50, cursor = null }) {
  const dates = resolveDates(filters, today);
  const base = combined(ownerId, filters, dates);
  const scope = { filters, sort, from: dates.from, to: dates.to };
  if (!base) return { items: [], next_cursor: null, count: 0, voided_count: 0, full_filter_totals: EMPTY_TOTALS, cat_share: null, filter_scope: scope, as_of_date: today };

  // Totals count active records only, even when voided ones are listed
  const t = db.prepare(`
    SELECT COUNT(*) AS n, COALESCE(SUM(is_void), 0) AS voided,
      COALESCE(SUM(CASE WHEN is_void = 0 AND kind = 'Income' THEN cents END), 0) AS income,
      COALESCE(SUM(CASE WHEN is_void = 0 AND kind = 'Expense' THEN cents END), 0) AS expense,
      COALESCE(SUM(CASE WHEN is_void = 0 AND kind = 'Transfer' THEN cents END), 0) AS transferred,
      COALESCE(SUM(CASE WHEN is_void = 0 AND kind = 'Loan' AND impact > 0 THEN impact END), 0) AS loans_in,
      COALESCE(SUM(CASE WHEN is_void = 0 AND kind = 'Loan' AND impact < 0 THEN -impact END), 0) AS loans_out,
      COALESCE(SUM(CASE WHEN is_void = 0 THEN impact END), 0) AS impact
    FROM (${base.sql})
  `).get(...base.args);

  const keys = sort.by === 'amount' ? ['cents', 'tx_date', 'kind_rank', 'id'] : ['tx_date', 'tx_time', 'kind_rank', 'id'];
  const after = cursor ? decodeCursor(cursor, keys.length) : null;
  const rows = db.prepare(`
    SELECT * FROM (${base.sql})
    ${after ? `WHERE (${keys.join(', ')}) ${sort.dir === 'asc' ? '>' : '<'} (${marks(keys)})` : ''}
    ORDER BY ${keys.map((k) => `${k} ${sort.dir === 'asc' ? 'ASC' : 'DESC'}`).join(', ')} LIMIT ?
  `).all(...base.args, ...(after || []), limit + 1);
  const page = rows.slice(0, limit);

  const running = filters.account?.length === 1 && sort.by === 'date' ? runningBalances(db, ownerId, filters.account[0], page) : null;
  const items = page.map((row) => ({
    ...(row.kind_rank === 0 ? entryItem(db, row) : moveItem(db, row, filters.account)),
    ...(running ? { running_balance_php: running.get(`${row.kind_rank}:${row.id}`) ?? null } : {})
  }));
  return {
    items,
    next_cursor: rows.length > limit ? encodeCursor(keys.map((k) => page.at(-1)[k])) : null,
    count: t.n,
    voided_count: t.voided,
    full_filter_totals: {
      income_php: toPhp(t.income), expense_php: toPhp(t.expense), cash_margin_php: toPhp(t.income - t.expense),
      transferred_php: toPhp(t.transferred), loans_in_php: toPhp(t.loans_in), loans_out_php: toPhp(t.loans_out),
      account_impact_php: toPhp(t.impact)
    },
    cat_share: catShare(db, ownerId, filters, dates),
    filter_scope: scope,
    as_of_date: today
  };
}

/** The account's balance right after each record on the page, counting every earlier active movement. */
function runningBalances(db, ownerId, accountId, page) {
  if (page.length === 0) return new Map();
  const wanted = new Set(page.filter((r) => !r.is_void).map((r) => `${r.kind_rank}:${r.id}`));
  const newest = page.reduce((max, r) => (r.tx_date > max ? r.tx_date : max), '');
  const all = combined(ownerId, { account: [accountId] }, { from: null, to: newest });
  let balance = toCentavos(db.prepare('SELECT opening_php FROM accounts WHERE id = ? AND owner_id = ?').get(accountId, ownerId).opening_php);
  const result = new Map();
  for (const r of db.prepare(`SELECT kind_rank, id, impact FROM (${all.sql}) ORDER BY tx_date, tx_time, kind_rank, id`).iterate(...all.args)) {
    balance += r.impact;
    const key = `${r.kind_rank}:${r.id}`;
    if (wanted.has(key)) result.set(key, toPhp(balance));
  }
  return result;
}

function entryItem(db, row) {
  const t = db.prepare(`
    SELECT t.*, a.name AS account_name, g.group_name, p.name AS plan_name,
      (SELECT COUNT(*) FROM transaction_attachments ta WHERE ta.transaction_id = COALESCE(t.split_parent_id, t.id)) AS receipts
    FROM transactions t LEFT JOIN accounts a ON a.id = t.account_id LEFT JOIN cat_groups g ON g.id = t.group_id
      LEFT JOIN planned_payments p ON p.id = t.planned_id
    WHERE t.id = ?
  `).get(row.id);
  const links = entryLinks(db, row.id);
  return {
    key: `entry:${t.id}`,
    kind: t.tx_type,
    id: t.id,
    row_version: t.row_version,
    tx_date: t.tx_date,
    tx_time: t.tx_time,
    category: t.category,
    movement: null,
    description: t.description,
    payee: t.payee,
    place: t.place,
    accounts: [{ id: t.account_id, name: t.account_name }],
    grouping_mode: t.grouping_mode,
    group_name: t.group_name,
    cats: db.prepare(`SELECT c.id, c.name FROM transaction_allocations a JOIN cats c ON c.id = a.cat_id WHERE a.transaction_id = ? ORDER BY c.id`).all(t.id),
    labels: db.prepare(`SELECT l.id, l.name, l.color FROM transaction_labels tl JOIN labels l ON l.id = tl.label_id WHERE tl.transaction_id = ? ORDER BY l.name`).all(t.id),
    receipt_count: t.receipts,
    source: links.source,
    was_imported: links.import_batch_id !== null,
    reservation_id: links.reservation_id,
    plan_id: links.plan_id,
    plan_name: t.plan_name,
    split_parent_id: t.split_parent_id,
    is_split: t.void_kind === 'Split',
    is_void: t.is_void === 1,
    void_reason: t.void_reason,
    amount_php: t.amount_php,
    impact_php: toPhp(row.impact),
    capabilities: entryCapabilities(t, links)
  };
}

const LOAN_WORDS = { Lent: { Increase: 'Lent', Repay: 'Repayment received' }, Borrowed: { Increase: 'Borrowed', Repay: 'Repayment made' } };

function moveItem(db, row, accountFilter) {
  const m = db.prepare(`
    SELECT m.*, f.name AS from_name, o.name AS to_name, d.person, d.direction, d.status AS debt_status
    FROM money_moves m LEFT JOIN accounts f ON f.id = m.from_account_id LEFT JOIN accounts o ON o.id = m.to_account_id
      LEFT JOIN debts d ON d.id = m.debt_id WHERE m.id = ?
  `).get(row.id);
  const isLoan = m.kind === 'Debt';
  const accounts = [
    ...(m.from_account_id ? [{ id: m.from_account_id, name: m.from_name, side: 'from' }] : []),
    ...(m.to_account_id ? [{ id: m.to_account_id, name: m.to_name, side: 'to' }] : [])
  ];
  return {
    key: `move:${m.id}`,
    kind: isLoan ? 'Loan' : 'Transfer',
    id: m.id,
    row_version: m.row_version,
    tx_date: m.tx_date,
    tx_time: m.tx_time,
    category: null,
    movement: isLoan ? LOAN_WORDS[m.direction][m.debt_effect] : 'Transfer',
    description: m.note,
    payee: isLoan ? m.person : '',
    place: '',
    accounts,
    cats: [],
    labels: [],
    receipt_count: 0,
    source: isLoan ? 'Loan' : 'Transfer',
    debt_id: m.debt_id,
    is_void: m.is_void === 1,
    void_reason: m.void_reason,
    amount_php: m.amount_php,
    // Between your own accounts nothing changes overall; seen from one account it does
    impact_php: toPhp(row.impact),
    no_cash_impact: isLoan && accounts.length === 0,
    filtered_to_account: Boolean(accountFilter),
    capabilities: { edit: false, void: m.is_void === 0, restore: m.is_void === 1, split: false, undo_split: false, clone: false, label: false, bulk_void: false }
  };
}

/** One transfer or loan movement, as the ledger lists it. */
export function moveDetail(db, ownerId, id) {
  const move = findOwned(db, 'money_moves', ownerId, id, 'transfer');
  const cents = toCentavos(move.amount_php);
  const impact = move.kind !== 'Debt' ? 0 : (move.to_account_id ? cents : 0) - (move.from_account_id ? cents : 0);
  return moveItem(db, { id, impact }, false);
}

/** Reads ledger filters from a query string. */
export function ledgerQuery(db, ownerId, query) {
  const { cursor = null, limit = '50', sort = 'date', dir = 'desc', ...raw } = Object.fromEntries(query);
  if (!/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > 200) fail('Ask for 1 to 200 records at a time.');
  return {
    filters: parseFilters(db, ownerId, 'ledger', raw, { allowText: true }),
    sort: parseSort('ledger', { by: sort, dir }),
    limit: Number(limit),
    cursor: cursor || null
  };
}

/** Income and expenses that match a set of filters, oldest or newest first. For reports and exports. */
export function matchingEntries(db, ownerId, filters, dates, columns = 't.*', order = 't.tx_date DESC, t.tx_time DESC, t.id DESC') {
  const where = entryConditions(ownerId, filters, dates);
  if (!where) return [];
  return db.prepare(`SELECT ${columns} FROM transactions t ${SOURCE_JOINS} WHERE ${where.sql} ORDER BY ${order}`).all(...where.args);
}

/** Every active movement of one account in a period, oldest first, for its statement. */
export function accountStatement(db, ownerId, accountId, from, to) {
  const all = combined(ownerId, { account: [accountId] }, { from, to });
  return db.prepare(`SELECT * FROM (${all.sql}) ORDER BY tx_date, tx_time, kind_rank, id`).all(...all.args)
    .map((row) => (row.kind_rank === 0 ? entryItem(db, row) : moveItem(db, row, [accountId])));
}
