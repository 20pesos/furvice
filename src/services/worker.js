import { nowFor, nowIso } from '../clock.js';
import { withTransaction } from '../db.js';
import { settleDue } from './plans.js';

// Recording due automatic payments without anyone opening Furvice is optional. The command in
// scripts/worker.js uses exactly the same service as the screens do.

const NAME = 'settle';

/** Whether a worker is really running right now, judged by its last successful round. */
export function workerStatus(db) {
  const row = db.prepare('SELECT * FROM worker_status WHERE name = ?').get(NAME);
  if (!row?.last_success_at) return { running: false, last_success_at: row?.last_success_at ?? null };
  const age = (nowFor(db).getTime() - Date.parse(row.last_success_at)) / 1000;
  return { running: age < row.interval_seconds * 3, interval_seconds: row.interval_seconds, last_success_at: row.last_success_at, last_error: row.last_error };
}

/** One round over every active owner, each in batches of their own. One owner's problem does not stop the others. */
export function runWorkerRound(db, intervalSeconds) {
  db.prepare(`
    INSERT INTO worker_status (name, interval_seconds, last_started_at) VALUES (?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET interval_seconds = excluded.interval_seconds, last_started_at = excluded.last_started_at
  `).run(NAME, intervalSeconds, nowIso(db));
  const totals = { owners: 0, processed: 0, failed: 0 };
  let problem = '';
  for (const { id } of db.prepare("SELECT id FROM users WHERE role = 'owner' AND is_active = 1 ORDER BY id").all()) {
    totals.owners += 1;
    try {
      let cursor = null;
      do {
        const batch = withTransaction(db, () => settleDue(db, id, { cursor }));
        totals.processed += batch.processed;
        totals.failed += batch.failed;
        cursor = batch.cursor;
      } while (cursor);
    } catch (err) {
      problem = err.message;
    }
  }
  if (problem) db.prepare('UPDATE worker_status SET last_error = ? WHERE name = ?').run(problem.slice(0, 200), NAME);
  else db.prepare("UPDATE worker_status SET last_success_at = ?, last_error = '' WHERE name = ?").run(nowIso(db), NAME);
  return { ...totals, error: problem || null };
}
