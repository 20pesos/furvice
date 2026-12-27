import { logAudit, withTransaction } from './db.js';
import { nextDate } from './schedule.js';
import {
  VALID_EXPENSE_CATEGORIES,
  VALID_GROUPING_MODES,
  VALID_INCOME_CATEGORIES,
  VALID_PAYMENT_METHODS,
  cleanText,
  isValidIsoDate,
  isValidTime,
  roundMoney,
  splitAmountEvenly,
  todayIso
} from './validators.js';

// Works out which cats an entry relates to. Returns { mode, groupId, catIds } or { error, status }.
function resolveGrouping(db, ownerId, body, txType, fallback) {
  if (body.grouping_mode === undefined) {
    if (!fallback || (txType === 'Income' && fallback.tx_type === 'Expense')) {
      return { mode: 'Unassigned', groupId: null, catIds: [] };
    }
    // Not mentioned in an edit: keep the same cats, even if the group has changed since
    const catIds = db.prepare('SELECT cat_id FROM transaction_allocations WHERE transaction_id = ? ORDER BY id')
      .all(fallback.id).map((r) => r.cat_id);
    return { mode: fallback.grouping_mode, groupId: fallback.group_id, catIds };
  }

  const mode = cleanText(body.grouping_mode, 24);
  if (!VALID_GROUPING_MODES.includes(mode)) {
    return { error: 'Grouping mode must be One Cat, Group of Cats, All Cats, or Unassigned.' };
  }
  if (mode === 'Unassigned') return { mode, groupId: null, catIds: [] };
  if (txType === 'Income') return { error: 'Only expenses can be split between cats.' };

  if (mode === 'One Cat') {
    const catId = Number(body.cat_id);
    const cat = db.prepare('SELECT id FROM cats WHERE id = ? AND owner_id = ?').get(Number.isInteger(catId) ? catId : 0, ownerId);
    if (!cat) return { error: 'Choose which cat this expense is for.', status: body.cat_id ? 404 : 400 };
    return { mode, groupId: null, catIds: [cat.id] };
  }

  if (mode === 'Group of Cats') {
    const groupId = Number(body.group_id);
    const group = db.prepare('SELECT id FROM cat_groups WHERE id = ? AND owner_id = ?').get(Number.isInteger(groupId) ? groupId : 0, ownerId);
    if (!group) return { error: 'Choose a group of cats for this expense.', status: body.group_id ? 404 : 400 };
    const catIds = db.prepare('SELECT cat_id FROM cat_group_members WHERE group_id = ? ORDER BY cat_id').all(group.id).map((r) => r.cat_id);
    if (catIds.length === 0) return { error: 'That group has no cats yet. Add cats to it first.' };
    return { mode, groupId: group.id, catIds };
  }

  // All Cats means the ones still here: rehomed cats no longer cost anything
  const catIds = db.prepare("SELECT id FROM cats WHERE owner_id = ? AND status != 'Rehomed' ORDER BY id").all(ownerId).map((r) => r.id);
  if (catIds.length === 0) return { error: 'You have no cats at home, so there is nothing to split this between.' };
  return { mode, groupId: null, catIds };
}

// Works out the account and, from it, the payment method. An entry may name either one.
function resolveAccount(db, ownerId, body, fallback, allowArchived) {
  if (body.account_id !== undefined && body.account_id !== null) {
    const account = db.prepare('SELECT * FROM accounts WHERE id = ? AND owner_id = ?').get(Number(body.account_id) || 0, ownerId);
    if (!account) return { error: 'That account was not found.', status: 404 };
    if (account.is_archived && !allowArchived && account.id !== fallback?.account_id) {
      return { error: `${account.name} is archived. Choose another account.` };
    }
    return account;
  }
  const kind = body.payment_method !== undefined ? cleanText(body.payment_method, 32) : fallback?.payment_method;
  if (!VALID_PAYMENT_METHODS.includes(kind)) return { error: 'Payment method must be GCash, Bank Transfer, or Cash.' };
  if (fallback && kind === fallback.payment_method) return { id: fallback.account_id, kind };
  return db.prepare('SELECT * FROM accounts WHERE owner_id = ? AND kind = ? AND is_default = 1').get(ownerId, kind);
}

/** Keeps the ids that are this owner's labels. */
export function ownLabelIds(db, ownerId, raw) {
  if (!Array.isArray(raw)) return [];
  const own = new Set(db.prepare('SELECT id FROM labels WHERE owner_id = ?').all(ownerId).map((l) => l.id));
  return [...new Set(raw.map(Number))].filter((id) => own.has(id));
}

/**
 * Checks an income or expense sent by the browser. `fallback` is the stored entry when editing.
 * Returns { value, catIds, labelIds } or { error, status }; labelIds is null when labels stay as they are.
 */
