import { nowIso } from '../clock.js';
import { logAudit } from '../db.js';
import { fail, failField } from '../errors.js';
import { sqlCentavos, sum, toCentavos, toPhp } from '../money.js';
import { VALID_PAYMENT_METHODS, addDaysIso, cleanText, daysBetween } from '../validators.js';
import { anyAmount, createEntry, parseEntry } from './entries.js';
import { uniqueName } from './labels.js';
import { checkVersion, findOwned, insertRow, updateVersioned } from './operations.js';

/** Every account with its balance: opening amount, income, expenses, transfers and loans. */
export function listAccounts(db, ownerId) {
  const parts = new Map(db.prepare(`
    SELECT account_id AS id,
      SUM(CASE tx_type WHEN 'Income' THEN ${sqlCentavos('amount_php')} ELSE 0 END) AS income,
      SUM(CASE tx_type WHEN 'Expense' THEN ${sqlCentavos('amount_php')} ELSE 0 END) AS expense
    FROM transactions WHERE owner_id = ? AND is_void = 0 GROUP BY account_id
  `).all(ownerId).map((r) => [r.id, r]));
  const moves = new Map();
  for (const m of db.prepare(`
    SELECT from_account_id, to_account_id, kind, SUM(${sqlCentavos('amount_php')}) AS cents
    FROM money_moves WHERE owner_id = ? AND is_void = 0 GROUP BY 1, 2, 3
  `).all(ownerId)) {
    const add = (id, key, cents) => {
      if (id === null) return;
      if (!moves.has(id)) moves.set(id, { transfers: 0, loans: 0 });
      moves.get(id)[key] += cents;
    };
    const key = m.kind === 'Transfer' ? 'transfers' : 'loans';
    add(m.to_account_id, key, m.cents);
    add(m.from_account_id, key, -m.cents);
  }

  return db.prepare('SELECT * FROM accounts WHERE owner_id = ? ORDER BY is_archived, id').all(ownerId).map((a) => {
    const { income = 0, expense = 0 } = parts.get(a.id) || {};
    const { transfers = 0, loans = 0 } = moves.get(a.id) || {};
    const opening = toCentavos(a.opening_php);
    const balance = opening + income - expense + transfers + loans;
    return {
      ...a,
      balance_php: toPhp(balance),
      components: {
        opening_php: toPhp(opening), income_php: toPhp(income), expense_php: toPhp(expense),
        transfers_php: toPhp(transfers), loans_php: toPhp(loans)
      }
    };
  });
}

/** Cash in every account, archived ones included. */
export const totalCash = (accounts) => sum(accounts, (a) => toCentavos(a.balance_php));

/** Where money goes when only a payment method is given, as older clients do. */
export const accountForMethod = (db, ownerId, method) => db.prepare(`
  SELECT * FROM accounts WHERE owner_id = ? AND is_archived = 0 ORDER BY (is_default = 1 AND kind = ?) DESC, is_default DESC, id LIMIT 1
`).get(ownerId, method);

/** An owned account that can take new entries. */
export function openAccount(db, ownerId, id, field = 'account_id') {
  const account = db.prepare('SELECT * FROM accounts WHERE id = ? AND owner_id = ?').get(Number(id) || 0, ownerId);
  if (!account) fail('That account was not found.', 404, null, { fields: { [field]: 'Choose an account.' } });
  if (account.is_archived) {
    fail(`${account.name} is archived. Choose another account, or use it again first.`, 400, 'ACCOUNT_ARCHIVED',
      { fields: { [field]: `${account.name} is archived.` } });
  }
  return account;
}

/**
 * The balance at the end of each day between two dates, from every earlier active movement.
 * `accountIds` null means all accounts. Long ranges are thinned to about 120 points.
 */
