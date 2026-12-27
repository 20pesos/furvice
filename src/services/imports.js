import { nowFor, nowIso } from '../clock.js';
import { logAudit } from '../db.js';
import { AppError, fail, positiveId } from '../errors.js';
import { parseCentavos, sum, toCentavos, toPhp } from '../money.js';
import { VALID_ALL_CATEGORIES, VALID_INCOME_CATEGORIES, cleanText, isValidIsoDate } from '../validators.js';
import { parseCsv, unprotectText } from './csv.js';
import { createEntry, markVoid, parseEntry } from './entries.js';
import { checkVersion, findOwned, insertRow, updateVersioned } from './operations.js';
import { entryLinks } from './sources.js';
import { DEFAULT_LABEL_COLOR } from './labels.js';

// A file is read, checked and shown first. Nothing touches the ledger until the owner confirms, and
// then everything is checked once more: either every chosen row is recorded, or none is.

const MAX_ROWS = 2000;
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const KEEP_STAGED_DAYS = 7;

const FIELDS = {
  tx_date: { names: ['date'], required: true },
  tx_type: { names: ['type'], required: true },
  category: { names: ['category'], required: true },
  amount_php: { names: ['amount'], required: true },
  account: { names: ['account'], required: true },
  tx_time: { names: ['time'] },
  payee: { names: ['payee'] },
  place: { names: ['place'] },
  description: { names: ['description', 'note', 'notes', 'memo'] },
  labels: { names: ['labels', 'label'] },
  cats: { names: ['cats'] },
  status: { names: ['lifecycle status', 'status'] }
};
const DATE_FORMATS = ['YYYY-MM-DD', 'MM/DD/YYYY', 'DD/MM/YYYY'];
const norm = (text) => cleanText(text, 200).toLowerCase().replace(/\s+/g, ' ');

// ---------- Mapping ----------

function readMapping(raw, headers) {
  const m = raw && typeof raw === 'object' ? raw : {};
  const columns = {};
  for (const [field, { names }] of Object.entries(FIELDS)) {
    const chosen = m.columns?.[field];
    if (chosen === '' || chosen === null) columns[field] = null;
    else if (headers.includes(chosen)) columns[field] = chosen;
    else columns[field] = headers.find((h) => names.includes(norm(h))) ?? null;
  }
  // Keys come from the file, so they are kept in plain lists of pairs rather than as object keys
  const pairs = (value) => new Map((Array.isArray(value) ? value : []).slice(0, 500).filter((p) => Array.isArray(p) && p.length === 2).map(([from, to]) => [norm(from), to]));
  return {
    columns,
    date_format: DATE_FORMATS.includes(m.date_format) ? m.date_format : 'YYYY-MM-DD',
    types: pairs(m.types), categories: pairs(m.categories), accounts: pairs(m.accounts), labels: pairs(m.labels)
  };
}

const storeMapping = (m) => JSON.stringify({
  columns: m.columns, date_format: m.date_format,
  ...Object.fromEntries(['types', 'categories', 'accounts', 'labels'].map((k) => [k, [...m[k]]]))
});

function readDate(text, format) {
  const parts = text.split(/[-/.]/).map((p) => p.trim());
  if (parts.length !== 3 || parts.some((p) => !/^\d{1,4}$/.test(p))) return null;
  const [a, b, c] = parts;
  const [y, m, d] = format === 'YYYY-MM-DD' ? [a, b, c] : format === 'MM/DD/YYYY' ? [c, a, b] : [c, b, a];
  const iso = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  return isValidIsoDate(iso) ? iso : null;
}

/** "₱1,234.50" and "PHP 1234.5" are amounts; "1,23" and "1.234" are not guessed at. */
function readAmount(text) {
  const bare = text.replace(/^(₱|php)\s*/i, '').trim();
  return parseCentavos(/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(bare) ? bare.replaceAll(',', '') : bare);
}

const readTime = (text) => {
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(text);
  return match ? `${match[1].padStart(2, '0')}:${match[2]}` : text;
};

// ---------- Checking rows ----------

