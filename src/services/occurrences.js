import { nowIso } from '../clock.js';
import { slotDate, slotsUntil } from '../schedule.js';
import { addDaysIso } from '../validators.js';

// Pending dates are written this far ahead. Later ones are worked out when a report needs them.
export const HORIZON_DAYS = 60;

/** The schedule in force for a plan: the anchor date, how it repeats, and where generation got to. */
export const currentRevision = (db, planId) => db.prepare(`
  SELECT * FROM plan_schedule_revisions WHERE plan_id = ? AND retired_at IS NULL ORDER BY revision DESC LIMIT 1
`).get(planId);

export function addOccurrenceEvent(db, occurrence, event, detail = {}, transactionId = null) {
  db.prepare(`
    INSERT INTO occurrence_events (owner_id, plan_id, occurrence_id, event, detail_json, transaction_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(occurrence.owner_id, occurrence.plan_id, occurrence.id ?? null, event, JSON.stringify(detail), transactionId, nowIso(db));
}

const revisionSchedule = (rev) => ({ ...rev, start_date: rev.anchor_date });

/**
 * Writes the pending dates of a plan up to `until`, and always at least the next one.
 * A date that already has a row is never created again: a recorded or skipped one counts as
 * handled, and one cancelled by an earlier schedule change is brought back.
 */
export function materializeOccurrences(db, plan, until, limit = 800) {
  const rev = currentRevision(db, plan.id);
  if (!rev || plan.is_paused || plan.retired_at) return 0;
  const schedule = revisionSchedule(rev);
  const slots = slotsUntil(schedule, rev.next_ordinal, until, limit);
  const hasPending = db.prepare("SELECT 1 FROM planned_occurrences WHERE plan_id = ? AND state = 'Pending' LIMIT 1").get(plan.id);
  const now = nowIso(db);
  const existing = db.prepare('SELECT * FROM planned_occurrences WHERE plan_id = ? AND original_due_date = ?');
  const insert = db.prepare(`
    INSERT INTO planned_occurrences (owner_id, plan_id, revision, ordinal, original_due_date, effective_due_date, state, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?, ?)
  `);
  const revive = db.prepare(`
    UPDATE planned_occurrences SET state = 'Pending', revision = ?, ordinal = ?, effective_due_date = original_due_date,
      handled_at = NULL, last_error = '', last_error_code = '', updated_at = ?, row_version = row_version + 1
    WHERE id = ?
  `);

  let created = 0;
  let next = rev.next_ordinal;
  const write = ({ ordinal, date }) => {
    next = ordinal + 1;
    const row = existing.get(plan.id, date);
    if (!row) insert.run(plan.owner_id, plan.id, rev.revision, ordinal, date, date, now, now);
    else if (row.state === 'Cancelled') {
      revive.run(rev.revision, ordinal, now, row.id);
      addOccurrenceEvent(db, row, 'Reactivated', { revision: rev.revision });
    } else return; // already recorded, skipped or waiting
    created += 1;
  };
  slots.forEach(write);
  // Nothing due soon: still write the next one, so it can be seen and acted on
  for (let guard = 0; created === 0 && !hasPending && guard < 800; guard++) {
    const date = slotDate(schedule, next);
    if (!date) break;
    write({ ordinal: next, date });
  }
  if (next !== rev.next_ordinal) {
    db.prepare('UPDATE plan_schedule_revisions SET next_ordinal = ? WHERE id = ?').run(next, rev.id);
  }
  return created;
}

export const horizonFrom = (today) => addDaysIso(today, HORIZON_DAYS);

/** Dates after the written ones, for reports that look further ahead. Reads only. */
export function futureSlots(db, plan, until) {
  const rev = currentRevision(db, plan.id);
  if (!rev || plan.is_paused || plan.retired_at) return [];
  const handled = new Set(db.prepare("SELECT original_due_date AS d FROM planned_occurrences WHERE plan_id = ? AND state != 'Cancelled'")
    .all(plan.id).map((r) => r.d));
  return slotsUntil(revisionSchedule(rev), rev.next_ordinal, until).filter((s) => !handled.has(s.date));
}
