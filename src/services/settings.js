import { getUserById, publicUser } from '../auth.js';
import { fail, failField } from '../errors.js';
import { logAudit } from '../db.js';
import { cleanText } from '../validators.js';
import { checkVersion } from './operations.js';

const RANGES = {
  rehoming_min_days: [30, 365, 'Minimum rehoming age must be between 30 and 365 days.'],
  food_refill_days: [1, 180, 'Food refill interval must be between 1 and 180 days.'],
  litter_refill_days: [1, 180, 'Potty litter refill interval must be between 1 and 180 days.']
};
const TEXTS = { pickup_area_note: 160, contact_messenger: 160, contact_phone: 64 };

export function saveSettings(db, user, body) {
  if (body.role !== undefined && body.role !== user.role) fail('Users cannot change their own role.', 403);
  checkVersion(user, body.expected_version);
  const row = {};
  for (const [field, message] of [['display_name', 'Display name cannot be blank.'], ['cattery_name', 'Cattery name cannot be blank.']]) {
    if (body[field] !== undefined) row[field] = cleanText(body[field], 100) || failField(field, message);
  }
  for (const [field, [min, max, message]] of Object.entries(RANGES)) {
    if (body[field] === undefined) continue;
    const days = Number(body[field]);
    row[field] = Number.isInteger(days) && days >= min && days <= max ? days : failField(field, message);
  }
  if (body.strict_rehoming_age !== undefined) row.strict_rehoming_age = body.strict_rehoming_age ? 1 : 0;
  for (const [field, max] of Object.entries(TEXTS)) if (body[field] !== undefined) row[field] = cleanText(body[field], max);

  const res = db.prepare(`UPDATE users SET ${Object.keys(row).map((c) => `${c} = ?, `).join('')}row_version = row_version + 1 WHERE id = ? AND row_version = ?`)
    .run(...Object.values(row), user.id, user.row_version);
  if (Number(res.changes) !== 1) fail('Your settings changed somewhere else. Reload and try again.', 409, 'STALE_RECORD');
  const before = Object.fromEntries(Object.keys(row).map((k) => [k, user[k]]));
  logAudit(db, { ownerId: user.id, entityType: 'settings', entityId: user.id, action: 'UPDATE', beforeObj: before, afterObj: row });
  return publicUser(db, getUserById(db, user.id));
}
