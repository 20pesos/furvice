import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { nowIso } from '../clock.js';
import { logAudit } from '../db.js';
import { fail, failField, positiveId } from '../errors.js';
import { parseCentavos, toPhp } from '../money.js';
import {
  UNKNOWN_FIELD_COLUMNS, VALID_CAT_STATUSES, VALID_HEALTH_LOG_TYPES, cleanText, computeAge, isValidIsoDate, parseUnknownFields
} from '../validators.js';
import { cleanCopy, randomName, readUpload, stageFiles } from './images.js';
import { checkVersion, insertRow, updateVersioned } from './operations.js';
import { findCard, sharedCard } from './sharing.js';

// ---------- Reading ----------

const SELECT = `
  SELECT c.*,
    (SELECT r.id FROM reservations r WHERE r.cat_id = c.id AND r.status = 'Confirmed' LIMIT 1) AS active_reservation_id,
    (SELECT COUNT(*) FROM health_logs h WHERE h.cat_id = c.id) AS health_log_count,
    (SELECT json_group_array(m.group_id) FROM cat_group_members m WHERE m.cat_id = c.id) AS group_ids
  FROM cats c
`;

/** The internal code is never sent out. */
function view(row, user, today) {
  const age = computeAge(row.birth_date, today);
  const { cat_code: _hidden, ...cat } = row;
  return {
    ...cat,
    unknown_fields: parseUnknownFields(row.unknown_fields),
    group_ids: JSON.parse(row.group_ids),
    age_days: age.days,
    age_weeks: age.weeks,
    age_months: age.months,
    age_label: age.label,
    release_ready: age.days >= user.rehoming_min_days
  };
}

export const findCat = (db, ownerId, id) => db.prepare('SELECT * FROM cats WHERE id = ? AND owner_id = ?').get(id, ownerId) || fail('Cat profile not found.', 404);

export const listCats = (db, user, today) => db.prepare(`${SELECT} WHERE c.owner_id = ? ORDER BY c.id DESC`).all(user.id).map((r) => view(r, user, today));

const loadCat = (db, user, id, today) => view(db.prepare(`${SELECT} WHERE c.id = ? AND c.owner_id = ?`).get(id, user.id) || fail('Cat profile not found.', 404), user, today);

/** A cat with the records its page links to. Buyers and money appear here only, never on a shared card. */
export function catDetail(db, user, id, today) {
  const cat = loadCat(db, user, id, today);
  const parent = (parentId) => (parentId ? db.prepare('SELECT id, name, is_archived FROM cats WHERE id = ? AND owner_id = ?').get(parentId, user.id) || null : null);
  return {
    cat,
    mother: parent(cat.mother_id),
    father: parent(cat.father_id),
    children: db.prepare('SELECT id, name, status, is_archived FROM cats WHERE owner_id = ? AND (mother_id = ? OR father_id = ?) ORDER BY birth_date DESC, id').all(user.id, id, id),
    health: listHealth(db, user.id, id),
    reservations: db.prepare('SELECT id, buyer_name, status, reserved_at, release_date, updated_at FROM reservations WHERE cat_id = ? AND owner_id = ? ORDER BY id DESC').all(id, user.id),
    delete_blockers: deleteBlockers(db, id),
    as_of_date: today
  };
}

// ---------- Saving a profile ----------

// Placeholder scheme, kept for internal use only
function nextCatCode(db) {
  let seq = 1001 + db.prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM cats').get().max_id;
  while (db.prepare('SELECT 1 FROM cats WHERE cat_code = ?').get(`CAT-${seq}`)) seq += 1;
  return `CAT-${seq}`;
}

// "munchkin" and "Munchkin" are the same breed: reuse the spelling the owner already has
function breedSpelling(db, ownerId, raw, exceptCatId) {
  const name = cleanText(raw, 64);
  if (!name) return '';
  return db.prepare('SELECT breed_name FROM cats WHERE owner_id = ? AND id != ? AND LOWER(breed_name) = LOWER(?) LIMIT 1')
    .get(ownerId, exceptCatId, name)?.breed_name || name;
}