export function parseEntry(db, ownerId, body, fallback = null, { allowArchived = false } = {}) {
  const pick = (field, maxLen, dflt = '') => (body[field] !== undefined ? cleanText(body[field], maxLen) : (fallback ? fallback[field] : dflt));

  const txType = pick('tx_type', 16);
  if (txType !== 'Income' && txType !== 'Expense') {
    return { error: 'Transaction type must be Income or Expense.' };
  }

  const amountPhp = body.amount_php !== undefined ? roundMoney(body.amount_php) : fallback?.amount_php;
  if (!Number.isFinite(amountPhp) || amountPhp <= 0) {
    return { error: 'Amount must be greater than zero.' };
  }

  const category = pick('category', 64);
  const allowed = txType === 'Income' ? VALID_INCOME_CATEGORIES : VALID_EXPENSE_CATEGORIES;
  if (!allowed.includes(category)) {
    return { error: `Invalid category "${category}" for ${txType}.` };
  }

  const account = resolveAccount(db, ownerId, body, fallback, allowArchived);
  if (account.error) return account;

  const txDate = pick('tx_date', 20, todayIso());
  if (!isValidIsoDate(txDate) || txDate > todayIso()) {
    return { error: 'Transaction date must be a valid date on or before today.' };
  }
  const txTime = pick('tx_time', 5);
  if (txTime && !isValidTime(txTime)) {
    return { error: 'Transaction time must look like 14:30.' };
  }

  const grouping = resolveGrouping(db, ownerId, body, txType, fallback);
  if (grouping.error) return grouping;

  return {
    catIds: grouping.catIds,
    labelIds: body.label_ids === undefined ? null : ownLabelIds(db, ownerId, body.label_ids),
    value: {
      tx_type: txType,
      amount_php: amountPhp,
      category,
      payment_method: account.kind,
      account_id: account.id,
      payee: pick('payee', 120),
      tx_date: txDate,
      tx_time: txTime,
      place: pick('place', 160),
      description: pick('description', 240),
      grouping_mode: grouping.mode,
      group_id: grouping.groupId
    }
  };
}

// Splits the amount evenly, to the centavo, so the shares always add up to the total.
export function writeAllocations(db, transactionId, amountPhp, catIds) {
  db.prepare('DELETE FROM transaction_allocations WHERE transaction_id = ?').run(transactionId);
  if (catIds.length === 0) return;
  const shares = splitAmountEvenly(amountPhp, catIds.length);
  const stmt = db.prepare(`
    INSERT INTO transaction_allocations (transaction_id, cat_id, allocated_amount_php) VALUES (?, ?, ?)
  `);
  catIds.forEach((catId, i) => stmt.run(transactionId, catId, shares[i]));
}

export function loadTransactionExtras(db, txId) {
  return {
    allocations: db.prepare(`
      SELECT a.cat_id, a.allocated_amount_php, c.name AS cat_name
      FROM transaction_allocations a JOIN cats c ON c.id = a.cat_id
      WHERE a.transaction_id = ? ORDER BY a.id ASC
    `).all(txId),
    labels: db.prepare(`
      SELECT l.id, l.name, l.color FROM transaction_labels tl JOIN labels l ON l.id = tl.label_id
      WHERE tl.transaction_id = ? ORDER BY l.name
    `).all(txId),
    attachments: db.prepare(`
      SELECT id, original_name, size_bytes FROM transaction_attachments WHERE transaction_id = ? ORDER BY id ASC
    `).all(txId)
  };
}

export function writeLabels(db, transactionId, labelIds) {
  db.prepare('DELETE FROM transaction_labels WHERE transaction_id = ?').run(transactionId);
  const stmt = db.prepare('INSERT INTO transaction_labels (transaction_id, label_id) VALUES (?, ?)');
  for (const id of labelIds) stmt.run(transactionId, id);
}

/** Stores a checked entry and returns its id. Call it inside a database transaction. */
export function createEntry(db, ownerId, parsed, { plannedId = null, note = '' } = {}) {
  const now = new Date().toISOString();
  const row = { owner_id: ownerId, ...parsed.value, planned_id: plannedId, created_at: now, updated_at: now };
  const cols = Object.keys(row);
  const id = Number(db.prepare(`
    INSERT INTO transactions (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
  `).run(...Object.values(row)).lastInsertRowid);
  writeAllocations(db, id, parsed.value.amount_php, parsed.catIds);
  writeLabels(db, id, parsed.labelIds || []);
  logAudit(db, { ownerId, entityType: 'transaction', entityId: id, action: 'CREATE', afterObj: parsed.value, note });
  return id;
}

/** Records one due date of a planned payment and moves the plan on. Returns an error text, or null. */
export function recordPlanned(db, plan, changes = {}) {
  const parsed = parseEntry(db, plan.owner_id, { ...JSON.parse(plan.entry), ...changes }, null, { allowArchived: true });
  if (parsed.error) return parsed.error;
  withTransaction(db, () => {
    createEntry(db, plan.owner_id, parsed, { plannedId: plan.id, note: `Planned payment: ${plan.name}` });
    db.prepare('UPDATE planned_payments SET done_count = done_count + 1 WHERE id = ?').run(plan.id);
  });
  plan.done_count += 1;
  return null;
}

/**
 * Records automatic planned payments that have come due. There is no background job, so this
 * runs whenever the owner opens something that depends on it. A payment that cannot be
 * recorded (its cat was deleted, say) stays due and waits for the owner.
 */
export function runDuePayments(db, ownerId) {
  const today = todayIso();
  for (const plan of db.prepare('SELECT * FROM planned_payments WHERE owner_id = ? AND is_automatic = 1').all(ownerId)) {
    for (let due = nextDate(plan); due && due <= today; due = nextDate(plan)) {
      if (recordPlanned(db, plan, { tx_date: due })) break;
    }
  }
}

/** Every account with its balance: opening amount, income, expenses, transfers and loans. */
export function accountBalances(db, ownerId) {
  return db.prepare(`
    SELECT a.*, ROUND(a.opening_php
      + COALESCE((SELECT SUM(CASE t.tx_type WHEN 'Income' THEN t.amount_php ELSE -t.amount_php END)
          FROM transactions t WHERE t.account_id = a.id AND t.is_void = 0), 0)
      + COALESCE((SELECT SUM(m.amount_php) FROM money_moves m WHERE m.to_account_id = a.id), 0)
      - COALESCE((SELECT SUM(m.amount_php) FROM money_moves m WHERE m.from_account_id = a.id), 0), 2) AS balance_php
    FROM accounts a WHERE a.owner_id = ?
    ORDER BY a.is_archived, a.is_default DESC, a.id
  `).all(ownerId);
}