export function balanceTrend(db, ownerId, from, to, accountIds = null) {
  const accounts = db.prepare('SELECT id, opening_php FROM accounts WHERE owner_id = ?').all(ownerId)
    .filter((a) => !accountIds || accountIds.includes(a.id));
  const own = new Set(accounts.map((a) => a.id));
  const changes = new Map();
  const add = (day, cents) => changes.set(day, (changes.get(day) || 0) + cents);
  for (const t of db.prepare(`
    SELECT account_id, tx_date, SUM(CASE tx_type WHEN 'Income' THEN 1 ELSE -1 END * ${sqlCentavos('amount_php')}) AS cents
    FROM transactions WHERE owner_id = ? AND is_void = 0 AND tx_date <= ? GROUP BY account_id, tx_date
  `).all(ownerId, to)) {
    if (own.has(t.account_id)) add(t.tx_date, t.cents);
  }
  for (const m of db.prepare(`
    SELECT from_account_id, to_account_id, tx_date, ${sqlCentavos('amount_php')} AS cents
    FROM money_moves WHERE owner_id = ? AND is_void = 0 AND tx_date <= ?
  `).all(ownerId, to)) {
    if (own.has(m.to_account_id)) add(m.tx_date, m.cents);
    if (own.has(m.from_account_id)) add(m.tx_date, -m.cents);
  }

  let balance = sum(accounts, (a) => toCentavos(a.opening_php));
  for (const [day, cents] of changes) if (day < from) balance += cents;
  const step = Math.max(1, Math.ceil((daysBetween(from, to) + 1) / 120));
  const points = [];
  let day = from;
  for (let i = 0; day <= to; i++, day = addDaysIso(day, 1)) {
    balance += changes.get(day) || 0;
    if (i % step === 0 || day === to) points.push({ date: day, balance_php: toPhp(balance) });
  }
  return points;
}

/** Templates and unfinished plans that use an account, shown before it is archived. */
export function accountReferences(db, ownerId, accountId) {
  return {
    templates: db.prepare("SELECT id, name FROM templates WHERE owner_id = ? AND json_extract(entry, '$.account_id') = ?").all(ownerId, accountId),
    plans: db.prepare(`
      SELECT p.id, p.name, p.is_paused FROM planned_payments p
      WHERE p.owner_id = ? AND p.retired_at IS NULL AND json_extract(p.entry, '$.account_id') = ?
        AND EXISTS (SELECT 1 FROM planned_occurrences o WHERE o.plan_id = p.id AND o.state = 'Pending')
    `).all(ownerId, accountId)
  };
}

/** One account with what its balance is made of, what still refers to it, and its last 90 days. */
export function accountDetail(db, ownerId, id, today) {
  findOwned(db, 'accounts', ownerId, id, 'account');
  return {
    account: listAccounts(db, ownerId).find((a) => a.id === id),
    references: accountReferences(db, ownerId, id),
    balance_trend: balanceTrend(db, ownerId, addDaysIso(today, -89), today, [id]),
    as_of_date: today
  };
}

// ---------- Changing ----------

const isBlank = (raw) => raw === null || raw === undefined || raw === '';

const accountRow = (db, ownerId, body, id = 0) => ({
  name: uniqueName(db, 'accounts', ownerId, body.name, id),
  opening_php: isBlank(body.opening_php) ? 0 : toPhp(anyAmount(body.opening_php, 'opening_php', 'Enter a valid opening balance.', { negative: true })),
  low_balance_php: isBlank(body.low_balance_php) ? null : toPhp(anyAmount(body.low_balance_php, 'low_balance_php', 'Enter a valid low balance.'))
});

export function createAccount(db, ownerId, body) {
  // The kind only still matters to older API clients that record by payment method
  const kind = body.kind ?? 'Cash';
  if (!VALID_PAYMENT_METHODS.includes(kind)) failField('kind', 'That kind of account is not known.');
  const row = { ...accountRow(db, ownerId, body), kind };
  const id = insertRow(db, 'accounts', { owner_id: ownerId, ...row, created_at: nowIso(db) });
  logAudit(db, { ownerId, entityType: 'account', entityId: id, action: 'CREATE', afterObj: row, note: `Account: ${row.name}` });
  return { id, row_version: 1 };
}

/** New entries always need somewhere to go. */
function keepOneOpen(db, ownerId, account) {
  const other = db.prepare('SELECT 1 FROM accounts WHERE owner_id = ? AND is_archived = 0 AND id != ?').get(ownerId, account.id);
  if (!other) fail(`${account.name} is your only open account. Add another one first.`, 409, 'LAST_ACCOUNT');
}