/** Checks the fields shared by create and edit. `existing` is null on create. */
function parseProfile(db, ownerId, body, existing, today) {
  const pick = (field, maxLen) => (body[field] !== undefined ? cleanText(body[field], maxLen) : (existing ? existing[field] : ''));
  const id = existing ? existing.id : 0;

  // A field stays Unknown until it is unticked or given a value
  const unknown = body.unknown_fields !== undefined
    ? parseUnknownFields(body.unknown_fields)
    : parseUnknownFields(existing ? existing.unknown_fields : []).filter((key) => {
      const sent = body[UNKNOWN_FIELD_COLUMNS[key]];
      return sent === undefined || sent === null || sent === '' || sent === 'Unknown';
    });
  const isUnknown = (key) => unknown.includes(key);

  const name = pick('name', 80);
  const birthDate = pick('birth_date', 20);
  const breed = isUnknown('breed') ? '' : breedSpelling(db, ownerId, pick('breed_name', 64), id);
  const vaccination = isUnknown('vaccination') ? '' : pick('vaccination_summary', 240);
  if (!name || !birthDate) failField(name ? 'birth_date' : 'name', 'Name and birth date are required.');
  if (!breed && !isUnknown('breed')) failField('breed_name', 'Type a breed, or tick Unknown.');
  if (!vaccination && !isUnknown('vaccination')) failField('vaccination_summary', 'Add a vaccination summary, or tick Unknown.');
  if (!isValidIsoDate(birthDate) || birthDate > today) failField('birth_date', 'Birth date must be a valid date on or before today.');

  const parent = (role) => {
    const label = `${role}_label`;
    const field = `${role}_id`;
    if (isUnknown(role)) return { id: null, label: 'Unknown' };
    const parentId = body[field] !== undefined ? (body[field] ? positiveId(body[field]) : null) : (existing ? existing[field] : null);
    const typed = pick(label, 80) || 'Unknown';
    if (parentId === null) return { id: null, label: typed };
    if (existing && parentId === existing.id) failField(field, 'A cat cannot be its own parent.');
    const row = db.prepare('SELECT name, birth_date FROM cats WHERE id = ? AND owner_id = ?').get(parentId, ownerId);
    if (!row) failField(field, `The ${role} was not found in your records.`, 404);
    if (row.birth_date >= birthDate) failField(field, `The ${role} must be older than this cat.`);
    return { id: parentId, label: !body[label] && (!existing || body[field] !== undefined) ? row.name : typed };
  };
  const mother = parent('mother');
  const father = parent('father');
  if (mother.id !== null && mother.id === father.id) failField('father_id', 'Mother and father cannot be the same cat.');

  const sex = pick('sex', 16);
  if (sex && !['Male', 'Female'].includes(sex)) failField('sex', 'Sex must be Male, Female, or blank.');

  let price = existing ? existing.price_php : null;
  if (isUnknown('price') || body.price_php === null || body.price_php === '') price = null;
  else if (body.price_php !== undefined) {
    const cents = parseCentavos(body.price_php);
    price = cents >= 0 ? toPhp(cents) : failField('price_php', 'Price must be zero or positive, with at most two decimals.');
  }

  const twin = db.prepare('SELECT id FROM cats WHERE owner_id = ? AND LOWER(name) = LOWER(?) AND birth_date = ? AND id != ?').get(ownerId, name, birthDate, id);
  if (twin) failField('name', `A cat named "${name}" with birth date ${birthDate} already exists.`, 409);

  let groupIds = null;
  if (body.group_ids !== undefined) {
    if (!Array.isArray(body.group_ids)) failField('group_ids', 'Groups must be sent as a list.');
    groupIds = [...new Set(body.group_ids.map(Number))];
    const own = db.prepare('SELECT 1 FROM cat_groups WHERE id = ? AND owner_id = ?');
    if (groupIds.some((g) => !Number.isInteger(g) || !own.get(g, ownerId))) failField('group_ids', 'Selected group was not found in your account.', 404);
  }

  return {
    groupIds,
    value: {
      name,
      breed_name: breed,
      color: isUnknown('color') ? '' : pick('color', 80),
      sex,
      birth_date: birthDate,
      mother_id: mother.id,
      father_id: father.id,
      mother_label: mother.label,
      father_label: father.label,
      pedigree_info: isUnknown('pedigree') ? '' : pick('pedigree_info', 240),
      personality: pick('personality', 300),
      vaccination_summary: vaccination,
      deworming_summary: isUnknown('deworming') ? '' : pick('deworming_summary', 240),
      diet: isUnknown('diet') ? '' : pick('diet', 240),
      registration_papers: isUnknown('papers') ? '' : pick('registration_papers', 160),
      medical_notes: pick('medical_notes', 600),
      price_php: price,
      unknown_fields: JSON.stringify(unknown),
      placeholder_label: cleanText(body.placeholder_label, 140) || `Photo Placeholder — ${breed ? `${name} (${breed})` : name}`
    }
  };
}

