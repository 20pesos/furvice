import { logAudit } from '../db.js';
import { nowIso } from '../clock.js';
import { fail, failField, positiveId } from '../errors.js';
import { formatCentavos, parseCentavos, splitCentavos, sum, toCentavos, toPhp } from '../money.js';
import {
  VALID_EXPENSE_CATEGORIES,
  VALID_GROUPING_MODES,
  VALID_INCOME_CATEGORIES,
  VALID_PAYMENT_METHODS,
  cleanText,
  isValidIsoDate,
  isValidTime
} from '../validators.js';
import { checkVersion, insertRow, updateVersioned } from './operations.js';
import { assertNotBusinessLinked, assertNotInSplit, entryCapabilities, entryLinks } from './sources.js';

// ---------- Checking what was sent ----------

/** An amount greater than zero, in centavos. */
export function positiveAmount(raw, field = 'amount_php', message = 'Enter an amount greater than zero, with at most two decimals.') {
  const cents = parseCentavos(raw);
  return cents > 0 ? cents : failField(field, message);
}

/** An amount that may be zero or, with `negative`, below zero. */
export function anyAmount(raw, field, message, { negative = false } = {}) {
  const cents = parseCentavos(raw);
  return Number.isNaN(cents) || (!negative && cents < 0) ? failField(field, message) : cents;
}

export function pastDate(raw, today, field = 'tx_date') {
  const date = raw === undefined || raw === null || raw === '' ? today : raw;
  return isValidIsoDate(date) && date <= today ? date : failField(field, 'The date must be a valid date, today or earlier.');
}

export function optionalDate(raw, field, message) {
  if (raw === null || raw === undefined || raw === '') return null;
  return isValidIsoDate(raw) ? raw : failField(field, message);
}

/** The cats "All Cats" means today: owned, not archived and not rehomed. */
export const catsAtHome = (db, ownerId) => db.prepare(`
  SELECT id FROM cats WHERE owner_id = ? AND status != 'Rehomed' AND is_archived = 0 ORDER BY id
`).all(ownerId).map((r) => r.id);

export const savedCatIds = (db, txId) => db.prepare('SELECT cat_id FROM transaction_allocations WHERE transaction_id = ? ORDER BY cat_id')
  .all(txId).map((r) => r.cat_id);

/** Works out which cats an entry relates to: { mode, groupId, catIds }, cat ids always in the same order. */
export function resolveGrouping(db, ownerId, body, txType, fallback = null) {
  if (body.grouping_mode === undefined) {
    if (!fallback || (txType === 'Income' && fallback.tx_type === 'Expense')) return { mode: 'Unassigned', groupId: null, catIds: [] };
    // Not mentioned in an edit: keep the same cats, even if the group has changed since
    return { mode: fallback.grouping_mode, groupId: fallback.group_id, catIds: savedCatIds(db, fallback.id), kept: true };
  }

  const mode = cleanText(body.grouping_mode, 24);
  if (!VALID_GROUPING_MODES.includes(mode)) failField('grouping_mode', 'Grouping mode must be One Cat, Group of Cats, All Cats, or Unassigned.');
  if (mode === 'Unassigned') return { mode, groupId: null, catIds: [] };
  if (txType === 'Income') failField('grouping_mode', 'Only expenses can be split between cats.');

  if (mode === 'One Cat') {
    const cat = db.prepare('SELECT id FROM cats WHERE id = ? AND owner_id = ?').get(positiveId(body.cat_id), ownerId);
    if (!cat) failField('grouping_mode', 'Choose which cat this expense is for.', body.cat_id ? 404 : 400);
    return { mode, groupId: null, catIds: [cat.id] };
  }

  if (mode === 'Group of Cats') {
    const group = db.prepare('SELECT id FROM cat_groups WHERE id = ? AND owner_id = ?').get(positiveId(body.group_id), ownerId);
    if (!group) failField('grouping_mode', 'Choose a group of cats for this expense.', body.group_id ? 404 : 400);
    const catIds = db.prepare('SELECT cat_id FROM cat_group_members WHERE group_id = ? ORDER BY cat_id').all(group.id).map((r) => r.cat_id);
    if (catIds.length === 0) failField('grouping_mode', 'That group has no cats yet. Add cats to it first.');
    return { mode, groupId: group.id, catIds };
  }

  const catIds = catsAtHome(db, ownerId);
  if (catIds.length === 0) failField('grouping_mode', 'You have no cats at home, so there is nothing to split this between.');
  return { mode, groupId: null, catIds };
}