export function updateAccount(db, ownerId, id, body) {
  const account = findOwned(db, 'accounts', ownerId, id, 'account');
  checkVersion(account, body.expected_version);
  if (body.opening_php !== undefined && anyAmount(body.opening_php ?? 0, 'opening_php', 'Enter a valid opening balance.', { negative: true }) !== toCentavos(account.opening_php)) {
    fail('Use Correct Balance to change the opening balance, so the reason is kept.', 400, 'USE_ADJUST');
  }
  const row = accountRow(db, ownerId, { ...account, ...body, opening_php: account.opening_php }, id);
  let action = 'UPDATE';
  if (body.is_archived !== undefined && Boolean(body.is_archived) !== (account.is_archived === 1)) {
    if (body.is_archived) {
      keepOneOpen(db, ownerId, account);
      const { templates, plans } = accountReferences(db, ownerId, id);
      if (templates.length + plans.length > 0 && body.confirm_references !== true) {
        fail(`${[...plans, ...templates].map((r) => r.name).slice(0, 5).join(', ')} still ${plans.length + templates.length === 1 ? 'uses' : 'use'} ${account.name}. They will need another account.`,
          409, 'HAS_REFERENCES', { details: { templates, plans } });
      }
    }
    row.is_archived = body.is_archived ? 1 : 0;
    action = body.is_archived ? 'ARCHIVE' : 'UNARCHIVE';
  }
  const version = updateVersioned(db, 'accounts', { id, ownerId, version: account.row_version }, row);
  logAudit(db, { ownerId, entityType: 'account', entityId: id, action, beforeObj: account, afterObj: row, note: `Account: ${row.name}` });
  return { ok: true, row_version: version };
}

export function deleteAccount(db, ownerId, id, body) {
  const account = findOwned(db, 'accounts', ownerId, id, 'account');
  checkVersion(account, body.expected_version);
  if (!account.is_archived) keepOneOpen(db, ownerId, account);
  const used = db.prepare(`
    SELECT 1 FROM transactions WHERE account_id = ?1
    UNION SELECT 1 FROM money_moves WHERE from_account_id = ?1 OR to_account_id = ?1
    UNION SELECT 1 FROM reservation_payments WHERE account_id = ?1
    UNION SELECT 1 FROM planned_payments WHERE json_extract(entry, '$.account_id') = ?1
    UNION SELECT 1 FROM templates WHERE json_extract(entry, '$.account_id') = ?1
    UNION SELECT 1 FROM budgets b, json_each(b.account_ids) j WHERE j.value = ?1
  `).get(id);
  if (used) fail(`${account.name} is in use. Archive it instead to keep its records.`, 409, 'IN_USE');
  db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
  logAudit(db, { ownerId, entityType: 'account', entityId: id, action: 'DELETE', beforeObj: account, note: `Account: ${account.name}` });
  return { ok: true };
}

/**
 * Corrects a balance: with an entry for the difference, which changes the cash margin, or by changing
 * the opening amount, which does not. Reservation payments are never touched.
 */
export function adjustBalance(db, ownerId, id, body, today) {
  const stored = findOwned(db, 'accounts', ownerId, id, 'account');
  checkVersion(stored, body.expected_version);
  if (!['record', 'opening'].includes(body.method)) failField('method', 'Choose how to correct the balance.');
  const reason = cleanText(body.reason, 160) || failField('reason', 'Say why the balance is being corrected.');
  const target = anyAmount(body.balance_php, 'balance_php', 'Enter the correct balance.', { negative: true });
  const account = listAccounts(db, ownerId).find((a) => a.id === id);
  const difference = target - toCentavos(account.balance_php);
  if (difference === 0) fail('The balance is already correct.', 400, 'ALREADY_CORRECT');
  const audit = (afterObj) => logAudit(db, {
    ownerId, entityType: 'account', entityId: id, action: 'ADJUST',
    beforeObj: { balance_php: account.balance_php, opening_php: account.opening_php }, afterObj, note: `Balance correction for ${account.name}: ${reason}`
  });
  if (body.method === 'opening') {
    const opening = toPhp(toCentavos(account.opening_php) + difference);
    const version = updateVersioned(db, 'accounts', { id, ownerId, version: stored.row_version }, { opening_php: opening });
    audit({ balance_php: toPhp(target), opening_php: opening });
    return { ok: true, difference_php: toPhp(difference), row_version: version };
  }
  const parsed = parseEntry(db, ownerId, {
    tx_type: difference > 0 ? 'Income' : 'Expense', category: difference > 0 ? 'Other Income' : 'Other Expense',
    amount_php: toPhp(Math.abs(difference)), account_id: id, description: `Balance correction: ${reason}`
  }, { today });
  const txId = createEntry(db, ownerId, parsed, { note: 'Balance correction' });
  audit({ balance_php: toPhp(target), transaction_id: txId });
  return { ok: true, difference_php: toPhp(difference), transaction_id: txId, row_version: stored.row_version };
}