function replaceGroups(db, catId, groupIds) {
  db.prepare('DELETE FROM cat_group_members WHERE cat_id = ?').run(catId);
  const add = db.prepare('INSERT INTO cat_group_members (group_id, cat_id) VALUES (?, ?)');
  for (const groupId of groupIds) add.run(groupId, catId);
}

const audited = ({ name, status, price_php, birth_date, mother_id, father_id }) => ({ name, status, price_php, birth_date, mother_id, father_id });

export function createCat(db, user, body, today) {
  const status = body.status ? cleanText(body.status, 24) : 'Available';
  if (!['Available', 'Adult', 'Rehomed'].includes(status)) {
    failField('status', 'New cats can only be created as Available, Adult, or Rehomed (use Reservations for Reserved).');
  }
  const { value, groupIds } = parseProfile(db, user.id, body, null, today);
  const now = nowIso(db);
  const id = insertRow(db, 'cats', { cat_code: nextCatCode(db), owner_id: user.id, status, ...value, created_at: now, updated_at: now });
  if (groupIds) replaceGroups(db, id, groupIds);
  logAudit(db, { ownerId: user.id, entityType: 'cat', entityId: id, action: 'CREATE', afterObj: audited({ ...value, status }) });
  return { cat: loadCat(db, user, id, today) };
}

export function updateCat(db, user, id, body, today) {
  const existing = findCat(db, user.id, id);
  checkVersion(existing, body.expected_version);
  const { value, groupIds } = parseProfile(db, user.id, body, existing, today);
  const reserved = db.prepare("SELECT 1 FROM reservations WHERE cat_id = ? AND status = 'Confirmed'").get(id);
  if (reserved && value.price_php !== existing.price_php) {
    failField('price_php', 'Price cannot be changed while this kitten has an active confirmed reservation.', 409);
  }
  const status = body.status !== undefined ? cleanText(body.status, 24) : existing.status;
  if (!VALID_CAT_STATUSES.includes(status)) failField('status', 'Invalid cat status.');
  if (reserved && status !== 'Reserved') {
    failField('status', 'Status is locked to Reserved while an active reservation exists. Complete handover or Refund & Cancel in Reservations.', 409);
  }
  if (!reserved && status === 'Reserved') failField('status', 'Create a reservation in Reservations to mark a kitten as Reserved.', 409);

  const firstLog = db.prepare('SELECT MIN(administered_date) AS day FROM health_logs WHERE cat_id = ?').get(id).day;
  if (firstLog && value.birth_date > firstLog) failField('birth_date', `Birth date cannot be later than existing health log (${firstLog}).`);

  const row = { ...value, status };
  updateVersioned(db, 'cats', { id, ownerId: user.id, version: existing.row_version }, { ...row, updated_at: nowIso(db) });
  if (groupIds) replaceGroups(db, id, groupIds);
  logAudit(db, { ownerId: user.id, entityType: 'cat', entityId: id, action: 'UPDATE', beforeObj: audited(existing), afterObj: audited(row) });
  return { cat: loadCat(db, user, id, today) };
}

// ---------- Archive and delete ----------