function loadContext(db, ownerId) {
  const display = db.prepare('SELECT stable_category_key AS key, display_name AS name FROM category_presentation WHERE owner_id = ?').all(ownerId);
  return {
    accounts: db.prepare('SELECT * FROM accounts WHERE owner_id = ?').all(ownerId),
    labels: db.prepare('SELECT id, name FROM labels WHERE owner_id = ?').all(ownerId),
    categories: new Map([...display.filter((d) => d.name).map((d) => [norm(d.name), d.key]), ...VALID_ALL_CATEGORIES.map((c) => [norm(c), c])]),
    existing: db.prepare(`
      SELECT t.id, t.tx_type, t.tx_date, t.amount_php, t.account_id, t.category, t.description, rp.reservation_id
      FROM transactions t LEFT JOIN reservation_payments rp ON rp.linked_transaction_id = t.id WHERE t.owner_id = ? AND t.is_void = 0
    `).all(ownerId),
    pending: db.prepare(`
      SELECT p.id, p.reservation_id, p.amount_php, p.account_id, p.paid_date, r.buyer_name FROM reservation_payments p JOIN reservations r ON r.id = p.reservation_id
      WHERE p.owner_id = ? AND p.is_void = 0 AND p.verified = 0 AND r.status = 'Confirmed'
    `).all(ownerId)
  };
}

/** Turns one file row into an entry, collecting everything that is wrong with it at once. */
function checkRow(db, ownerId, raw, mapping, ctx, assignment, today) {
  const errors = [];
  const warnings = [];
  const needs = [];
  const at = (field) => (mapping.columns[field] ? cleanText(unprotectText(raw[mapping.columns[field]] ?? ''), 400) : '');

  if (['void', 'voided'].includes(norm(at('status')))) errors.push('This is voided history. Restore the entry inside Furvice instead of importing it.');
  const date = readDate(at('tx_date'), mapping.date_format);
  if (!date) errors.push(`"${at('tx_date')}" is not a date written as ${mapping.date_format}.`);
  else if (date > today) errors.push('The date is in the future.');

  const typeText = at('tx_type');
  const type = ['Income', 'Expense'].find((t) => norm(t) === norm(typeText)) || mapping.types.get(norm(typeText));
  if (!['Income', 'Expense'].includes(type)) {
    errors.push(`Say whether "${typeText}" is income or an expense.`);
    needs.push(['types', typeText]);
  }
  const cents = readAmount(at('amount_php'));
  if (!(cents > 0)) errors.push(`"${at('amount_php')}" is not an amount above zero with at most two decimals.`);

  const categoryText = at('category');
  const mapped = mapping.categories.get(norm(categoryText));
  const category = VALID_ALL_CATEGORIES.includes(mapped) ? mapped : ctx.categories.get(norm(categoryText));
  if (!category) {
    errors.push(`Choose which category "${categoryText}" is.`);
    needs.push(['categories', categoryText]);
  } else if (type && VALID_INCOME_CATEGORIES.includes(category) !== (type === 'Income')) {
    errors.push(`${category} is not a category for ${type === 'Income' ? 'income' : 'an expense'}.`);
    needs.push(['categories', categoryText]);
  }

  const accountText = at('account');
  const account = ctx.accounts.find((a) => a.id === positiveId(mapping.accounts.get(norm(accountText)))) || ctx.accounts.find((a) => norm(a.name) === norm(accountText));
  if (!account) errors.push(`Choose which account "${accountText}" is.`);
  else if (account.is_archived) errors.push(`${account.name} is archived. Use it again first, or choose another account.`);
  if (!account || account.is_archived) needs.push(['accounts', accountText]);

  const labelIds = [];
  const newLabels = [];
  for (const name of at('labels').split(/[;,]/).map((l) => cleanText(l, 80)).filter(Boolean)) {
    const known = ctx.labels.find((l) => norm(l.name) === norm(name));
    const decision = mapping.labels.get(norm(name));
    if (known) labelIds.push(known.id);
    else if (decision === 'create') newLabels.push(name);
    else if (decision !== 'ignore') {
      errors.push(`There is no label called "${name}". Create it or leave it out.`);
      needs.push(['labels', name]);
    }
  }
  if (at('cats')) warnings.push(`The file names these cats: ${at('cats')}. Names are not used to share costs. Choose the cats here if you want to.`);
  if (type === 'Income' && category && category !== 'Other Income') warnings.push('This records income only. To connect it to a buyer, match it in Reservations afterwards.');

  if (errors.length > 0) return { errors, warnings, needs, payload: null, duplicates: [] };

  const grouping = type === 'Expense' && assignment && typeof assignment === 'object'
    ? { grouping_mode: assignment.grouping_mode, cat_id: assignment.cat_id, group_id: assignment.group_id } : { grouping_mode: 'Unassigned' };
  if (type === 'Expense' && grouping.grouping_mode === 'Unassigned') warnings.push('Not shared with any cat.');
  const entry = {
    tx_type: type, amount_php: toPhp(cents), category, account_id: account.id, tx_date: date, tx_time: readTime(at('tx_time')),
    payee: at('payee'), place: at('place'), description: at('description'), label_ids: labelIds, ...grouping
  };
  try {
    const parsed = parseEntry(db, ownerId, entry, { today });
    const duplicates = findDuplicates(ctx, parsed);
    for (const p of ctx.pending) {
      if (type === 'Income' && toCentavos(p.amount_php) === cents && p.account_id === account.id && Math.abs(Date.parse(p.paid_date) - Date.parse(date)) <= 3 * 86400000) {
        warnings.push(`This looks like the pending payment from ${p.buyer_name}. After importing, use Match existing income in Reservations.`);
      }
    }
    return { errors, warnings, needs, payload: { entry: { ...entry, cat_ids: parsed.catIds, amount: cents }, new_labels: newLabels }, duplicates };
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    return { errors: [err.message], warnings, needs, payload: null, duplicates: [] };
  }
}

