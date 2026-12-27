import { nowIso } from '../clock.js';
import { logAudit } from '../db.js';
import { fail, failField } from '../errors.js';
import { cleanText } from '../validators.js';
import { catCosts } from './reports.js';
import { checkVersion, findOwned, insertRow, updateVersioned } from './operations.js';

// A group is a named set of cats: a litter, cats that share food, or any other cost cohort.

const members = (db, groupId) => db.prepare(`
  SELECT c.id, c.name, c.status, c.breed_name, c.photo_path, c.is_archived
  FROM cat_group_members m JOIN cats c ON c.id = m.cat_id WHERE m.group_id = ? ORDER BY c.id
`).all(groupId);

const withCats = (db, group) => ({ ...group, cats: members(db, group.id) });
const load = (db, ownerId, id) => withCats(db, findOwned(db, 'cat_groups', ownerId, id, 'group'));

export const listGroups = (db, ownerId) => db.prepare('SELECT * FROM cat_groups WHERE owner_id = ? ORDER BY id').all(ownerId).map((g) => withCats(db, g));

function parseCatIds(db, ownerId, raw) {
  if (!Array.isArray(raw)) failField('cat_ids', 'Cats must be sent as a list.');
  const ids = [...new Set(raw.map(Number))];
  const own = db.prepare('SELECT 1 FROM cats WHERE id = ? AND owner_id = ?');
  if (ids.some((id) => !Number.isInteger(id) || !own.get(id, ownerId))) fail('One or more selected cats were not found in your records.', 404);
  return ids;
}

function replaceMembers(db, groupId, catIds) {
  db.prepare('DELETE FROM cat_group_members WHERE group_id = ?').run(groupId);
  const add = db.prepare('INSERT INTO cat_group_members (group_id, cat_id) VALUES (?, ?)');
  for (const catId of catIds) add.run(groupId, catId);
}

const groupName = (raw) => cleanText(raw, 100) || failField('group_name', 'Group name is required.');

export function createGroup(db, ownerId, body) {
  const row = { group_name: groupName(body.group_name), notes: cleanText(body.notes, 500) };
  const catIds = parseCatIds(db, ownerId, body.cat_ids ?? []);
  const id = insertRow(db, 'cat_groups', { owner_id: ownerId, ...row, created_at: nowIso(db) });
  replaceMembers(db, id, catIds);
  logAudit(db, { ownerId, entityType: 'group', entityId: id, action: 'CREATE', afterObj: { name: row.group_name, cat_ids: catIds } });
  return { group: load(db, ownerId, id) };
}

/** Changes who is in a group from now on. Expenses already recorded keep the cats they were shared with. */
export function updateGroup(db, ownerId, id, body) {
  const group = load(db, ownerId, id);
  checkVersion(group, body.expected_version);
  const row = {
    group_name: body.group_name !== undefined ? groupName(body.group_name) : group.group_name,
    notes: body.notes !== undefined ? cleanText(body.notes, 500) : group.notes
  };
  const before = group.cats.map((c) => c.id);
  const catIds = body.cat_ids === undefined ? before : parseCatIds(db, ownerId, body.cat_ids);
  updateVersioned(db, 'cat_groups', { id, ownerId, version: group.row_version }, row);
  if (body.cat_ids !== undefined) replaceMembers(db, id, catIds);
  logAudit(db, {
    ownerId, entityType: 'group', entityId: id, action: 'UPDATE',
    beforeObj: { name: group.group_name, notes: group.notes, cat_ids: before }, afterObj: { name: row.group_name, notes: row.notes, cat_ids: catIds }
  });
  return { group: load(db, ownerId, id) };
}

/** Deleting a group never deletes cats, and past expenses keep their split. */
export function deleteGroup(db, ownerId, id, body) {
  const group = load(db, ownerId, id);
  checkVersion(group, body.expected_version);
  db.prepare('DELETE FROM cat_groups WHERE id = ?').run(id);
  logAudit(db, { ownerId, entityType: 'group', entityId: id, action: 'DELETE', beforeObj: { name: group.group_name, notes: group.notes, cat_ids: group.cats.map((c) => c.id) } });
  return { ok: true };
}

/** What the cats that are in the group now have cost, each saved share once. */
export function groupCosts(db, ownerId, id, dates) {
  const group = load(db, ownerId, id);
  return { group: { id: group.id, group_name: group.group_name }, basis: 'current_members', ...catCosts(db, ownerId, group.cats.map((c) => c.id), dates) };
}