/** Records that keep a cat from being deleted for good. */
function deleteBlockers(db, id) {
  const count = (sql) => db.prepare(sql).get(id).n;
  return [
    [count('SELECT COUNT(*) AS n FROM reservations WHERE cat_id = ?'), 'reservation history'],
    [count('SELECT COUNT(*) AS n FROM transaction_allocations WHERE cat_id = ?'), 'recorded costs'],
    [count('SELECT COUNT(*) AS n FROM cats WHERE mother_id = ?1 OR father_id = ?1'), 'kittens linked to it'],
    [count('SELECT COUNT(*) AS n FROM health_logs WHERE cat_id = ?'), 'care history']
  ].filter(([n]) => n > 0).map(([, what]) => what);
}

/** Puts a cat away. Its costs, reservations, care history and place as a parent all stay. */
export function setArchived(db, user, id, body, archived, today) {
  const cat = findCat(db, user.id, id);
  checkVersion(cat, body.expected_version);
  if ((cat.is_archived === 1) === archived) fail(archived ? 'This cat is already archived.' : 'This cat is not archived.', 409, 'STATE_CONFLICT');
  if (archived && db.prepare("SELECT 1 FROM reservations WHERE cat_id = ? AND status = 'Confirmed'").get(id)) {
    fail('This cat has an active reservation. Complete or cancel it first.', 409, 'STATE_CONFLICT');
  }
  const changes = { is_archived: archived ? 1 : 0, updated_at: nowIso(db) };
  // An archived cat is out of sight, so its public link stops working too
  if (archived) Object.assign(changes, { share_token: null, share_enabled: 0, shared_at: null });
  updateVersioned(db, 'cats', { id, ownerId: user.id, version: cat.row_version }, changes);
  logAudit(db, { ownerId: user.id, entityType: 'cat', entityId: id, action: archived ? 'ARCHIVE' : 'UNARCHIVE', beforeObj: { name: cat.name, share_enabled: cat.share_enabled } });
  return { cat: loadCat(db, user, id, today) };
}

export function deleteCat({ db, user, id, body, uploadsDir, afterCommit }) {
  const cat = findCat(db, user.id, id);
  checkVersion(cat, body.expected_version);
  const blockers = deleteBlockers(db, id);
  if (blockers.length > 0) {
    fail(`Cannot delete a cat that has ${blockers.join(', ').replace(/, ([^,]*)$/, ' and $1')}. Archive it instead, so those records stay complete.`,
      409, 'IN_USE', { details: { blockers } });
  }
  db.prepare('DELETE FROM cats WHERE id = ? AND owner_id = ?').run(id, user.id);
  logAudit(db, { ownerId: user.id, entityType: 'cat', entityId: id, action: 'DELETE', beforeObj: audited(cat) });
  afterCommit.push(() => removePhotoFile(uploadsDir, cat.photo_path));
  return { ok: true };
}

// ---------- Photo ----------

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

function removePhotoFile(uploadsDir, photoPath) {
  if (photoPath?.startsWith('/uploads/')) fs.rmSync(path.join(uploadsDir, path.basename(photoPath)), { force: true });
}

/** Decodes the photo and writes a clean copy, so the version people see never carries its location. */
export async function preparePhoto({ db, owner, id, body, uploadsDir }) {
  findCat(db, owner, id);
  const upload = readUpload(body, {
    maxBytes: MAX_PHOTO_BYTES,
    missing: 'Image filename and base64 payload are required.',
    tooLarge: 'Image exceeds the 5 MB file size limit.',
    wrongType: 'Invalid image file. Only genuine JPEG, PNG, or WebP files up to 5 MB are allowed.'
  });
  const copy = await cleanCopy(upload.buffer, upload);
  const name = randomName(copy.type);
  return { ...stageFiles(uploadsDir, [{ name, buffer: copy.buffer }]), name };
}

export function savePhoto({ db, owner, id, uploadsDir, prepared, afterCommit }) {
  const cat = findCat(db, owner, id);
  const photoPath = `/uploads/${prepared.name}`;
  // A photo is changed on its own, so a profile form that is open at the same time stays valid
  db.prepare('UPDATE cats SET photo_path = ?, updated_at = ? WHERE id = ? AND owner_id = ?').run(photoPath, nowIso(db), id, owner);
  logAudit(db, { ownerId: owner, entityType: 'cat', entityId: id, action: 'UPDATE', note: 'Photo changed' });
  prepared.keep();
  afterCommit.push(() => removePhotoFile(uploadsDir, cat.photo_path));
  return { photo_path: photoPath };
}