/** Entries that might be the same purchase or payment. Only a hint: two equal purchases can both be real. */
function findDuplicates(ctx, { value, cents }) {
  const list = [];
  for (const t of ctx.existing) {
    if (t.tx_type !== value.tx_type || t.account_id !== value.account_id || toCentavos(t.amount_php) !== cents) continue;
    const days = Math.abs(Date.parse(t.tx_date) - Date.parse(value.tx_date)) / 86400000;
    if (days === 0) {
      list.push({
        kind: t.reservation_id ? 'reservation' : t.category === value.category && norm(t.description) === norm(value.description) ? 'exact' : 'similar',
        transaction_id: t.id, reservation_id: t.reservation_id, tx_date: t.tx_date, category: t.category, description: t.description
      });
    } else if (days <= 3 && t.reservation_id) {
      list.push({ kind: 'reservation', transaction_id: t.id, reservation_id: t.reservation_id, tx_date: t.tx_date, category: t.category, description: t.description });
    }
    if (list.length >= 5) break;
  }
  return list;
}

/** Checks every row again from what the file said. The result is what gets shown, and later compared. */
function evaluate(db, ownerId, rawRows, mapping, choices, today) {
  const ctx = loadContext(db, ownerId);
  const seen = new Map();
  return rawRows.map(({ row_index: index, raw }) => {
    const choice = choices.get(index) || {};
    const { errors, warnings, needs, payload, duplicates } = checkRow(db, ownerId, raw, mapping, ctx, choice.assignment, today);
    if (payload) {
      const { entry: e } = payload;
      const key = [e.tx_date, e.tx_type, e.amount, e.account_id, e.category, norm(e.description)].join('|');
      if (seen.has(key)) duplicates.push({ kind: 'file', row_index: seen.get(key) });
      else seen.set(key, index);
    }
    const reason = cleanText(choice.reason, 200);
    let decision = choice.decision === 'Skip' ? 'Skip' : 'Import';
    if (duplicates.length > 0 && !(choice.decision === 'Import' && reason)) decision = 'Skip';
    return {
      row_index: index, state: errors.length > 0 ? 'Invalid' : 'Valid', errors, warnings, needs, payload, duplicates, decision, reason,
      assignment: choice.assignment || null
    };
  });
}

// ---------- Batches ----------

