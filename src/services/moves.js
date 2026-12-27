import { nowIso } from '../clock.js';
import { logAudit } from '../db.js';
import { fail, failField } from '../errors.js';
import { formatCentavos, sqlCentavos, toCentavos, toPhp } from '../money.js';
import { cleanText, isValidTime } from '../validators.js';
import { openAccount } from './accounts.js';
import { optionalDate, pastDate, positiveAmount } from './entries.js';
import { checkVersion, findOwned, insertRow, updateVersioned } from './operations.js';

// Transfers and loans move money without earning or spending it. They live in money_moves only.

// ---------- Transfers ----------

export function createTransfer(db, ownerId, body, today) {
  const from = openAccount(db, ownerId, body.from_account_id, 'from_account_id');
  const to = openAccount(db, ownerId, body.to_account_id, 'to_account_id');
  if (from.id === to.id) failField('to_account_id', 'Choose two different accounts.');
  const time = cleanText(body.tx_time, 5);
  if (time && !isValidTime(time)) failField('tx_time', 'The time must look like 14:30.');
  const now = nowIso(db);
  const row = {
    owner_id: ownerId, kind: 'Transfer', amount_php: toPhp(positiveAmount(body.amount_php)), from_account_id: from.id, to_account_id: to.id,
    tx_date: pastDate(body.tx_date, today), tx_time: time, note: cleanText(body.note, 240), created_at: now, updated_at: now
  };
  const id = insertRow(db, 'money_moves', row);
  logAudit(db, { ownerId, entityType: 'transfer', entityId: id, action: 'CREATE', afterObj: row, note: `Transfer: ${from.name} to ${to.name}` });
  return { id, row_version: 1 };
}

const moveName = (move) => (move.kind === 'Transfer' ? 'transfer' : 'loan movement');

/** Voids or restores a transfer or a loan movement. Both sides change together, and the record stays. */
export function setMoveVoid(db, ownerId, id, body, isVoid, kind = null) {
  const move = findOwned(db, 'money_moves', ownerId, id, kind === 'Transfer' ? 'transfer' : 'movement');
  if (kind && move.kind !== kind) fail(`That ${moveName({ kind })} was not found.`, 404);
  if ((move.is_void === 1) === isVoid) fail(isVoid ? 'It is already void.' : 'It is not void.', 409, isVoid ? 'VOIDED' : 'NOT_VOIDED');
  checkVersion(move, body.expected_version);
  const debt = move.debt_id ? findOwned(db, 'debts', ownerId, move.debt_id, 'debt') : null;
  if (debt?.status === 'Forgiven') fail('This loan was forgiven. Reopen it before changing its movements.', 409, 'LOAN_FORGIVEN');

  const now = nowIso(db);
  const reason = isVoid ? cleanText(body.reason, 200) || 'Voided by owner' : '';
  const version = updateVersioned(db, 'money_moves', { id, ownerId, version: move.row_version },
    { is_void: isVoid ? 1 : 0, void_reason: reason, voided_at: isVoid ? now : null, updated_at: now });
  if (debt) syncDebtStatus(db, debt, isVoid
    ? 'Without this movement, more would be repaid than was lent or borrowed. Void a repayment first.'
    : 'Bringing this back would repay more than is owed.');
  logAudit(db, {
    ownerId, entityType: move.kind === 'Transfer' ? 'transfer' : 'loan movement', entityId: id, action: isVoid ? 'VOID' : 'RESTORE',
    beforeObj: move, afterObj: { ...move, is_void: isVoid ? 1 : 0, void_reason: reason }, note: reason || `Restored ${formatCentavos(toCentavos(move.amount_php))}`
  });
  return { ok: true, row_version: version };
}

export const listTransfers = (db, ownerId) => db.prepare(`
  SELECT m.id, m.amount_php, m.tx_date, m.tx_time, m.note, m.is_void, m.void_reason, m.row_version,
    m.from_account_id, m.to_account_id, f.name AS from_name, t.name AS to_name
  FROM money_moves m JOIN accounts f ON f.id = m.from_account_id JOIN accounts t ON t.id = m.to_account_id
  WHERE m.owner_id = ? AND m.kind = 'Transfer' ORDER BY m.tx_date DESC, m.tx_time DESC, m.id DESC
`).all(ownerId);

// ---------- Loans ----------