export function deletePhoto({ db, owner, id, uploadsDir, afterCommit }) {
  const cat = findCat(db, owner, id);
  db.prepare('UPDATE cats SET photo_path = NULL, updated_at = ? WHERE id = ? AND owner_id = ?').run(nowIso(db), id, owner);
  if (cat.photo_path) logAudit(db, { ownerId: owner, entityType: 'cat', entityId: id, action: 'UPDATE', note: 'Photo removed' });
  afterCommit.push(() => removePhotoFile(uploadsDir, cat.photo_path));
  return { photo_path: null };
}

// ---------- Care history ----------

export function listHealth(db, ownerId, id) {
  findCat(db, ownerId, id);
  return db.prepare('SELECT * FROM health_logs WHERE cat_id = ? AND owner_id = ? ORDER BY administered_date DESC, id DESC').all(id, ownerId);
}

function parseHealth(body, cat, today, existing = null) {
  if (['weight', 'weight_kg', 'weight_grams'].some((k) => body[k] !== undefined)) fail('Weight logs are not supported in Furvice.');
  const pick = (field, maxLen) => (body[field] !== undefined ? cleanText(body[field], maxLen) : existing?.[field] ?? '');
  const row = {
    log_type: pick('log_type', 32), title: pick('title', 120), administered_date: pick('administered_date', 20),
    next_due_date: body.next_due_date !== undefined ? cleanText(body.next_due_date, 20) || null : existing?.next_due_date ?? null, notes: pick('notes', 400)
  };
  if (!VALID_HEALTH_LOG_TYPES.includes(row.log_type)) failField('log_type', 'Health log type must be Vaccination, Deworming, or Vet Checkup.');
  if (!row.title) failField('title', 'Health log title is required.');
  if (!isValidIsoDate(row.administered_date)) failField('administered_date', 'Invalid administered date.');
  if (row.administered_date > today) failField('administered_date', 'Health log date cannot be in the future.');
  if (row.administered_date < cat.birth_date) failField('administered_date', 'Health log date cannot be before the cat birth date.');
  if (row.next_due_date !== null) {
    if (!isValidIsoDate(row.next_due_date)) failField('next_due_date', 'Invalid next due date.');
    if (row.next_due_date < row.administered_date) failField('next_due_date', 'Next due date cannot be earlier than the administered date.');
  }
  return row;
}

const findLog = (db, ownerId, catId, id) => db.prepare('SELECT * FROM health_logs WHERE id = ? AND cat_id = ? AND owner_id = ?').get(id, catId, ownerId)
  || fail('Health log not found.', 404);

export function addHealth(db, ownerId, catId, body, today) {
  const row = parseHealth(body, findCat(db, ownerId, catId), today);
  const id = insertRow(db, 'health_logs', { cat_id: catId, owner_id: ownerId, ...row, created_at: nowIso(db) });
  logAudit(db, { ownerId, entityType: 'health_log', entityId: id, action: 'CREATE', afterObj: { cat_id: catId, ...row } });
  return { log: findLog(db, ownerId, catId, id) };
}

export function updateHealth(db, ownerId, catId, id, body, today) {
  const cat = findCat(db, ownerId, catId);
  const existing = findLog(db, ownerId, catId, id);
  checkVersion(existing, body.expected_version);
  updateVersioned(db, 'health_logs', { id, ownerId, version: existing.row_version }, parseHealth(body, cat, today, existing));
  const log = findLog(db, ownerId, catId, id);
  const moved = existing.next_due_date !== log.next_due_date;
  logAudit(db, {
    ownerId, entityType: 'health_log', entityId: id, action: 'UPDATE', beforeObj: existing, afterObj: log,
    note: moved ? `Next due date: ${existing.next_due_date || 'none'} to ${log.next_due_date || 'none'}` : ''
  });
  return { log };
}