function batchView(db, batch, { rows = null } = {}) {
  const stored = rows || db.prepare('SELECT * FROM import_rows WHERE batch_id = ? ORDER BY row_index').all(batch.id).map(inflateRow);
  const active = stored.filter((r) => r.decision === 'Import');
  const cents = (type) => sum(active.filter((r) => r.payload?.entry.tx_type === type), (r) => r.payload.entry.amount);
  const needs = {};
  for (const [kind, text] of stored.filter((r) => r.decision === 'Import' || r.duplicates.length > 0).flatMap((r) => r.needs || [])) {
    needs[kind] ||= [];
    if (!needs[kind].includes(text)) needs[kind].push(text);
  }
  const mapping = JSON.parse(batch.mapping_json);
  return {
    id: batch.id, status: batch.status, row_version: batch.row_version, file_name: batch.file_name, created_at: batch.created_at,
    committed_at: batch.committed_at, undone_at: batch.undone_at, headers: mapping.headers, mapping: mapping.chosen, date_formats: DATE_FORMATS,
    rows: stored.map(({ needs: _n, payload, ...r }) => ({ ...r, entry: payload?.entry ? { ...payload.entry, new_labels: payload.new_labels } : null })),
    needs,
    summary: {
      total: stored.length, to_import: active.filter((r) => r.state === 'Valid').length, invalid: active.filter((r) => r.state === 'Invalid').length,
      skipped: stored.length - active.length, duplicates: stored.filter((r) => r.duplicates.length > 0).length,
      income_php: toPhp(cents('Income')), expense_php: toPhp(cents('Expense'))
    }
  };
}

function inflateRow(r) {
  const extra = JSON.parse(r.normalized_payload || 'null');
  return {
    row_index: r.row_index, raw: JSON.parse(r.raw_json), state: r.validation_state, errors: JSON.parse(r.errors_json), warnings: JSON.parse(r.warnings_json),
    duplicates: JSON.parse(r.duplicate_json), decision: r.decision, reason: r.decision_reason, transaction_id: r.transaction_id,
    payload: extra?.payload ?? null, assignment: extra?.assignment ?? null, needs: extra?.needs ?? []
  };
}

function storeRows(db, batchId, rows) {
  const update = db.prepare(`
    UPDATE import_rows SET normalized_payload = ?, validation_state = ?, errors_json = ?, warnings_json = ?, duplicate_json = ?, decision = ?, decision_reason = ?
    WHERE batch_id = ? AND row_index = ?
  `);
  for (const r of rows) {
    update.run(JSON.stringify({ payload: r.payload, assignment: r.assignment, needs: r.needs }), r.state, JSON.stringify(r.errors), JSON.stringify(r.warnings),
      JSON.stringify(r.duplicates), r.decision, r.reason, batchId, r.row_index);
  }
}

const findBatch = (db, ownerId, id) => findOwned(db, 'import_batches', ownerId, id, 'import');

/** Reads a new file and stages it. */
export function stageImport(db, ownerId, body, today) {
  if (typeof body.csv !== 'string' || body.csv.trim() === '') fail('Choose a CSV file.');
  let table;
  try {
    table = parseCsv(body.csv);
  } catch (err) {
    fail(err.message);
  }
  const [head = [], ...lines] = table;
  const headers = head.map((h, i) => cleanText(h, 80) || `Column ${i + 1}`);
  if (new Set(headers).size !== headers.length) fail('Two columns have the same name. Rename one of them in the file.');
  if (lines.length === 0) fail('The file has no entries.');
  if (lines.length > MAX_ROWS) fail(`Import up to ${MAX_ROWS} entries at a time. This file has ${lines.length}.`);

  // A file that was never finished is not kept for long
  db.prepare("UPDATE import_batches SET status = 'Expired' WHERE owner_id = ? AND status = 'Staged' AND created_at < ?")
    .run(ownerId, new Date(nowFor(db).getTime() - KEEP_STAGED_DAYS * 86400000).toISOString());
  db.prepare("DELETE FROM import_rows WHERE batch_id IN (SELECT id FROM import_batches WHERE owner_id = ? AND status = 'Expired')").run(ownerId);

  const mapping = readMapping(body.mapping, headers);
  const id = insertRow(db, 'import_batches', {
    owner_id: ownerId, status: 'Staged', file_name: cleanText(body.file_name, 140), file_bytes: Buffer.byteLength(body.csv),
    mapping_json: JSON.stringify({ headers, chosen: JSON.parse(storeMapping(mapping)) }), created_at: nowIso(db)
  });
  const rawRows = lines.map((line, i) => ({ row_index: i + 2, raw: Object.fromEntries(headers.map((h, c) => [h, line[c] ?? ''])) }));
  const add = db.prepare("INSERT INTO import_rows (batch_id, row_index, raw_json, validation_state) VALUES (?, ?, ?, 'Invalid')");
  for (const r of rawRows) add.run(id, r.row_index, JSON.stringify(r.raw));
  storeRows(db, id, evaluate(db, ownerId, rawRows, mapping, new Map(), today));
  return { batch: batchView(db, findBatch(db, ownerId, id)) };
}

