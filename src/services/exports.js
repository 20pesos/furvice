import { nowIso } from '../clock.js';
import { fail } from '../errors.js';
import { sum, toCentavos, toPhp } from '../money.js';
import { listAccounts } from './accounts.js';
import { toCsv } from './csv.js';
import { resolveDates } from './filters.js';
import { accountStatement, matchingEntries } from './ledger.js';
import { findOwned } from './operations.js';
import { entryLinks } from './sources.js';

export const ENTRIES_FORMAT = 'furvice-entries-2';
const HEAD = ['Date', 'Time', 'Type', 'Category', 'Amount', 'Currency', 'Account', 'Payee', 'Place', 'Description', 'Labels', 'Cats', 'Format'];
const HISTORY_HEAD = ['Lifecycle status', 'Void reason', 'Entry ID', 'Source', 'Related record'];

/**
 * Income and expenses as CSV. Only active entries, unless voided history is asked for: then every row
 * says whether it still counts. Labels are separated by "; ".
 */
export function entriesCsv(db, ownerId, { filters, today, history = false, ids = null }) {
  const dates = resolveDates(filters, today);
  let rows = matchingEntries(db, ownerId, { ...filters, status: history ? 'all' : 'active' }, dates);
  if (ids) {
    const wanted = new Set(ids);
    rows = rows.filter((t) => wanted.has(t.id));
  }
  const accounts = new Map(listAccounts(db, ownerId).map((a) => [a.id, a.name]));
  const labels = db.prepare('SELECT l.name FROM transaction_labels tl JOIN labels l ON l.id = tl.label_id WHERE tl.transaction_id = ? ORDER BY l.name');
  const cats = db.prepare('SELECT c.name FROM transaction_allocations a JOIN cats c ON c.id = a.cat_id WHERE a.transaction_id = ? ORDER BY c.id');
  const names = (stmt, id) => stmt.all(id).map((r) => r.name).join('; ');
  const lines = rows.map((t) => {
    const line = [t.tx_date, t.tx_time, t.tx_type, t.category, t.amount_php, 'PHP', accounts.get(t.account_id), t.payee, t.place, t.description, names(labels, t.id), names(cats, t.id), ENTRIES_FORMAT];
    if (!history) return line;
    const links = entryLinks(db, t.id);
    const related = links.reservation_id ? `Reservation ${links.reservation_id}` : links.plan_id ? `Plan ${links.plan_id}` : t.split_parent_id ? `Split of ${t.split_parent_id}` : '';
    return [...line, t.is_void ? 'Voided' : 'Active', t.void_reason, String(t.id), links.source, related];
  });
  return { count: rows.length, text: toCsv([[...HEAD, ...(history ? HISTORY_HEAD : [])], ...lines]) };
}

/**
 * Every movement of one account, transfers and loans included, with its running balance. This is a
 * statement to read and file; it is not made to be imported again.
 */
export function statementCsv(db, ownerId, { accountId, from, to, today }) {
  const account = findOwned(db, 'accounts', ownerId, accountId, 'account');
  if (from && to && from > to) fail('The start date must be before the end date.');
  const until = to || today;
  const all = accountStatement(db, ownerId, accountId, null, until);
  const before = from ? all.filter((m) => m.tx_date < from) : [];
  const rows = from ? all.filter((m) => m.tx_date >= from) : all;
  let balance = toCentavos(account.opening_php) + sum(before, (m) => toCentavos(m.impact_php));
  const note = (label, cents) => [label, '', '', '', '', '', '', '', toPhp(cents)];
  const lines = [
    [`Cash statement for ${account.name}. For reading only: it cannot be imported.`],
    [`From ${from || 'the start'} to ${until}`, '', '', '', '', '', '', '', `Made ${nowIso(db).slice(0, 10)}`],
    ['Date', 'Time', 'Type', 'Category or movement', 'Description', 'Payee or person', 'Other account', 'Change', 'Balance'],
    note('Opening balance', balance)
  ];
  for (const m of rows) {
    balance += toCentavos(m.impact_php);
    lines.push([m.tx_date, m.tx_time, m.kind, m.category || m.movement, m.description, m.payee,
      m.accounts.filter((a) => a.id !== accountId).map((a) => a.name).join(', '), m.impact_php, toPhp(balance)]);
  }
  lines.push(note('Closing balance', balance));
  return { account, text: toCsv(lines) };
}