function debtTotals(db, debtId) {
  const row = db.prepare(`
    SELECT COALESCE(SUM(CASE debt_effect WHEN 'Increase' THEN ${sqlCentavos('amount_php')} END), 0) AS amount,
      COALESCE(SUM(CASE debt_effect WHEN 'Repay' THEN ${sqlCentavos('amount_php')} END), 0) AS repaid
    FROM money_moves WHERE debt_id = ? AND is_void = 0
  `).get(debtId);
  return { amount: row.amount, repaid: row.repaid, left: row.amount - row.repaid };
}

/** Paid and Open follow the movements. Forgiven is the owner's decision and is never changed from here. */
function syncDebtStatus(db, debt, overpaidMessage) {
  const { amount, left } = debtTotals(db, debt.id);
  if (left < 0) fail(overpaidMessage, 409, 'OVER_REPAID');
  if (debt.status === 'Forgiven') return;
  const status = left === 0 && amount > 0 ? 'Paid' : 'Open';
  if (status !== debt.status) db.prepare('UPDATE debts SET status = ?, row_version = row_version + 1 WHERE id = ?').run(status, debt.id);
}

function debtView(db, debt) {
  const { amount, repaid, left } = debtTotals(db, debt.id);
  const moves = db.prepare(`
    SELECT m.id, m.amount_php, m.debt_effect, m.tx_date, m.note, m.is_void, m.void_reason, m.row_version, a.name AS account_name,
      CASE WHEN m.to_account_id IS NOT NULL THEN 1 WHEN m.from_account_id IS NOT NULL THEN -1 ELSE 0 END AS cash_direction
    FROM money_moves m LEFT JOIN accounts a ON a.id = COALESCE(m.from_account_id, m.to_account_id)
    WHERE m.debt_id = ? ORDER BY m.tx_date DESC, m.id DESC
  `).all(debt.id);
  return {
    ...debt, moves, amount_php: toPhp(amount), repaid_php: toPhp(repaid), left_php: toPhp(left),
    early_moves: moves.filter((m) => m.is_void === 0 && m.tx_date < debt.debt_date).length
  };
}

export function listDebts(db, ownerId) {
  return db.prepare(`
    SELECT * FROM debts WHERE owner_id = ? ORDER BY is_archived, status != 'Open', due_date IS NULL, due_date, id
  `).all(ownerId).map((d) => debtView(db, d));
}

// Borrowing and being repaid bring money in; lending and repaying send it out
const bringsMoneyIn = (debt, effect) => (debt.direction === 'Borrowed') === (effect === 'Increase');

function addDebtMove(db, debt, effect, body, today) {
  const account = body.account_id ? openAccount(db, debt.owner_id, body.account_id) : null;
  const moneyIn = bringsMoneyIn(debt, effect);
  const date = pastDate(body.tx_date, today);
  if (date < debt.debt_date) failField('tx_date', 'This is before the loan started. Choose a later date.');
  const now = nowIso(db);
  return insertRow(db, 'money_moves', {
    owner_id: debt.owner_id, kind: 'Debt', amount_php: toPhp(positiveAmount(body.amount_php)),
    from_account_id: account && !moneyIn ? account.id : null, to_account_id: account && moneyIn ? account.id : null,
    debt_id: debt.id, debt_effect: effect, tx_date: date, note: cleanText(body.note, 240), created_at: now, updated_at: now
  });
}

function parseDebt(body, today) {
  const row = {
    person: cleanText(body.person, 120) || failField('person', 'Enter who this is with.'),
    note: cleanText(body.note, 240),
    debt_date: pastDate(body.debt_date, today, 'debt_date'),
    due_date: optionalDate(body.due_date, 'due_date', 'Choose a valid due date.')
  };
  if (row.due_date && row.due_date < row.debt_date) failField('due_date', 'The due date must be on or after the start date.');
  return row;
}

export function createDebt(db, ownerId, body, today) {
  if (!['Lent', 'Borrowed'].includes(body.direction)) failField('direction', 'Choose whether you lent or borrowed.');
  const row = parseDebt(body, today);
  const id = insertRow(db, 'debts', { owner_id: ownerId, direction: body.direction, ...row, created_at: nowIso(db) });
  addDebtMove(db, findOwned(db, 'debts', ownerId, id, 'debt'), 'Increase', { ...body, tx_date: row.debt_date, note: '' }, today);
  logAudit(db, { ownerId, entityType: 'debt', entityId: id, action: 'CREATE', afterObj: { ...row, direction: body.direction, amount_php: body.amount_php }, note: `Debt: ${row.person}` });
  return { id, row_version: 1 };
}