export const readImport = (db, ownerId, id) => ({ batch: batchView(db, findBatch(db, ownerId, id)) });

export const listImports = (db, ownerId) => ({
  imports: db.prepare(`
    SELECT b.id, b.status, b.file_name, b.created_at, b.committed_at, b.undone_at, b.row_version,
      (SELECT COUNT(*) FROM import_rows r WHERE r.batch_id = b.id AND r.transaction_id IS NOT NULL) AS imported
    FROM import_batches b WHERE b.owner_id = ? AND b.status != 'Expired' ORDER BY b.id DESC LIMIT 20
  `).all(ownerId)
});

function assertStaged(batch) {
  if (batch.status !== 'Staged') fail(`This import is ${batch.status === 'Committed' ? 'already finished' : batch.status.toLowerCase()}.`, 409, 'STATE_CONFLICT');
}

const storedRows = (db, id) => db.prepare('SELECT * FROM import_rows WHERE batch_id = ? ORDER BY row_index').all(id).map(inflateRow);
const choicesOf = (rows) => new Map(rows.map((r) => [r.row_index, { decision: r.decision, reason: r.reason, assignment: r.assignment }]));

/** Applies the owner's mapping and per-row choices, and checks everything again. */
export function reviseImport(db, ownerId, id, body, today) {
  const batch = findBatch(db, ownerId, id);
  assertStaged(batch);
  checkVersion(batch, body.expected_version);
  const { headers, chosen } = JSON.parse(batch.mapping_json);
  const mapping = readMapping(body.mapping ?? chosen, headers);
  const rows = storedRows(db, id);
  const choices = choicesOf(rows);
  // A row that was only skipped as a duplicate is offered again when it stops being one
  for (const r of rows) if (r.decision === 'Skip' && r.duplicates.length > 0) choices.get(r.row_index).decision = undefined;
  for (const change of Array.isArray(body.rows) ? body.rows : []) {
    const row = choices.get(change?.row_index);
    if (!row) fail('That row is not in this file.', 404);
    if (change.decision !== undefined) Object.assign(row, { decision: change.decision, reason: change.reason ?? '' });
    if (change.assignment !== undefined) row.assignment = change.assignment;
  }
  storeRows(db, id, evaluate(db, ownerId, rows, mapping, choices, today));
  updateVersioned(db, 'import_batches', { id, ownerId, version: batch.row_version }, { mapping_json: JSON.stringify({ headers, chosen: JSON.parse(storeMapping(mapping)) }) });
  return { batch: batchView(db, findBatch(db, ownerId, id)) };
}

