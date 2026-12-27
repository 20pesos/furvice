import crypto from 'node:crypto';
import { nowIso } from '../clock.js';
import { withTransaction } from '../db.js';
import { fail } from '../errors.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MISSING_CONTEXT = 'This page is out of date and cannot save safely. Reload it and try again.';

// The same content always gives the same text, whatever order the keys were sent in
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export const fingerprint = (payload) => crypto.createHash('sha256').update(canonical(payload)).digest('hex');

/** Reads the Idempotency-Key header. A missing key is only accepted where `required` is false. */
export function operationKey(req, required = true) {
  const key = String(req.headers['idempotency-key'] || '').trim().toLowerCase();
  if (UUID.test(key)) return key;
  if (key || required) fail(MISSING_CONTEXT, 400, 'MISSING_SAVE_CONTEXT');
  return null;
}

/** The stored answer of an operation that already succeeded, or null. The same key with other content is refused. */
export function findReceipt(db, { ownerId, operation, key, print }) {
  const row = db.prepare(`
    SELECT payload_fingerprint, response_status, result_json FROM operation_receipts
    WHERE owner_id = ? AND operation = ? AND operation_key = ?
  `).get(ownerId, operation, key);
  if (!row) return null;
  if (row.payload_fingerprint !== print) {
    fail('This save was already completed with different details. Check your records before saving again.', 409, 'KEY_REUSED');
  }
  return { status: row.response_status, result: JSON.parse(row.result_json), replayed: true };
}

/**
 * Runs one owner action in one database transaction, together with its receipt. A repeat of the same
 * request returns the first answer and changes nothing. If `run` throws, nothing at all is kept.
 */
export function runOperation(db, { ownerId, operation, key, payload, status = 200 }, run) {
  const print = key ? fingerprint(payload) : null;
  return withTransaction(db, () => {
    if (key) {
      const earlier = findReceipt(db, { ownerId, operation, key, print });
      if (earlier) return earlier;
    }
    const result = run();
    if (key) {
      db.prepare(`
        INSERT INTO operation_receipts (owner_id, operation, operation_key, payload_fingerprint, response_status, result_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(ownerId, operation, key, print, status, JSON.stringify(result), nowIso(db));
    }
    return { status, result, replayed: false };
  });
}

// ---------- Versions: an edit names the version it was based on ----------

const stale = (current) => fail(
  'This changed somewhere else since you opened it. Reload the latest version, or keep your draft and compare.',
  409, 'STALE_RECORD', { details: { current_version: current } }
);

/** Checks `expected` (from the form) against a loaded row. */
export function checkVersion(row, expected) {
  const version = Number(expected);
  if (expected === undefined || expected === null || !Number.isInteger(version)) fail(MISSING_CONTEXT, 400, 'MISSING_SAVE_CONTEXT');
  if (row.row_version !== version) stale(row.row_version);
}

/** Updates one owned row and moves its version on. Refused when the stored version is not `version`. */
export function updateVersioned(db, table, { id, ownerId, version }, changes) {
  const cols = Object.keys(changes);
  const res = db.prepare(`
    UPDATE ${table} SET ${cols.map((c) => `${c} = ?, `).join('')}row_version = row_version + 1
    WHERE id = ? AND owner_id = ? AND row_version = ?
  `).run(...Object.values(changes), id, ownerId, version);
  if (Number(res.changes) !== 1) stale(null);
  return version + 1;
}

export function insertRow(db, table, row) {
  const cols = Object.keys(row);
  return Number(db.prepare(`
    INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
  `).run(...Object.values(row)).lastInsertRowid);
}

export function findOwned(db, table, ownerId, id, what) {
  return db.prepare(`SELECT * FROM ${table} WHERE id = ? AND owner_id = ?`).get(id, ownerId)
    || fail(`That ${what} was not found.`, 404);
}
