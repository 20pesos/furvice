import { logAudit } from '../db.js';
import { fail, failField } from '../errors.js';
import { VALID_ALL_CATEGORIES, VALID_INCOME_CATEGORIES, cleanText } from '../validators.js';
import { nowIso } from '../clock.js';
import { checkVersion, findOwned, insertRow, updateVersioned } from './operations.js';

// Same colors as the charts, which are checked for color-blind separation
export const LABEL_COLORS = ['#AE5932', '#00929C', '#C08A1A', '#2F6DB0', '#728F2E', '#B0406A'];
export const DEFAULT_LABEL_COLOR = LABEL_COLORS[0];

/** A name of 1 to 80 characters that no other row of this kind uses. */
export function uniqueName(db, table, ownerId, raw, id = 0) {
  const name = cleanText(raw, 80) || failField('name', 'Give it a name.');
  const taken = db.prepare(`SELECT 1 FROM ${table} WHERE owner_id = ? AND LOWER(name) = LOWER(?) AND id != ?`).get(ownerId, name, id);
  return taken ? failField('name', `"${name}" already exists.`, 409) : name;
}

// ---------- Labels ----------

const listed = (entry, id) => (JSON.parse(entry).label_ids || []).includes(id);

/** What still uses a label. */
export function labelUses(db, ownerId, id) {
  const names = (table, test) => db.prepare(`SELECT * FROM ${table} WHERE owner_id = ?`).all(ownerId).filter(test).map((r) => r.name);
  return {
    entries: db.prepare('SELECT COUNT(*) AS n FROM transaction_labels WHERE label_id = ?').get(id).n,
    budgets: names('budgets', (b) => JSON.parse(b.label_ids).includes(id)),
    plans: names('planned_payments', (p) => p.retired_at === null && listed(p.entry, id)),
    templates: names('templates', (t) => listed(t.entry, id))
  };
}

export const listLabels = (db, ownerId) => db.prepare('SELECT id, name, color, is_archived, row_version FROM labels WHERE owner_id = ? ORDER BY is_archived, LOWER(name)').all(ownerId);

const labelRow = (db, ownerId, body, id) => ({
  name: uniqueName(db, 'labels', ownerId, body.name, id),
  color: LABEL_COLORS.includes(body.color) ? body.color : failField('color', 'Choose one of the label colors.')
});

export function createLabel(db, ownerId, body) {
  const row = labelRow(db, ownerId, body, 0);
  const id = insertRow(db, 'labels', { owner_id: ownerId, ...row });
  logAudit(db, { ownerId, entityType: 'label', entityId: id, action: 'CREATE', afterObj: row });
  return { label: { id, ...row, is_archived: 0, row_version: 1 } };
}

export function updateLabel(db, ownerId, id, body) {
  const label = findOwned(db, 'labels', ownerId, id, 'label');
  checkVersion(label, body.expected_version);
  const row = { ...labelRow(db, ownerId, { ...label, ...body }, id), is_archived: body.is_archived === undefined ? label.is_archived : body.is_archived ? 1 : 0 };
  const version = updateVersioned(db, 'labels', { id, ownerId, version: label.row_version }, row);
  const action = row.is_archived === label.is_archived ? 'UPDATE' : row.is_archived ? 'ARCHIVE' : 'UNARCHIVE';
  logAudit(db, { ownerId, entityType: 'label', entityId: id, action, beforeObj: label, afterObj: row });
  return { label: { id, ...row, row_version: version } };
}

/** Only a label nothing uses can be deleted. Any other is archived, so no record loses its label. */
export function deleteLabel(db, ownerId, id, body) {
  const label = findOwned(db, 'labels', ownerId, id, 'label');
  checkVersion(label, body.expected_version);
  const uses = labelUses(db, ownerId, id);
  const [kind, name] = uses.budgets.length ? ['budget', uses.budgets[0]] : uses.plans.length ? ['planned payment', uses.plans[0]] : uses.templates.length ? ['template', uses.templates[0]] : [];
  if (kind) fail(`The ${kind} "${name}" uses this label. Archive the label instead, or remove it there first.`, 409, 'IN_USE', { details: uses });
  if (uses.entries > 0) fail(`${uses.entries} ${uses.entries === 1 ? 'entry uses' : 'entries use'} this label. Archive it instead, so they keep it.`, 409, 'IN_USE', { details: uses });
  db.prepare('DELETE FROM labels WHERE id = ?').run(id);
  logAudit(db, { ownerId, entityType: 'label', entityId: id, action: 'DELETE', beforeObj: label });
  return { ok: true };
}

// ---------- How categories look ----------

// Drawn in public/icons.js
export const CATEGORY_ICONS = [...VALID_ALL_CATEGORIES, 'cat', 'cats'];

export function listCategories(db, ownerId) {
  const own = new Map(db.prepare('SELECT * FROM category_presentation WHERE owner_id = ?').all(ownerId).map((c) => [c.stable_category_key, c]));
  return VALID_ALL_CATEGORIES.map((key) => ({
    key,
    tx_type: VALID_INCOME_CATEGORIES.includes(key) ? 'Income' : 'Expense',
    name: own.get(key)?.display_name || key,
    icon: own.get(key)?.icon_key || key,
    color: own.get(key)?.approved_color || null,
    is_changed: own.has(key),
    row_version: own.get(key)?.row_version ?? 0
  }));
}

/** Changes a category's name, icon or color on this owner's screens. The stored category stays the same. */
export function saveCategory(db, ownerId, body) {
  const key = VALID_ALL_CATEGORIES.includes(body.key) ? body.key : fail('That category was not found.', 404);
  const before = listCategories(db, ownerId).find((c) => c.key === key);
  checkVersion(before, body.expected_version);
  if (body.reset) {
    db.prepare('DELETE FROM category_presentation WHERE owner_id = ? AND stable_category_key = ?').run(ownerId, key);
  } else {
    const name = cleanText(body.name, 40);
    const others = listCategories(db, ownerId).filter((c) => c.key !== key);
    if (name && others.some((c) => [c.name, c.key].some((n) => n.toLowerCase() === name.toLowerCase()))) failField('name', `Another category is already called "${name}".`, 409);
    if (body.icon && !CATEGORY_ICONS.includes(body.icon)) failField('icon', 'Choose one of the icons shown.');
    if (body.color && !LABEL_COLORS.includes(body.color)) failField('color', 'Choose one of the colors shown.');
    db.prepare(`
      INSERT INTO category_presentation (owner_id, stable_category_key, display_name, icon_key, approved_color, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_id, stable_category_key) DO UPDATE SET display_name = excluded.display_name, icon_key = excluded.icon_key,
        approved_color = excluded.approved_color, updated_at = excluded.updated_at, row_version = row_version + 1
    `).run(ownerId, key, name === key ? '' : name, body.icon && body.icon !== key ? body.icon : '', body.color || '', nowIso(db));
  }
  const after = listCategories(db, ownerId).find((c) => c.key === key);
  const pick = ({ name, icon, color }) => ({ key, name, icon, color });
  logAudit(db, { ownerId, entityType: 'category', entityId: VALID_ALL_CATEGORIES.indexOf(key) + 1, action: 'UPDATE', beforeObj: pick(before), afterObj: pick(after), note: `Category: ${key}` });
  return { category: after };
}