// The account decides the payment method, so the two can never disagree
function resolveAccount(db, ownerId, body, fallback) {
  if (body.account_id !== undefined && body.account_id !== null) {
    const account = db.prepare('SELECT * FROM accounts WHERE id = ? AND owner_id = ?').get(positiveId(body.account_id), ownerId);
    if (!account) failField('account_id', 'That account was not found.', 404);
    if (account.is_archived && account.id !== fallback?.account_id) {
      fail(`${account.name} is archived. Choose another account, or use it again first.`, 400, 'ACCOUNT_ARCHIVED',
        { fields: { account_id: `${account.name} is archived.` } });
    }
    return account;
  }
  const kind = body.payment_method !== undefined ? cleanText(body.payment_method, 32) : fallback?.payment_method;
  if (!VALID_PAYMENT_METHODS.includes(kind)) failField('account_id', 'Payment method must be GCash, Bank Transfer, or Cash.');
  if (fallback && kind === fallback.payment_method) return { id: fallback.account_id, kind };
  return db.prepare('SELECT * FROM accounts WHERE owner_id = ? AND kind = ? AND is_default = 1').get(ownerId, kind);
}

/** Checks that every label belongs to the owner. An unknown id is refused, never quietly dropped. */
export function checkLabelIds(db, ownerId, raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) failField('label_ids', 'Labels must be sent as a list.');
  const own = new Set(db.prepare('SELECT id FROM labels WHERE owner_id = ?').all(ownerId).map((l) => l.id));
  const ids = [...new Set(raw.map(Number))];
  if (ids.some((id) => !own.has(id))) failField('label_ids', 'One of those labels was not found.', 404);
  return ids;
}

/**
 * Checks an income or expense. `fallback` is the stored entry when editing. Throws an AppError, or
 * returns { value, catIds, labelIds, keptCats }; labelIds is null when labels stay as they are.
 */