export function updateDebt(db, ownerId, id, body, today) {
  const debt = debtView(db, findOwned(db, 'debts', ownerId, id, 'debt'));
  checkVersion(debt, body.expected_version);
  const row = parseDebt({ ...debt, ...body }, today);
  if (row.debt_date > debt.debt_date && debt.moves.some((m) => m.is_void === 0 && m.tx_date < row.debt_date)) {
    failField('debt_date', 'There are movements before that date. Choose an earlier start date.');
  }
  if (body.status !== undefined && body.status !== debt.status) {
    const allowed = (body.status === 'Forgiven' && debt.status === 'Open' && debt.left_php > 0) || (body.status === 'Open' && debt.status === 'Forgiven');
    if (!allowed) fail('That debt cannot be changed that way.', 409);
    row.status = body.status;
  }
  let action = 'UPDATE';
  if (body.is_archived !== undefined && Boolean(body.is_archived) !== (debt.is_archived === 1)) {
    row.is_archived = body.is_archived ? 1 : 0;
    row.archived_at = body.is_archived ? nowIso(db) : null;
    action = body.is_archived ? 'ARCHIVE' : 'UNARCHIVE';
  }
  const version = updateVersioned(db, 'debts', { id, ownerId, version: debt.row_version }, row);
  const { moves: _moves, ...before } = debt;
  logAudit(db, {
    ownerId, entityType: 'debt', entityId: id, action, beforeObj: before, afterObj: row,
    note: `Debt: ${row.person}${row.status ? `, now ${row.status.toLowerCase()}` : ''}`
  });
  return { ok: true, row_version: version };
}

export function moveDebt(db, ownerId, id, body, today) {
  const debt = findOwned(db, 'debts', ownerId, id, 'debt');
  if (debt.status === 'Forgiven' || (debt.status === 'Paid' && body.effect !== 'Increase')) fail('This debt is closed. Reopen it first.', 409, 'LOAN_CLOSED');
  if (debt.is_archived) fail('This debt is archived. Use it again first.', 409, 'LOAN_ARCHIVED');
  checkVersion(debt, body.expected_version);
  const effect = body.effect === 'Increase' ? 'Increase' : 'Repay';
  const cents = positiveAmount(body.amount_php);
  if (effect === 'Repay' && cents > debtTotals(db, id).left) failField('amount_php', 'That is more than what is left to repay.');
  const moveId = addDebtMove(db, debt, effect, body, today);
  syncDebtStatus(db, debt, 'That is more than what is left to repay.');
  db.prepare('UPDATE debts SET row_version = row_version + 1 WHERE id = ?').run(id);
  logAudit(db, {
    ownerId, entityType: 'debt', entityId: id, action: 'UPDATE', afterObj: { movement_id: moveId, effect, amount_php: toPhp(cents) },
    note: `Debt: ${debt.person}, ${effect === 'Repay' ? 'repaid' : 'added'} ${formatCentavos(cents)}`
  });
  return { id: moveId, left_php: toPhp(debtTotals(db, id).left) };
}

/**
 * Removing a debt puts it away; its movements stay in your balances and history. Only a debt with
 * nothing recorded on it is really deleted.
 */
export function retireDebt(db, ownerId, id, body) {
  const debt = findOwned(db, 'debts', ownerId, id, 'debt');
  checkVersion(debt, body.expected_version);
  const moves = db.prepare('SELECT COUNT(*) AS n FROM money_moves WHERE debt_id = ?').get(id).n;
  if (moves === 0) {
    db.prepare('DELETE FROM debts WHERE id = ?').run(id);
    logAudit(db, { ownerId, entityType: 'debt', entityId: id, action: 'DELETE', beforeObj: debt, note: `Debt: ${debt.person}` });
    return { ok: true, archived: false };
  }
  if (debt.is_archived) fail('This debt is already archived.', 409);
  updateVersioned(db, 'debts', { id, ownerId, version: debt.row_version }, { is_archived: 1, archived_at: nowIso(db) });
  logAudit(db, { ownerId, entityType: 'debt', entityId: id, action: 'ARCHIVE', beforeObj: debt, note: `Debt: ${debt.person}` });
  return { ok: true, archived: true };
}
