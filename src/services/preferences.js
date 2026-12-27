import { DEFAULT_TIME_ZONE, isValidTimeZone, nowIso } from '../clock.js';
import { fail, failField, positiveId } from '../errors.js';
import { checkVersion } from './operations.js';

/** What a reminder can be about. Everything is shown until the owner turns a type off. */
export const REMINDER_TYPES = ['health', 'payments', 'follow_ups', 'releases', 'supplies', 'planned', 'debts', 'low_balance', 'budgets'];

const parsePrefs = (raw) => {
  let stored = {};
  try {
    stored = JSON.parse(raw) || {};
  } catch {
    // unreadable preferences fall back to showing everything
  }
  return Object.fromEntries(REMINDER_TYPES.map((type) => [type, stored[type] !== false]));
};

export function loadPreferences(db, ownerId) {
  const row = db.prepare('SELECT * FROM owner_preferences WHERE owner_id = ?').get(ownerId);
  return {
    timezone: row?.timezone || DEFAULT_TIME_ZONE,
    hide_amounts: row?.hide_amounts === 1,
    reminders: parsePrefs(row?.reminder_prefs),
    last_account_id: row?.last_account_id ?? null,
    current_account_id: row?.current_account_id ?? null, // null means all accounts together
    row_version: row?.row_version ?? 0
  };
}

/** Display choices only: nothing here changes a record, a report or who can see what. */
export function savePreferences(db, ownerId, body) {
  const current = loadPreferences(db, ownerId);
  if (body.expected_version !== undefined) checkVersion(current, body.expected_version);
  const next = { ...current };
  if (body.timezone !== undefined) next.timezone = isValidTimeZone(body.timezone) ? body.timezone : failField('timezone', 'Choose a valid time zone, such as Asia/Manila.');
  if (body.hide_amounts !== undefined) next.hide_amounts = Boolean(body.hide_amounts);
  if (body.reminders !== undefined) {
    if (!body.reminders || typeof body.reminders !== 'object') fail('Reminder choices must be sent as an object.');
    for (const [type, shown] of Object.entries(body.reminders)) {
      if (!REMINDER_TYPES.includes(type)) fail('Unknown reminder type.');
      next.reminders = { ...next.reminders, [type]: Boolean(shown) };
    }
  }
  const ownAccount = (id) => db.prepare('SELECT id FROM accounts WHERE id = ? AND owner_id = ?').get(positiveId(id), ownerId)?.id ?? fail('That account was not found.', 404);
  if (body.last_account_id !== undefined) next.last_account_id = ownAccount(body.last_account_id);
  if (body.current_account_id !== undefined) next.current_account_id = body.current_account_id === null ? null : ownAccount(body.current_account_id);
  db.prepare(`
    INSERT INTO owner_preferences (owner_id, timezone, hide_amounts, reminder_prefs, last_account_id, current_account_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(owner_id) DO UPDATE SET timezone = excluded.timezone, hide_amounts = excluded.hide_amounts, reminder_prefs = excluded.reminder_prefs,
      last_account_id = excluded.last_account_id, current_account_id = excluded.current_account_id, updated_at = excluded.updated_at, row_version = row_version + 1
  `).run(ownerId, next.timezone, next.hide_amounts ? 1 : 0, JSON.stringify(next.reminders), next.last_account_id, next.current_account_id, nowIso(db));
  return loadPreferences(db, ownerId);
}
