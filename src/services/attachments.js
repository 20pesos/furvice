import fs from 'node:fs';
import path from 'node:path';
import { nowFor, nowIso } from '../clock.js';
import { logAudit } from '../db.js';
import { fail } from '../errors.js';
import { cleanCopy, randomName, readUpload, stageFiles } from './images.js';
import { findEntry } from './entries.js';
import { findReceipt, fingerprint, insertRow } from './operations.js';

// Receipts live in a folder that is never served directly. Each picture is kept twice: the original,
// for reading small print, and an upright copy without location data, which is what the screens show.

const MAX_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS = 10;
export const receiptsDir = (uploadsDir) => path.join(uploadsDir, 'receipts');

const SLOT = /^[A-Za-z0-9-]{8,64}$/;

function checkRoom(db, ownerId, txId) {
  const tx = findEntry(db, ownerId, txId);
  if (tx.split_parent_id !== null) fail('Receipts of a split expense stay with the original. Open the original to add one.', 409, 'SOURCE_PROTECTED');
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM transaction_attachments WHERE transaction_id = ?').get(txId);
  if (n >= MAX_ATTACHMENTS) fail(`An entry can have up to ${MAX_ATTACHMENTS} images.`);
}

const bySlot = (db, ownerId, slot) => (slot ? db.prepare('SELECT * FROM transaction_attachments WHERE owner_id = ? AND slot_key = ?').get(ownerId, slot) : null);

const slotOf = (body) => {
  if (body.slot_key === undefined || body.slot_key === null) return null;
  return typeof body.slot_key === 'string' && SLOT.test(body.slot_key) ? body.slot_key : fail('This upload is not valid. Choose the image again.');
};

const view = (a) => ({ id: a.id, original_name: a.original_name, size_bytes: a.size_bytes, width: a.width, height: a.height, slot_key: a.slot_key });

/** Decodes and stages the picture before the database transaction starts. */
export async function prepareAttachment({ db, owner, id, body, uploadsDir }, saved) {
  // The same upload again: the stored answer is used and nothing needs decoding
  if (bySlot(db, owner, slotOf(body))) return null;
  if (saved.key && findReceipt(db, { ownerId: owner, operation: saved.operation, key: saved.key, print: fingerprint(saved.payload) })) return null;
  checkRoom(db, owner, id);
  const upload = readUpload(body, {
    maxBytes: MAX_BYTES,
    missing: 'Choose an image to attach.',
    tooLarge: 'Images can be up to 10 MB each.',
    wrongType: 'Only JPEG, PNG, or WebP images can be attached.'
  });
  const preview = await cleanCopy(upload.buffer, upload);
  const names = { stored_name: randomName(upload.type), preview_name: randomName(preview.type) };
  const files = stageFiles(receiptsDir(uploadsDir), [{ name: names.stored_name, buffer: upload.buffer }, { name: names.preview_name, buffer: preview.buffer }]);
  return { ...files, names, filename: upload.filename, size: upload.buffer.length, width: preview.width, height: preview.height };
}

export function saveAttachment({ db, owner, id, body, prepared }) {
  const slot = slotOf(body);
  const earlier = bySlot(db, owner, slot);
  if (earlier) {
    prepared?.discard();
    return earlier.transaction_id === id ? { attachment: view(earlier) } : fail('This upload was already used for another entry.', 409, 'KEY_REUSED');
  }
  checkRoom(db, owner, id);
  const row = {
    transaction_id: id, owner_id: owner, ...prepared.names, original_name: prepared.filename, size_bytes: prepared.size,
    width: prepared.width, height: prepared.height, slot_key: slot, created_at: nowIso(db)
  };
  const attachmentId = insertRow(db, 'transaction_attachments', row);
  logAudit(db, { ownerId: owner, entityType: 'receipt', entityId: attachmentId, action: 'CREATE', afterObj: { transaction_id: id, name: prepared.filename } });
  prepared.keep(); // still inside the transaction: if the files cannot be placed, the row is not kept either
  return { attachment: view({ ...row, id: attachmentId }) };
}

export function findAttachment(db, ownerId, id) {
  return db.prepare('SELECT * FROM transaction_attachments WHERE id = ? AND owner_id = ?').get(id, ownerId) || fail('Attachment not found.', 404);
}

/** The file to send: the clean copy, or the original when it is asked for (or is all there is). */
export function attachmentFile(db, ownerId, id, original) {
  const a = findAttachment(db, ownerId, id);
  return { name: original || !a.preview_name ? a.stored_name : a.preview_name, originalName: a.original_name };
}

export function deleteAttachment({ db, owner, id, uploadsDir, afterCommit }) {
  const a = findAttachment(db, owner, id);
  db.prepare('DELETE FROM transaction_attachments WHERE id = ?').run(id);
  logAudit(db, { ownerId: owner, entityType: 'receipt', entityId: id, action: 'DELETE', beforeObj: { transaction_id: a.transaction_id, name: a.original_name } });
  afterCommit.push(() => {
    for (const name of [a.stored_name, a.preview_name]) if (name) fs.rmSync(path.join(receiptsDir(uploadsDir), name), { force: true });
  });
  return { ok: true };
}

/**
 * Removes receipt files nothing refers to: leftovers of an interrupted upload, or a file whose row
 * was deleted just before the server stopped. Only files older than a day are touched.
 */
export function cleanReceiptFolder(db, uploadsDir, { dryRun = false } = {}) {
  const dir = receiptsDir(uploadsDir);
  if (!fs.existsSync(dir)) return { removed: [] };
  const known = new Set(db.prepare('SELECT stored_name, preview_name FROM transaction_attachments').all().flatMap((a) => [a.stored_name, a.preview_name]));
  const cutoff = nowFor(db).getTime() - 24 * 60 * 60 * 1000;
  const removed = fs.readdirSync(dir).filter((name) => !known.has(name) && fs.statSync(path.join(dir, name)).isFile() && fs.statSync(path.join(dir, name)).mtimeMs < cutoff);
  if (!dryRun) removed.forEach((name) => fs.rmSync(path.join(dir, name), { force: true }));
  return { removed };
}