export function parseEntry(db, ownerId, body, { today, fallback = null } = {}) {
  const pick = (field, maxLen, dflt = '') => (body[field] !== undefined ? cleanText(body[field], maxLen) : (fallback ? fallback[field] : dflt));

  const txType = pick('tx_type', 16);
  if (txType !== 'Income' && txType !== 'Expense') failField('tx_type', 'Transaction type must be Income or Expense.');

  const cents = body.amount_php !== undefined || !fallback ? positiveAmount(body.amount_php) : toCentavos(fallback.amount_php);

  const category = pick('category', 64);
  const allowed = txType === 'Income' ? VALID_INCOME_CATEGORIES : VALID_EXPENSE_CATEGORIES;
  if (!allowed.includes(category)) failField('category', `Invalid category "${category}" for ${txType}.`);

  const account = resolveAccount(db, ownerId, body, fallback);
  const txDate = pastDate(pick('tx_date', 20, today), today);
  const txTime = pick('tx_time', 5);
  if (txTime && !isValidTime(txTime)) failField('tx_time', 'Transaction time must look like 14:30.');
  const grouping = resolveGrouping(db, ownerId, body, txType, fallback);

  return {
    catIds: grouping.catIds,
    keptCats: Boolean(grouping.kept),
    labelIds: body.label_ids === undefined ? null : checkLabelIds(db, ownerId, body.label_ids),
    cents,
    value: {
      tx_type: txType,
      amount_php: toPhp(cents),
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

/** Which cats an expense would be shared between and how much each gets, before anything is saved. */
export function sharePreview(db, ownerId, raw, today) {
  const { mode, groupId, catIds } = resolveGrouping(db, ownerId, raw, 'Expense');
  const cents = raw.amount_php === undefined || raw.amount_php === '' ? null : positiveAmount(raw.amount_php);
  const shares = cents === null || catIds.length === 0 ? [] : splitCentavos(cents, catIds.length);
  const find = db.prepare('SELECT id, name, status, is_archived FROM cats WHERE id = ?');
  const cats = catIds.map((id, i) => {
    const cat = find.get(id);
    return { cat_id: id, name: cat.name, status: cat.status, is_archived: cat.is_archived === 1, share_php: shares.length > 0 ? toPhp(shares[i]) : null };
  });
  const away = cats.filter((c) => c.status === 'Rehomed' || c.is_archived);
  return {
    grouping_mode: mode, group_id: groupId, as_of_date: today, amount_php: cents === null ? null : toPhp(cents), cats,
    warning: away.length > 0 ? `${away.map((c) => c.name).join(', ')} ${away.length === 1 ? 'is' : 'are'} rehomed or archived but will still get a share.` : null
  };
}

// ---------- Storing ----------

/** Saves who shares an expense. Shares follow cat id order and add up to the amount exactly. */
export function writeAllocations(db, transactionId, cents, catIds) {
  db.prepare('DELETE FROM transaction_allocations WHERE transaction_id = ?').run(transactionId);
  if (catIds.length === 0) return;
  const ids = [...catIds].sort((a, b) => a - b);
  const shares = splitCentavos(cents, ids.length);
  const stmt = db.prepare('INSERT INTO transaction_allocations (transaction_id, cat_id, allocated_amount_php) VALUES (?, ?, ?)');
  ids.forEach((catId, i) => stmt.run(transactionId, catId, toPhp(shares[i])));
}

export function writeLabels(db, transactionId, labelIds) {
  db.prepare('DELETE FROM transaction_labels WHERE transaction_id = ?').run(transactionId);
  const stmt = db.prepare('INSERT INTO transaction_labels (transaction_id, label_id) VALUES (?, ?)');
  for (const id of labelIds) stmt.run(transactionId, id);
}

/** Stores a checked entry and returns its id. Call it inside a database transaction. */
export function createEntry(db, ownerId, parsed, { plannedId = null, splitParentId = null, note = '' } = {}) {
  const now = nowIso(db);
  const id = insertRow(db, 'transactions', {
    owner_id: ownerId, ...parsed.value, planned_id: plannedId, split_parent_id: splitParentId, created_at: now, updated_at: now
  });
  writeAllocations(db, id, parsed.cents, parsed.catIds);
  writeLabels(db, id, parsed.labelIds || []);
  logAudit(db, { ownerId, entityType: 'transaction', entityId: id, action: 'CREATE', afterObj: parsed.value, note });
  return id;
}

export function findEntry(db, ownerId, id) {
  return db.prepare('SELECT * FROM transactions WHERE id = ? AND owner_id = ?').get(id, ownerId) || fail('Transaction not found.', 404);
}

/** One entry with everything the owner's screens show about it. */
export function entryDetail(db, ownerId, id) {
  const tx = db.prepare(`
    SELECT t.*, g.group_name, a.name AS account_name, a.is_archived AS account_archived
    FROM transactions t LEFT JOIN cat_groups g ON g.id = t.group_id LEFT JOIN accounts a ON a.id = t.account_id
    WHERE t.id = ? AND t.owner_id = ?
  `).get(id, ownerId) || fail('Transaction not found.', 404);
  const links = entryLinks(db, id);
  const receiptOwner = tx.split_parent_id ?? tx.id;
  const lines = tx.void_kind === 'Split' ? db.prepare(`
    SELECT id, amount_php, category, description, grouping_mode, row_version FROM transactions
    WHERE split_parent_id = ? AND is_void = 0 ORDER BY id
  `).all(id) : [];
  return {
    ...tx,
    source: links.source,
    was_imported: links.import_batch_id !== null,
    is_reservation_linked: Boolean(links.payment_id || links.refund_id),
    linked_payment_id: links.payment_id,
    reservation_id: links.reservation_id,
    plan_id: links.plan_id,
    capabilities: entryCapabilities(tx, links),
    ...loadTransactionExtras(db, id, receiptOwner),
    ...(lines.length > 0 ? { split_lines: lines, split_total_php: toPhp(sum(lines, (l) => toCentavos(l.amount_php))) } : {})
  };
}

export function loadTransactionExtras(db, txId, receiptOwnerId = txId) {
  return {
    allocations: db.prepare(`
      SELECT a.cat_id, a.allocated_amount_php, c.name AS cat_name, c.is_archived AS cat_archived
      FROM transaction_allocations a JOIN cats c ON c.id = a.cat_id
      WHERE a.transaction_id = ? ORDER BY a.cat_id
    `).all(txId),
    labels: db.prepare(`
      SELECT l.id, l.name, l.color, l.is_archived FROM transaction_labels tl JOIN labels l ON l.id = tl.label_id
      WHERE tl.transaction_id = ? ORDER BY l.name
    `).all(txId),
    attachments: db.prepare(`
      SELECT id, original_name, size_bytes, width, height, slot_key FROM transaction_attachments WHERE transaction_id = ? ORDER BY id
    `).all(receiptOwnerId)
  };
}

// ---------- Changing ----------

const LINE_FIELDS = new Set(['category', 'description', 'payee', 'place', 'label_ids', 'grouping_mode', 'cat_id', 'group_id', 'expected_version']);

export function updateEntry(db, ownerId, id, body, today) {
  const existing = findEntry(db, ownerId, id);
  if (existing.is_void === 1) fail('Voided transactions cannot be edited.', 409, 'VOIDED');
  const links = entryLinks(db, id);
  assertNotBusinessLinked(links);
  if (existing.split_parent_id !== null) {
    const fixed = Object.keys(body).filter((k) => !LINE_FIELDS.has(k)
      && !(k in existing && (k === 'amount_php' ? parseCentavos(body[k]) === toCentavos(existing[k]) : String(body[k] ?? '') === String(existing[k] ?? ''))));
    if (fixed.length > 0) {
      fail('This is one line of a split. Its amount, account, date and type stay as they are. Undo the split to change them.', 409, 'SOURCE_PROTECTED');
    }
  }
  checkVersion(existing, body.expected_version);

  const parsed = parseEntry(db, ownerId, body, { today, fallback: existing });
  updateVersioned(db, 'transactions', { id, ownerId, version: existing.row_version }, { ...parsed.value, updated_at: nowIso(db) });
  // Saved shares are history: they are only written again when the amount or the cats were changed here
  if (!parsed.keptCats || parsed.cents !== toCentavos(existing.amount_php)) writeAllocations(db, id, parsed.cents, parsed.catIds);
  if (parsed.labelIds) writeLabels(db, id, parsed.labelIds);
  logAudit(db, { ownerId, entityType: 'transaction', entityId: id, action: 'UPDATE', beforeObj: existing, afterObj: findEntry(db, ownerId, id) });
  return entryDetail(db, ownerId, id);
}

/** Marks an entry void. The caller has already decided that this is allowed. */
export function markVoid(db, tx, reason, kind, note = '') {
  const now = nowIso(db);
  updateVersioned(db, 'transactions', { id: tx.id, ownerId: tx.owner_id, version: tx.row_version },
    { is_void: 1, void_reason: reason, void_kind: kind, voided_at: now, updated_at: now });
  logAudit(db, {
    ownerId: tx.owner_id, entityType: 'transaction', entityId: tx.id, action: 'VOID',
    beforeObj: tx, afterObj: { ...tx, is_void: 1, void_reason: reason, void_kind: kind }, note: note || reason
  });
}

/** Makes a void entry count again. The caller has already decided that this is allowed. */
export function markActive(db, tx, note, action = 'RESTORE') {
  updateVersioned(db, 'transactions', { id: tx.id, ownerId: tx.owner_id, version: tx.row_version },
    { is_void: 0, void_reason: '', void_kind: '', voided_at: null, updated_at: nowIso(db) });
  logAudit(db, {
    ownerId: tx.owner_id, entityType: 'transaction', entityId: tx.id, action,
    beforeObj: tx, afterObj: { ...tx, is_void: 0, void_reason: '', void_kind: '' }, note
  });
}

export function voidEntry(db, ownerId, id, body) {
  const tx = findEntry(db, ownerId, id);
  const links = entryLinks(db, id);
  assertNotBusinessLinked(links);
  assertNotInSplit(tx, links);
  if (tx.is_void === 1) fail('Transaction is already void.', 409, 'VOIDED');
  checkVersion(tx, body.expected_version);
  markVoid(db, tx, cleanText(body.reason, 200) || 'Voided by owner', 'Manual');
}

export function restoreEntry(db, ownerId, id, body) {
  const tx = findEntry(db, ownerId, id);
  const links = entryLinks(db, id);
  assertNotBusinessLinked(links);
  assertNotInSplit(tx, links);
  if (tx.is_void !== 1) fail('Only voided transactions can be restored.', 409, 'NOT_VOIDED');
  if (links.plan_id && !links.occurrence_id && replacedByPlan(db, id)) {
    fail('A replacement was already recorded for this planned payment, so the first one cannot be restored.', 409, 'REPLACED');
  }
  checkVersion(tx, body.expected_version);
  markActive(db, tx, 'Undo void: restored transaction');
  return entryDetail(db, ownerId, id);
}

const replacedByPlan = (db, txId) => db.prepare("SELECT 1 FROM occurrence_events WHERE transaction_id = ? AND event = 'Replaced'").get(txId);

// ---------- One receipt, several categories ----------

/**
 * Replaces an expense with 2 to 20 lines that add up to it. The original stays as a void container
 * that keeps the receipts; only the lines count.
 */
export function splitEntry(db, ownerId, id, body, today) {
  const parent = findEntry(db, ownerId, id);
  const links = entryLinks(db, id);
  assertNotBusinessLinked(links);
  assertNotInSplit(parent, links);
  if (!entryCapabilities(parent, links).split) {
    fail('Only an active expense you recorded or imported yourself can be split. Income, voided entries and planned payments cannot.', 409, 'NOT_SPLITTABLE');
  }
  checkVersion(parent, body.expected_version);

  const lines = Array.isArray(body.lines) ? body.lines : [];
  if (lines.length < 2 || lines.length > 20) fail('Split it into 2 to 20 lines.');
  const labels = db.prepare('SELECT label_id FROM transaction_labels WHERE transaction_id = ?').all(id).map((l) => l.label_id);
  const parsed = lines.map((raw, i) => {
    const line = raw && typeof raw === 'object' ? raw : {};
    try {
      return parseEntry(db, ownerId, {
        tx_type: 'Expense',
        amount_php: line.amount_php,
        category: line.category,
        description: line.description ?? parent.description,
        payee: line.payee ?? parent.payee,
        place: line.place ?? parent.place,
        label_ids: line.label_ids ?? labels,
        grouping_mode: line.grouping_mode ?? 'Unassigned',
        cat_id: line.cat_id,
        group_id: line.group_id,
        // Fixed to the original: an archived account is fine here because no money moves
        account_id: parent.account_id,
        tx_date: parent.tx_date,
        tx_time: parent.tx_time
      }, { today, fallback: { ...parent, id: 0 } });
    } catch (err) {
      if (err.status) err.message = `Line ${i + 1}: ${err.message}`;
      throw err;
    }
  });
  const remaining = toCentavos(parent.amount_php) - sum(parsed, (p) => p.cents);
  if (remaining !== 0) {
    fail(`The lines must add up to ${formatCentavos(toCentavos(parent.amount_php))}. ${remaining > 0 ? `${formatCentavos(remaining)} is left.` : `They are ${formatCentavos(-remaining)} over.`}`,
      400, 'SPLIT_REMAINING', { details: { remaining_php: toPhp(remaining) } });
  }

  markVoid(db, parent, 'Replaced by split', 'Split');
  const children = parsed.map((p) => createEntry(db, ownerId, p, { splitParentId: id, note: `Line of split entry ${id}` }));
  logAudit(db, {
    ownerId, entityType: 'transaction', entityId: id, action: 'SPLIT',
    beforeObj: { amount_php: parent.amount_php, category: parent.category }, afterObj: { lines: children }
  });
  return { parent: entryDetail(db, ownerId, id), lines: children };
}

/** Voids every line and brings the original back, together. */
export function undoSplit(db, ownerId, id, body) {
  const parent = findEntry(db, ownerId, id);
  if (parent.void_kind !== 'Split') fail('This entry is not split.', 409, 'NOT_SPLIT');
  checkVersion(parent, body.expected_version);
  const children = db.prepare('SELECT * FROM transactions WHERE split_parent_id = ? AND is_void = 0 ORDER BY id').all(id);
  for (const child of children) {
    const links = entryLinks(db, child.id);
    if (links.payment_id || links.refund_id || links.occurrence_id || links.active_children > 0) {
      fail('A line of this split has since been linked to something else, so the split cannot be undone.', 409, 'SPLIT_IN_USE');
    }
    markVoid(db, child, 'Split undone', 'SplitUndone');
  }
  markActive(db, parent, 'Split undone: original restored', 'UNDO_SPLIT');
  return entryDetail(db, ownerId, id);
}

// ---------- Several entries at once ----------

const MAX_BULK = 200;

/** Reads the confirmed selection: { id, expected_version } for each entry. */
function bulkSelection(db, ownerId, raw) {
  if (!Array.isArray(raw) || raw.length === 0) fail('Choose at least one entry.');
  if (raw.length > MAX_BULK) fail(`Choose up to ${MAX_BULK} entries at a time.`);
  const seen = new Set();
  return raw.map((item) => {
    const id = positiveId(item?.id);
    if (!id || seen.has(id)) fail('The selection is not valid. Reload the list and select again.');
    seen.add(id);
    return { tx: findEntry(db, ownerId, id), expected: item.expected_version };
  });
}

function bulkReason(db, tx, action) {
  const links = entryLinks(db, tx.id);
  const can = entryCapabilities(tx, links);
  if (action === 'void' ? can.bulk_void : can.label) return null;
  if (links.payment_id || links.refund_id) return 'Belongs to a reservation';
  if (tx.is_void === 1) return 'Already void';
  if (tx.split_parent_id !== null) return 'Line of a split expense';
  return 'Recorded by a planned payment';
}

/** Which of the chosen entries an action would apply to, and why the others are left out. Changes nothing. */
export function previewBulk(db, ownerId, action, items) {
  const rows = bulkSelection(db, ownerId, items).map(({ tx }) => ({ id: tx.id, row_version: tx.row_version, reason: bulkReason(db, tx, action), tx }));
  const describe = ({ id, row_version: version, tx }) => ({ id, row_version: version, category: tx.category, amount_php: tx.amount_php, tx_date: tx.tx_date });
  return {
    eligible: rows.filter((r) => !r.reason).map(describe),
    skipped: rows.filter((r) => r.reason).map((r) => ({ ...describe(r), reason: r.reason }))
  };
}

/** Applies a confirmed selection: all of it, or none of it. */
export function applyBulk(db, ownerId, action, body) {
  const rows = bulkSelection(db, ownerId, body.items);
  for (const { tx, expected } of rows) {
    const reason = bulkReason(db, tx, action);
    if (reason) fail(`Entry of ${tx.tx_date} (${tx.category}): ${reason.toLowerCase()}. Nothing was changed.`, 409, 'NOT_ELIGIBLE');
    checkVersion(tx, expected);
  }
  if (action === 'void') {
    const reason = cleanText(body.reason, 200) || 'Voided by owner';
    for (const { tx } of rows) markVoid(db, tx, reason, 'Manual', `Bulk void: ${reason}`);
    return { changed: rows.length };
  }
  const add = checkLabelIds(db, ownerId, body.add_label_ids);
  const remove = checkLabelIds(db, ownerId, body.remove_label_ids);
  if (add.length + remove.length === 0) fail('Choose a label to add or remove.');
  for (const { tx } of rows) {
    const before = db.prepare('SELECT label_id FROM transaction_labels WHERE transaction_id = ?').all(tx.id).map((l) => l.label_id);
    const after = [...new Set([...before.filter((id) => !remove.includes(id)), ...add])];
    writeLabels(db, tx.id, after);
    updateVersioned(db, 'transactions', { id: tx.id, ownerId, version: tx.row_version }, { updated_at: nowIso(db) });
    logAudit(db, { ownerId, entityType: 'transaction', entityId: tx.id, action: 'UPDATE', beforeObj: { label_ids: before }, afterObj: { label_ids: after }, note: 'Labels changed' });
  }
  return { changed: rows.length };
}