/** Records every chosen row, in one go. */
export function commitImport(db, ownerId, id, body, key, today) {
  const batch = findBatch(db, ownerId, id);
  assertStaged(batch);
  checkVersion(batch, body.expected_version);
  const rows = storedRows(db, id);
  const fresh = evaluate(db, ownerId, rows, readMapping(JSON.parse(batch.mapping_json).chosen, JSON.parse(batch.mapping_json).headers), choicesOf(rows), today);
  const same = (r) => JSON.stringify([r.state, r.payload, r.duplicates, r.decision]);
  const changed = fresh.filter((r, i) => same(r) !== same(rows[i])).map((r) => r.row_index);
  if (changed.length > 0) {
    fail('Your records changed since this preview. Check the import again before confirming.', 409, 'PREVIEW_CHANGED', { details: { rows: changed.slice(0, 50) } });
  }
  const chosen = fresh.filter((r) => r.decision === 'Import');
  const invalid = chosen.filter((r) => r.state !== 'Valid');
  if (invalid.length > 0) {
    fail(`Row ${invalid[0].row_index}: ${invalid[0].errors[0]} Nothing was imported.`, 400, 'INVALID_ROWS', { details: { rows: invalid.map((r) => r.row_index).slice(0, 50) } });
  }
  if (chosen.length === 0) fail('There is nothing to import. Every row is skipped.');

  const labels = new Map(db.prepare('SELECT id, name FROM labels WHERE owner_id = ?').all(ownerId).map((l) => [norm(l.name), l.id]));
  const labelId = (name) => {
    if (!labels.has(norm(name))) labels.set(norm(name), insertRow(db, 'labels', { owner_id: ownerId, name, color: DEFAULT_LABEL_COLOR }));
    return labels.get(norm(name));
  };
  const link = db.prepare('UPDATE import_rows SET transaction_id = ?, created_version = 1 WHERE batch_id = ? AND row_index = ?');
  for (const { row_index: index, payload, duplicates, reason } of chosen) {
    const { entry, new_labels: names } = payload;
    const parsed = parseEntry(db, ownerId, { ...entry, label_ids: [...entry.label_ids, ...names.map(labelId)] }, { today });
    link.run(createEntry(db, ownerId, parsed, { note: `Imported from ${batch.file_name || 'a file'}, row ${index}${duplicates.length > 0 ? `, although it looks like a duplicate: ${reason}` : ''}` }), id, index);
  }
  updateVersioned(db, 'import_batches', { id, ownerId, version: batch.row_version }, { status: 'Committed', committed_at: nowIso(db), operation_key: key });
  const accepted = chosen.filter((r) => r.duplicates.length > 0).map((r) => ({ row: r.row_index, reason: r.reason }));
  logAudit(db, {
    ownerId, entityType: 'import', entityId: id, action: 'IMPORT',
    afterObj: { file: batch.file_name, imported: chosen.length, skipped: rows.length - chosen.length, duplicates_accepted: accepted }
  });
  return { ok: true, imported: chosen.length, skipped: rows.length - chosen.length, row_version: batch.row_version + 1 };
}

/** Voids what an import created, as long as none of it was changed since. */
export function undoImport(db, ownerId, id, body) {
  const batch = findBatch(db, ownerId, id);
  if (batch.status !== 'Committed') fail('Only a finished import can be undone.', 409, 'STATE_CONFLICT');
  checkVersion(batch, body.expected_version);
  const conflicts = [];
  const entries = [];
  for (const r of db.prepare('SELECT * FROM import_rows WHERE batch_id = ? AND transaction_id IS NOT NULL ORDER BY row_index').all(id)) {
    const tx = findOwned(db, 'transactions', ownerId, r.transaction_id, 'entry');
    const links = entryLinks(db, tx.id);
    const reason = links.payment_id || links.refund_id ? 'now belongs to a reservation'
      : tx.void_kind === 'Split' ? 'was split'
        : tx.is_void === 1 ? null
          : tx.row_version !== r.created_version ? 'was edited after the import' : '';
    if (reason === '') entries.push(tx);
    else if (reason) conflicts.push({ row_index: r.row_index, transaction_id: tx.id, reason });
  }
  if (conflicts.length > 0) {
    fail(`This import cannot be undone: row ${conflicts[0].row_index} ${conflicts[0].reason}${conflicts.length > 1 ? `, and ${conflicts.length - 1} more changed` : ''}. Nothing was changed.`,
      409, 'IMPORT_CHANGED', { details: { conflicts: conflicts.slice(0, 50) } });
  }
  for (const tx of entries) markVoid(db, tx, 'Import undone', 'ImportUndo');
  updateVersioned(db, 'import_batches', { id, ownerId, version: batch.row_version }, { status: 'Undone', undone_at: nowIso(db) });
  logAudit(db, { ownerId, entityType: 'import', entityId: id, action: 'UNDO_IMPORT', afterObj: { file: batch.file_name, voided: entries.length } });
  return { ok: true, voided: entries.length };
}