export function deleteHealth(db, ownerId, catId, id, body) {
  const existing = findLog(db, ownerId, catId, id);
  checkVersion(existing, body.expected_version);
  db.prepare('DELETE FROM health_logs WHERE id = ?').run(id);
  logAudit(db, { ownerId, entityType: 'health_log', entityId: id, action: 'DELETE', beforeObj: existing });
  return { ok: true };
}

// ---------- Sharing ----------

/** Turns the link on, or replaces it. The old link stops working the moment a new one is made. */
export function shareCat(db, ownerId, id, body) {
  const cat = findCat(db, ownerId, id);
  if (cat.is_archived) fail('This cat is archived. Bring it back before sharing it.', 409, 'STATE_CONFLICT');
  const regenerate = Boolean(body.regenerate);
  const token = !cat.share_token || regenerate ? crypto.randomBytes(16).toString('hex') : cat.share_token;
  const now = nowIso(db);
  db.prepare('UPDATE cats SET share_token = ?, share_enabled = 1, shared_at = ?, updated_at = ? WHERE id = ? AND owner_id = ?').run(token, now, now, id, ownerId);
  logAudit(db, {
    ownerId, entityType: 'cat', entityId: id, action: 'UPDATE', beforeObj: { share_enabled: cat.share_enabled }, afterObj: { share_enabled: 1 },
    note: regenerate ? 'Regenerated shareable cat card link' : 'Enabled shareable cat card link'
  });
  return { share_token: token, share_enabled: 1, shared_at: now, share_path: `/card/${token}` };
}

export function unshareCat(db, ownerId, id) {
  const cat = findCat(db, ownerId, id);
  db.prepare('UPDATE cats SET share_token = NULL, share_enabled = 0, shared_at = NULL, updated_at = ? WHERE id = ? AND owner_id = ?').run(nowIso(db), id, ownerId);
  logAudit(db, {
    ownerId, entityType: 'cat', entityId: id, action: 'UPDATE', beforeObj: { share_enabled: cat.share_enabled }, afterObj: { share_enabled: 0 },
    note: 'Revoked shareable cat card link'
  });
  return { share_token: null, share_enabled: 0 };
}

/** The card exactly as the link shows it, whether or not it is shared yet. */
export function previewCard(db, ownerId, id, today) {
  const row = findCard(db, 'c.id = ? AND c.owner_id = ?', id, ownerId) || fail('Cat profile not found.', 404);
  return { card: sharedCard(db, row, today), share_enabled: row.share_enabled };
}

// ---------- Record sheet ----------

/** A sheet to hand over with a cat. Prices and private medical notes are left out on purpose. */
export function exportCat(db, ownerId, id, today) {
  const row = db.prepare(`
    SELECT c.*, u.display_name AS owner_display_name, u.cattery_name FROM cats c JOIN users u ON u.id = c.owner_id WHERE c.id = ? AND c.owner_id = ?
  `).get(id, ownerId) || fail('Cat profile not found.', 404);
  for (const key of parseUnknownFields(row.unknown_fields)) {
    if (UNKNOWN_FIELD_COLUMNS[key] in row) row[UNKNOWN_FIELD_COLUMNS[key]] = 'Unknown';
  }
  return {
    exported_at: nowIso(db),
    exported_on: today,
    cattery_name: row.cattery_name,
    owner: row.owner_display_name,
    name: row.name,
    breed: row.breed_name,
    color: row.color,
    sex: row.sex,
    birth_date: row.birth_date,
    age_label: computeAge(row.birth_date, today).label,
    status: row.status,
    mother: row.mother_label,
    father: row.father_label,
    pedigree_info: row.pedigree_info,
    personality: row.personality,
    vaccination_summary: row.vaccination_summary,
    deworming_summary: row.deworming_summary,
    diet: row.diet,
    registration_papers: row.registration_papers,
    health_schedule: db.prepare(`
      SELECT log_type, title, administered_date, next_due_date FROM health_logs
      WHERE cat_id = ? AND owner_id = ? AND log_type IN ('Vaccination', 'Deworming') ORDER BY administered_date DESC
    `).all(id, ownerId)
  };
}
