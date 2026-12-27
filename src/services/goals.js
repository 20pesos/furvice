import { nowIso } from '../clock.js';
import { logAudit } from '../db.js';
import { failField } from '../errors.js';
import { roundHalfUp, sum, toCentavos, toPhp } from '../money.js';
import { addDaysIso, cleanText, daysBetween } from '../validators.js';
import { anyAmount, optionalDate, positiveAmount } from './entries.js';
import { checkVersion, findOwned, insertRow, updateVersioned } from './operations.js';

// A goal is a note of what is set aside. Saving toward it never moves money between accounts.

const DAYS_PER_MONTH = 30.4375;

function goalView(db, goal, today) {
  const savings = db.prepare('SELECT * FROM goal_savings WHERE goal_id = ? ORDER BY saved_date DESC, id DESC').all(goal.id);
  const saved = sum(savings, (s) => toCentavos(s.amount_php));
  const target = toCentavos(goal.target_php);
  const left = Math.max(0, target - saved);
  // What was there at the start says nothing about how fast it grows
  const added = savings.filter((s) => !s.is_start);
  const first = added.length > 0 ? added.at(-1).saved_date : today;
  const perDay = sum(added, (s) => toCentavos(s.amount_php)) / Math.max(30, daysBetween(first, today) + 1);
  const days = left > 0 && perDay > 0 ? Math.ceil(left / perDay) : null;
  return {
    ...goal,
    savings,
    saved_php: toPhp(saved),
    left_php: toPhp(left),
    over_php: toPhp(Math.max(0, saved - target)),
    expected_date: days !== null && days < 36500 ? addDaysIso(today, days) : null,
    needed_per_month_php: left > 0 && goal.target_date && goal.target_date > today
      ? toPhp(roundHalfUp(Math.min(left, (left / daysBetween(today, goal.target_date)) * DAYS_PER_MONTH)))
      : null
  };
}

const EVENT_WORDS = { CREATE: 'Goal created', UPDATE: 'Details changed' };

export function listGoals(db, ownerId, today) {
  return db.prepare("SELECT * FROM goals WHERE owner_id = ? ORDER BY CASE status WHEN 'Active' THEN 0 WHEN 'Paused' THEN 1 ELSE 2 END, id")
    .all(ownerId).map((g) => {
      const view = goalView(db, g, today);
      const changes = db.prepare(`
        SELECT id, action, before_json, after_json, created_at FROM audit_logs
        WHERE owner_id = ? AND entity_type = 'goal' AND entity_id = ? AND action IN ('CREATE', 'UPDATE') ORDER BY id DESC LIMIT 30
      `).all(ownerId, g.id).map((e) => {
        const [before, after] = [e.before_json, e.after_json].map((j) => JSON.parse(j || 'null') || {});
        return { id: e.id, created_at: e.created_at, what: after.status && before.status && after.status !== before.status ? `Now ${after.status.toLowerCase()}` : EVENT_WORDS[e.action] };
      });
      return { ...view, events: changes };
    });
}

const goalRow = (body) => ({
  name: cleanText(body.name, 80) || failField('name', 'Say what you are saving for.'),
  target_php: toPhp(positiveAmount(body.target_php, 'target_php', 'Enter a target greater than zero.')),
  target_date: optionalDate(body.target_date, 'target_date', 'Choose a valid target date.'),
  note: cleanText(body.note, 240)
});

export function createGoal(db, ownerId, body, today) {
  const row = goalRow(body);
  const blank = body.saved_php === undefined || body.saved_php === null || body.saved_php === '';
  const saved = blank ? 0 : anyAmount(body.saved_php, 'saved_php', 'Enter a valid saved amount.');
  const id = insertRow(db, 'goals', { owner_id: ownerId, ...row, created_at: nowIso(db) });
  if (saved > 0) insertRow(db, 'goal_savings', { goal_id: id, amount_php: toPhp(saved), saved_date: today, is_start: 1 });
  logAudit(db, { ownerId, entityType: 'goal', entityId: id, action: 'CREATE', afterObj: row, note: `Goal: ${row.name}` });
  return { id, row_version: 1 };
}

export function updateGoal(db, ownerId, id, body) {
  const goal = findOwned(db, 'goals', ownerId, id, 'goal');
  checkVersion(goal, body.expected_version);
  const row = goalRow({ ...goal, ...body });
  if (body.status !== undefined) row.status = ['Active', 'Paused', 'Reached'].includes(body.status) ? body.status : failField('status', 'Unknown goal status.');
  const version = updateVersioned(db, 'goals', { id, ownerId, version: goal.row_version }, row);
  logAudit(db, { ownerId, entityType: 'goal', entityId: id, action: 'UPDATE', beforeObj: goal, afterObj: { ...goal, ...row }, note: `Goal: ${row.name}` });
  return { ok: true, row_version: version };
}

export function changeSavings(db, ownerId, id, body, today) {
  const goal = findOwned(db, 'goals', ownerId, id, 'goal');
  checkVersion(goal, body.expected_version);
  const cents = positiveAmount(body.amount_php);
  const saved = toCentavos(goalView(db, goal, today).saved_php);
  if (body.take_out && cents > saved) failField('amount_php', 'That is more than you have saved.');
  insertRow(db, 'goal_savings', { goal_id: id, amount_php: toPhp(body.take_out ? -cents : cents), saved_date: today, note: cleanText(body.note, 160) });
  const version = updateVersioned(db, 'goals', { id, ownerId, version: goal.row_version }, {});
  return { ok: true, row_version: version, saved_php: toPhp(saved + (body.take_out ? -cents : cents)) };
}

export function deleteGoal(db, ownerId, id, body) {
  const goal = findOwned(db, 'goals', ownerId, id, 'goal');
  checkVersion(goal, body.expected_version);
  db.prepare('DELETE FROM goals WHERE id = ?').run(id);
  logAudit(db, { ownerId, entityType: 'goal', entityId: id, action: 'DELETE', beforeObj: goal, note: `Goal: ${goal.name}` });
  return { ok: true };
}
