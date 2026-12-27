import { fail } from '../errors.js';
import { uniqueName } from './labels.js';
import { checkVersion, findOwned, insertRow, updateVersioned } from './operations.js';
import { parseSavedEntry, savedEntryProblem } from './plans.js';
import { logAudit } from '../db.js';

// Recipes for new entries. The amount may be left open, and then it is asked for each time.

export function listTemplates(db, ownerId, today) {
  return db.prepare('SELECT id, name, entry, position, row_version FROM templates WHERE owner_id = ? ORDER BY position, LOWER(name)').all(ownerId).map((t) => {
    const entry = JSON.parse(t.entry);
    return { ...t, entry, problem: savedEntryProblem(db, ownerId, entry, today) };
  });
}

export function createTemplate(db, ownerId, body, today) {
  const row = { name: uniqueName(db, 'templates', ownerId, body.name), entry: parseSavedEntry(db, ownerId, body.entry, today, { amountOptional: true }) };
  const { last } = db.prepare('SELECT COALESCE(MAX(position), -1) AS last FROM templates WHERE owner_id = ?').get(ownerId);
  const id = insertRow(db, 'templates', { owner_id: ownerId, ...row, position: last + 1 });
  logAudit(db, { ownerId, entityType: 'template', entityId: id, action: 'CREATE', afterObj: { name: row.name } });
  return { id, row_version: 1 };
}

export function updateTemplate(db, ownerId, id, body, today) {
  const template = findOwned(db, 'templates', ownerId, id, 'template');
  checkVersion(template, body.expected_version);
  const row = {
    name: body.name === undefined ? template.name : uniqueName(db, 'templates', ownerId, body.name, id),
    entry: body.entry === undefined ? template.entry : parseSavedEntry(db, ownerId, body.entry, today, { amountOptional: true })
  };
  const version = updateVersioned(db, 'templates', { id, ownerId, version: template.row_version }, row);
  logAudit(db, { ownerId, entityType: 'template', entityId: id, action: 'UPDATE', beforeObj: { name: template.name, entry: JSON.parse(template.entry) }, afterObj: { name: row.name, entry: JSON.parse(row.entry) } });
  return { ok: true, row_version: version };
}

export function duplicateTemplate(db, ownerId, id) {
  const template = findOwned(db, 'templates', ownerId, id, 'template');
  const taken = new Set(db.prepare('SELECT LOWER(name) AS name FROM templates WHERE owner_id = ?').all(ownerId).map((t) => t.name));
  const base = template.name.slice(0, 68);
  let name = `${base} copy`;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} copy ${n}`;
  db.prepare('UPDATE templates SET position = position + 1 WHERE owner_id = ? AND position > ?').run(ownerId, template.position);
  const copy = insertRow(db, 'templates', { owner_id: ownerId, name, entry: template.entry, position: template.position + 1 });
  logAudit(db, { ownerId, entityType: 'template', entityId: copy, action: 'CREATE', afterObj: { name }, note: `Copied from ${template.name}` });
  return { id: copy, name, row_version: 1 };
}

/** Saves the owner's order. Every template must be in the list once. */
export function orderTemplates(db, ownerId, body) {
  const ids = Array.isArray(body.ids) ? body.ids.map(Number) : [];
  const own = db.prepare('SELECT id FROM templates WHERE owner_id = ?').all(ownerId).map((t) => t.id);
  if (new Set(ids).size !== ids.length || ids.length !== own.length || own.some((id) => !ids.includes(id))) fail('The list of templates changed. Reload it and try again.', 409, 'STALE_RECORD');
  const move = db.prepare('UPDATE templates SET position = ? WHERE id = ? AND owner_id = ?');
  ids.forEach((id, i) => move.run(i, id, ownerId));
  return { ok: true };
}

export function deleteTemplate(db, ownerId, id, body) {
  const template = findOwned(db, 'templates', ownerId, id, 'template');
  checkVersion(template, body.expected_version);
  db.prepare('DELETE FROM templates WHERE id = ?').run(id);
  logAudit(db, { ownerId, entityType: 'template', entityId: id, action: 'DELETE', beforeObj: { name: template.name } });
  return { ok: true };
}
