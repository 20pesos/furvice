import { nowIso, ownerToday } from '../clock.js';
import { logAudit } from '../db.js';
import { fail, failField } from '../errors.js';
import { toCentavos } from '../money.js';
import { addDaysIso, cleanText, daysBetween, isValidIsoDate } from '../validators.js';
import { createEntry, optionalDate, parseEntry, pastDate } from './entries.js';
import { addOccurrenceEvent, currentRevision, futureSlots, horizonFrom, materializeOccurrences } from './occurrences.js';
import { checkVersion, findOwned, insertRow, updateVersioned } from './operations.js';

const SCHEDULE_KEYS = ['frequency', 'every', 'start_date', 'end_date', 'end_count'];
const FREQUENCIES = ['Once', 'Daily', 'Weekly', 'Monthly', 'Yearly'];
export const SETTLE_LIMIT = 500;

// ---------- Saved entries, shared by templates and plans ----------

/** Checks an entry kept for later use. Its account, cats and labels are looked up again each time it is used. */
export function parseSavedEntry(db, ownerId, raw, today, { amountOptional = false } = {}) {
  const entry = raw && typeof raw === 'object' ? raw : {};
  const noAmount = amountOptional && (entry.amount_php === null || entry.amount_php === undefined || entry.amount_php === '');
  const parsed = parseEntry(db, ownerId, { ...entry, tx_date: today, tx_time: '', ...(noAmount ? { amount_php: 1 } : {}) }, { today });
  const { tx_date: _date, tx_time: _time, ...value } = parsed.value;
  return JSON.stringify({
    ...value,
    amount_php: noAmount ? null : value.amount_php,
    cat_id: value.grouping_mode === 'One Cat' ? parsed.catIds[0] : null,
    label_ids: parsed.labelIds || []
  });
}

/** What is wrong with a saved entry right now, or null when it can be used. */
export function savedEntryProblem(db, ownerId, entry, today) {
  try {
    parseEntry(db, ownerId, { ...entry, amount_php: entry.amount_php ?? 1, tx_date: today, tx_time: '' }, { today });
    return null;
  } catch (err) {
    if (!err.status) throw err;
    return { message: err.message, code: err.code, field: Object.keys(err.fields || {})[0] || null };
  }
}

// ---------- Reading ----------

function occurrenceView(o, today, plan) {
  return {
    id: o.id,
    plan_id: o.plan_id,
    original_due_date: o.original_due_date,
    effective_due_date: o.effective_due_date,
    state: o.state,
    is_legacy: o.is_legacy === 1,
    postponed: o.original_due_date !== o.effective_due_date,
    transaction_id: o.transaction_id,
    transaction_voided: o.transaction_id ? o.tx_void === 1 : false,
    needs_attention: o.state === 'Pending' && o.last_error !== '',
    last_error: o.last_error,
    last_error_code: o.last_error_code,
    handled_at: o.handled_at,
    days_until: o.state === 'Pending' ? daysBetween(today, o.effective_due_date) : null,
    paused: Boolean(plan?.is_paused) && o.state === 'Pending',
    row_version: o.row_version
  };
}

const OCCURRENCES = `
  SELECT o.*, t.is_void AS tx_void FROM planned_occurrences o LEFT JOIN transactions t ON t.id = o.transaction_id
`;

function planView(db, plan, accounts, today, { history = false } = {}) {
  const entry = JSON.parse(plan.entry);
  const pending = db.prepare(`${OCCURRENCES} WHERE o.plan_id = ? AND o.state = 'Pending' ORDER BY o.effective_due_date, o.original_due_date`)
    .all(plan.id).map((o) => occurrenceView(o, today, plan));
  const rev = currentRevision(db, plan.id);
  const next = pending[0] || null;
  // A paused plan still shows when it would continue
  const upcoming = next ? null : plan.retired_at ? null : futureSlots(db, { ...plan, is_paused: 0 }, '9999-01-01').slice(0, 1)[0];
  const problem = plan.retired_at || !(next || upcoming) ? null : savedEntryProblem(db, plan.owner_id, entry, today);
  return {
    ...plan,
    entry,
    frequency: rev.frequency,
    every: rev.every,
    start_date: rev.anchor_date,
    end_date: rev.end_date,
    end_count: rev.end_count,
    revision: rev.revision,
    account_name: accounts.get(entry.account_id) || '',
    next_date: next ? next.effective_due_date : upcoming ? upcoming.date : null,
    next_occurrence: next,
    days_until: next ? next.days_until : null,
    overdue_count: pending.filter((o) => o.effective_due_date < today).length,
    pending: pending.slice(0, 12),
    pending_count: pending.length,
    problem,
    needs_attention: pending.some((o) => o.needs_attention) || Boolean(problem),
    ...(history ? {
      history: db.prepare(`${OCCURRENCES} WHERE o.plan_id = ? AND o.state != 'Pending' ORDER BY o.original_due_date DESC LIMIT 60`)
        .all(plan.id).map((o) => occurrenceView(o, today, plan)),
      events: db.prepare('SELECT id, occurrence_id, event, detail_json, transaction_id, created_at FROM occurrence_events WHERE plan_id = ? ORDER BY id DESC LIMIT 60')
        .all(plan.id).map(({ detail_json: detail, ...e }) => ({ ...e, detail: JSON.parse(detail) }))
    } : {})
  };
}

const accountNames = (db, ownerId) => new Map(db.prepare('SELECT id, name FROM accounts WHERE owner_id = ?').all(ownerId).map((a) => [a.id, a.name]));

export function listPlans(db, ownerId, today, { includeRetired = false } = {}) {
  const accounts = accountNames(db, ownerId);
  return db.prepare(`SELECT * FROM planned_payments WHERE owner_id = ? ${includeRetired ? '' : 'AND retired_at IS NULL'} ORDER BY id`).all(ownerId)
    .map((p) => planView(db, p, accounts, today))
    .sort((a, b) => (a.next_date || '9999').localeCompare(b.next_date || '9999') || a.id - b.id);
}

export const planDetail = (db, ownerId, id, today) => planView(
  db, findOwned(db, 'planned_payments', ownerId, id, 'planned payment'), accountNames(db, ownerId), today, { history: true }
);

/**
 * Every planned date still waiting, up to `until`: the written ones and, for dates further ahead,
 * the ones the schedule would produce. Paused and finished plans are left out.
 */
export function pendingUntil(db, ownerId, until) {
  const plans = db.prepare('SELECT * FROM planned_payments WHERE owner_id = ? AND retired_at IS NULL AND is_paused = 0').all(ownerId);
  const written = db.prepare(`
    SELECT id, original_due_date, effective_due_date FROM planned_occurrences WHERE plan_id = ? AND state = 'Pending' AND effective_due_date <= ?
  `);
  const list = [];
  for (const plan of plans) {
    const entry = JSON.parse(plan.entry);
    const add = (id, original, due) => list.push({
      plan_id: plan.id, occurrence_id: id, name: plan.name, entry, cents: toCentavos(entry.amount_php), is_automatic: plan.is_automatic,
      original_due_date: original, date: due
    });
    for (const o of written.all(plan.id, until)) add(o.id, o.original_due_date, o.effective_due_date);
    for (const s of futureSlots(db, plan, until)) add(null, s.date, s.date);
  }
  return list.sort((a, b) => a.date.localeCompare(b.date) || a.plan_id - b.plan_id || a.original_due_date.localeCompare(b.original_due_date));
}

// ---------- Creating and editing ----------

function parseSchedule(body, today, current = null) {
  const pick = (key, dflt) => (body[key] !== undefined ? body[key] : current ? current[key] : dflt);
  const frequency = pick('frequency', 'Monthly');
  const every = Number(pick('every', 1));
  if (!FREQUENCIES.includes(frequency)) failField('frequency', 'Choose how often it repeats.');
  if (!Number.isInteger(every) || every < 1 || every > 99) failField('every', 'Repeat every 1 to 99.');
  const start = optionalDate(body.start_date ?? current?.next_date, 'start_date', 'Choose the next due date.') || failField('start_date', 'Choose the next due date.');
  if (start < addDaysIso(today, -31) && start !== current?.next_date) failField('start_date', 'The due date can be up to 31 days in the past.');
  const endDate = optionalDate(pick('end_date', null), 'end_date', 'Choose a valid end date.');
  if (endDate && endDate < start) failField('end_date', 'The end date must be on or after the next due date.');
  const rawCount = pick('end_count', null);
  const endCount = rawCount === null || rawCount === '' ? null : Number(rawCount);
  if (endCount !== null && (!Number.isInteger(endCount) || endCount < 1 || endCount > 999)) failField('end_count', 'Enter 1 to 999 payments.');
  return { frequency, every: frequency === 'Once' ? 1 : every, start_date: start, end_date: endDate, end_count: endCount };
}

function addRevision(db, planId, revision, s) {
  insertRow(db, 'plan_schedule_revisions', {
    plan_id: planId, revision, anchor_date: s.start_date, frequency: s.frequency, every: s.every, end_date: s.end_date, end_count: s.end_count,
    first_unhandled_ordinal: 0, next_ordinal: 0, effective_from: s.start_date, created_at: nowIso(db)
  });
}

// Buyer payments are recorded and verified in Reservations, so a plan cannot stand in for one
function parsePlanEntry(db, ownerId, raw, today) {
  const entry = parseSavedEntry(db, ownerId, raw, today);
  const { tx_type: type, category } = JSON.parse(entry);
  if (type === 'Income' && category !== 'Other Income') {
    failField('category', `${category} comes from a buyer. Record it in Reservations, or choose Other Income.`);
  }
  return entry;
}

export function createPlan(db, ownerId, body, today) {
  const entry = parsePlanEntry(db, ownerId, body.entry, today);
  const fields = JSON.parse(entry);
  const schedule = parseSchedule(body, today);
  const now = nowIso(db);
  const name = cleanText(body.name, 80) || cleanText(fields.description, 80) || fields.category;
  const id = insertRow(db, 'planned_payments', {
    owner_id: ownerId, name, entry, ...schedule, done_count: 0, is_automatic: body.is_automatic ? 1 : 0, created_at: now, updated_at: now
  });
  addRevision(db, id, 1, schedule);
  materializeOccurrences(db, findOwned(db, 'planned_payments', ownerId, id, 'planned payment'), horizonFrom(today));
  logAudit(db, { ownerId, entityType: 'planned payment', entityId: id, action: 'CREATE', afterObj: { name, ...schedule, amount_php: fields.amount_php }, note: `Planned payment: ${name}` });
  return { id, row_version: 1 };
}

const isSameSchedule = (a, b) => SCHEDULE_KEYS.every((k) => (a[k] ?? null) === (b[k] ?? null));

/** Changes a plan. Dates already recorded or skipped are never touched; waiting ones follow the new schedule. */
export function updatePlan(db, ownerId, id, body, today) {
  const plan = findOwned(db, 'planned_payments', ownerId, id, 'planned payment');
  if (plan.retired_at) fail('This planned payment was removed.', 409, 'RETIRED');
  checkVersion(plan, body.expected_version);
  const view = planView(db, plan, new Map(), today);
  const entry = body.entry !== undefined ? parsePlanEntry(db, ownerId, body.entry, today) : plan.entry;
  const fields = JSON.parse(entry);
  const name = body.name !== undefined ? cleanText(body.name, 80) || cleanText(fields.description, 80) || fields.category : plan.name;
  const changes = {
    name, entry, is_automatic: body.is_automatic === undefined ? plan.is_automatic : body.is_automatic ? 1 : 0, updated_at: nowIso(db)
  };

  let cancelled = [];
  if (SCHEDULE_KEYS.some((k) => body[k] !== undefined)) {
    const rev = currentRevision(db, id);
    // The form shows the next due date and how many payments are left, so an untouched form matches this
    const shown = {
      frequency: view.frequency, every: view.every, start_date: view.next_date, end_date: view.end_date,
      end_count: view.end_count === null ? null : Math.max(1, view.end_count - view.done_count)
    };
    const schedule = parseSchedule(body, today, { ...shown, next_date: view.next_date });
    if (!isSameSchedule(schedule, shown)) {
      const now = nowIso(db);
      const waiting = db.prepare("SELECT * FROM planned_occurrences WHERE plan_id = ? AND state = 'Pending'").all(id);
      for (const o of waiting) {
        db.prepare("UPDATE planned_occurrences SET state = 'Cancelled', handled_at = ?, updated_at = ?, row_version = row_version + 1 WHERE id = ?").run(now, now, o.id);
        addOccurrenceEvent(db, o, 'Superseded', { revision: rev.revision, reason: 'The schedule was changed.' });
      }
      cancelled = waiting.map((o) => o.effective_due_date);
      db.prepare('UPDATE plan_schedule_revisions SET retired_at = ? WHERE id = ?').run(now, rev.id);
      addRevision(db, id, rev.revision + 1, schedule);
      Object.assign(changes, schedule, { done_count: 0 });
    }
  }
  const version = updateVersioned(db, 'planned_payments', { id, ownerId, version: plan.row_version }, changes);
  materializeOccurrences(db, findOwned(db, 'planned_payments', ownerId, id, 'planned payment'), horizonFrom(today));
  // A corrected account, cat or group clears the old problem; the next attempt decides again
  if (entry !== plan.entry) {
    db.prepare("UPDATE planned_occurrences SET last_error = '', last_error_code = '' WHERE plan_id = ? AND state = 'Pending'").run(id);
  }
  logAudit(db, {
    ownerId, entityType: 'planned payment', entityId: id, action: 'UPDATE',
    beforeObj: { name: plan.name, entry: JSON.parse(plan.entry) }, afterObj: { name, entry: fields, replaced_dates: cancelled }, note: `Planned payment: ${name}`
  });
  return { ok: true, row_version: version, replaced_dates: cancelled };
}

export function setPaused(db, ownerId, id, body, paused, today) {
  const plan = findOwned(db, 'planned_payments', ownerId, id, 'planned payment');
  if (plan.retired_at) fail('This planned payment was removed.', 409, 'RETIRED');
  checkVersion(plan, body.expected_version);
  if (Boolean(plan.is_paused) === paused) fail(paused ? 'It is already paused.' : 'It is not paused.', 409);
  const version = updateVersioned(db, 'planned_payments', { id, ownerId, version: plan.row_version }, { is_paused: paused ? 1 : 0, updated_at: nowIso(db) });
  addOccurrenceEvent(db, { owner_id: ownerId, plan_id: id }, paused ? 'Paused' : 'Resumed');
  if (!paused) {
    const running = { ...plan, is_paused: 0 };
    materializeOccurrences(db, running, horizonFrom(today));
    // Dates that passed while it was paused are recorded later, unless the owner chose to skip them
    if (body.missed === 'skip') {
      const missed = db.prepare("SELECT * FROM planned_occurrences WHERE plan_id = ? AND state = 'Pending' AND effective_due_date < ?").all(id, today);
      for (const o of missed) {
        setOccurrence(db, o, { state: 'Skipped', handled_at: nowIso(db) });
        addOccurrenceEvent(db, o, 'Skipped', { reason: 'Passed while the plan was paused.' });
      }
      if (missed.length > 0) db.prepare('UPDATE planned_payments SET done_count = done_count + ? WHERE id = ?').run(missed.length, id);
      materializeOccurrences(db, running, horizonFrom(today));
    }
  }
  logAudit(db, { ownerId, entityType: 'planned payment', entityId: id, action: paused ? 'PAUSE' : 'RESUME', note: `Planned payment: ${plan.name}` });
  return { ok: true, row_version: version };
}

/** Removes a plan from use. Waiting dates are cancelled; recorded entries and their links stay. */
export function retirePlan(db, ownerId, id, body) {
  const plan = findOwned(db, 'planned_payments', ownerId, id, 'planned payment');
  if (plan.retired_at) fail('This planned payment was already removed.', 409, 'RETIRED');
  checkVersion(plan, body.expected_version);
  const now = nowIso(db);
  const waiting = db.prepare("SELECT * FROM planned_occurrences WHERE plan_id = ? AND state = 'Pending'").all(id);
  for (const o of waiting) {
    db.prepare("UPDATE planned_occurrences SET state = 'Cancelled', handled_at = ?, updated_at = ?, row_version = row_version + 1 WHERE id = ?").run(now, now, o.id);
    addOccurrenceEvent(db, o, 'Cancelled', { reason: 'The planned payment was removed.' });
  }
  updateVersioned(db, 'planned_payments', { id, ownerId, version: plan.row_version }, { retired_at: now, updated_at: now });
  logAudit(db, { ownerId, entityType: 'planned payment', entityId: id, action: 'RETIRE', note: `Planned payment: ${plan.name}`, afterObj: { cancelled_dates: waiting.length } });
  return { ok: true, cancelled: waiting.length };
}

// ---------- Single dates ----------

function findOccurrence(db, ownerId, planId, occurrenceId) {
  const plan = findOwned(db, 'planned_payments', ownerId, planId, 'planned payment');
  const occurrence = db.prepare('SELECT * FROM planned_occurrences WHERE id = ? AND plan_id = ? AND owner_id = ?').get(occurrenceId, planId, ownerId)
    || fail('That planned date was not found.', 404);
  return { plan, occurrence };
}

const HANDLED = { Recorded: 'recorded', Skipped: 'skipped', Cancelled: 'cancelled' };

function assertPending(plan, occurrence) {
  if (occurrence.state !== 'Pending') fail(`This payment was already ${HANDLED[occurrence.state]}.`, 409, 'ALREADY_HANDLED');
  if (plan.is_paused) fail('This planned payment is paused. Resume it first.', 409, 'PLAN_PAUSED');
}

function setOccurrence(db, occurrence, changes) {
  const now = nowIso(db);
  updateVersioned(db, 'planned_occurrences', { id: occurrence.id, ownerId: occurrence.owner_id, version: occurrence.row_version }, { ...changes, updated_at: now });
}

// The next waiting date appears once this one is handled
function afterHandled(db, plan, today) {
  db.prepare('UPDATE planned_payments SET done_count = done_count + 1, row_version = row_version + 1 WHERE id = ?').run(plan.id);
  materializeOccurrences(db, plan, horizonFrom(today));
}

/** Records one date as an entry on `paidDate`. Throws when the saved account, cats or category no longer work. */
function recordOccurrence(db, plan, occurrence, paidDate, today, overrides = {}) {
  const parsed = parseEntry(db, plan.owner_id, { ...JSON.parse(plan.entry), ...overrides, tx_date: paidDate }, { today });
  const txId = createEntry(db, plan.owner_id, parsed, { plannedId: plan.id, note: `Planned payment: ${plan.name}` });
  setOccurrence(db, occurrence, { state: 'Recorded', transaction_id: txId, handled_at: nowIso(db), last_error: '', last_error_code: '' });
  addOccurrenceEvent(db, occurrence, 'Recorded', { paid_date: paidDate, due_date: occurrence.effective_due_date }, txId);
  afterHandled(db, plan, today);
  return txId;
}

export function recordOne(db, ownerId, planId, occurrenceId, body, today) {
  const { plan, occurrence } = findOccurrence(db, ownerId, planId, occurrenceId);
  assertPending(plan, occurrence);
  checkVersion(occurrence, body.expected_version);
  const paidDate = pastDate(body.paid_date, today, 'paid_date');
  const overrides = body.amount_php === undefined ? {} : { amount_php: body.amount_php };
  const txId = recordOccurrence(db, plan, occurrence, paidDate, today, overrides);
  logAudit(db, {
    ownerId, entityType: 'planned payment', entityId: planId, action: 'RECORD',
    afterObj: { due_date: occurrence.effective_due_date, paid_date: paidDate, transaction_id: txId }, note: `Planned payment: ${plan.name}`
  });
  return { ok: true, transaction_id: txId };
}

export function skipOne(db, ownerId, planId, occurrenceId, body, today) {
  const { plan, occurrence } = findOccurrence(db, ownerId, planId, occurrenceId);
  assertPending(plan, occurrence);
  checkVersion(occurrence, body.expected_version);
  const reason = cleanText(body.reason, 200);
  setOccurrence(db, occurrence, { state: 'Skipped', handled_at: nowIso(db), last_error: '', last_error_code: '' });
  addOccurrenceEvent(db, occurrence, 'Skipped', { reason });
  afterHandled(db, plan, today);
  logAudit(db, { ownerId, entityType: 'planned payment', entityId: planId, action: 'SKIP', afterObj: { due_date: occurrence.effective_due_date, reason }, note: `${plan.name}, skipped ${occurrence.effective_due_date}` });
  return { ok: true };
}

export function postponeOne(db, ownerId, planId, occurrenceId, body, today) {
  const { plan, occurrence } = findOccurrence(db, ownerId, planId, occurrenceId);
  assertPending(plan, occurrence);
  checkVersion(occurrence, body.expected_version);
  const date = isValidIsoDate(body.new_date) ? body.new_date : failField('new_date', 'Choose the new date.');
  if (date === occurrence.effective_due_date) failField('new_date', 'That is already the due date.');
  if (date < today) failField('new_date', 'Choose today or a later date.');
  if (date > addDaysIso(today, 366 * 2)) failField('new_date', 'Choose a date within two years.');
  setOccurrence(db, occurrence, { effective_due_date: date, last_error: '', last_error_code: '' });
  addOccurrenceEvent(db, occurrence, 'Postponed', { from: occurrence.effective_due_date, to: date });
  logAudit(db, { ownerId, entityType: 'planned payment', entityId: planId, action: 'POSTPONE', beforeObj: { due_date: occurrence.effective_due_date }, afterObj: { due_date: date }, note: `Planned payment: ${plan.name}` });
  return { ok: true };
}

/** After a recorded payment was voided, records it again as a new entry. The old link stays in the history. */
export function replaceOne(db, ownerId, planId, occurrenceId, body, today) {
  const { plan, occurrence } = findOccurrence(db, ownerId, planId, occurrenceId);
  checkVersion(occurrence, body.expected_version);
  const old = occurrence.transaction_id && db.prepare('SELECT * FROM transactions WHERE id = ?').get(occurrence.transaction_id);
  if (occurrence.state !== 'Recorded' || !old || old.is_void !== 1) fail('Only a recorded payment whose entry was voided can be replaced.', 409, 'NOT_VOIDED');
  const paidDate = pastDate(body.paid_date, today, 'paid_date');
  const parsed = parseEntry(db, ownerId, { ...JSON.parse(plan.entry), ...(body.amount_php === undefined ? {} : { amount_php: body.amount_php }), tx_date: paidDate }, { today });
  const txId = createEntry(db, ownerId, parsed, { plannedId: planId, note: `Replacement for a voided planned payment: ${plan.name}` });
  addOccurrenceEvent(db, occurrence, 'Replaced', { replaced_by: txId }, old.id);
  setOccurrence(db, occurrence, { transaction_id: txId, handled_at: nowIso(db) });
  logAudit(db, { ownerId, entityType: 'planned payment', entityId: planId, action: 'RECORD', beforeObj: { transaction_id: old.id }, afterObj: { transaction_id: txId, paid_date: paidDate }, note: `${plan.name}, replaced a voided entry` });
  return { ok: true, transaction_id: txId };
}

/** Finds the date an older screen means by its due date. */
export function occurrenceByDate(db, ownerId, planId, date) {
  findOwned(db, 'planned_payments', ownerId, planId, 'planned payment');
  return db.prepare(`
    SELECT id FROM planned_occurrences WHERE plan_id = ? AND (effective_due_date = ? OR original_due_date = ?) ORDER BY state != 'Pending', id LIMIT 1
  `).get(planId, date, date)?.id || fail('This payment was already handled.', 409, 'ALREADY_HANDLED');
}

// ---------- Automatic recording ----------

function readCursor(raw) {
  if (raw === undefined || raw === null || raw === '') return ['', 0];
  const [date, id] = String(raw).split('|');
  return isValidIsoDate(date) && /^\d{1,15}$/.test(id) ? [date, Number(id)] : fail('Unknown continuation point.', 400, 'BAD_CURSOR');
}

/**
 * Records automatic payments that have come due, each on its due date. At most `limit` per call;
 * the answer says how many are left and where to continue. One that cannot be recorded stays waiting
 * with its reason, and never falls back to another account or to no cats.
 */
export function settleDue(db, ownerId, { limit = SETTLE_LIMIT, cursor = null } = {}) {
  const today = ownerToday(db, ownerId);
  const plans = new Map(db.prepare('SELECT * FROM planned_payments WHERE owner_id = ? AND retired_at IS NULL AND is_paused = 0').all(ownerId).map((p) => [p.id, p]));
  for (const plan of plans.values()) {
    for (let round = 0; round < 5 && materializeOccurrences(db, plan, horizonFrom(today)) >= 800; round++);
  }

  const [afterDate, afterId] = readCursor(cursor);
  const due = db.prepare(`
    SELECT o.* FROM planned_occurrences o JOIN planned_payments p ON p.id = o.plan_id
    WHERE o.owner_id = ? AND o.state = 'Pending' AND o.effective_due_date <= ? AND p.is_automatic = 1 AND p.is_paused = 0 AND p.retired_at IS NULL
      AND (o.effective_due_date, o.id) > (?, ?)
    ORDER BY o.effective_due_date, o.id LIMIT ?
  `).all(ownerId, today, afterDate, afterId, limit + 1);

  const batch = due.slice(0, limit);
  let processed = 0;
  const failed = [];
  for (const occurrence of batch) {
    const plan = plans.get(occurrence.plan_id);
    const entry = JSON.parse(plan.entry);
    // The checks come first and write nothing, so a problem never leaves half an entry behind
    const problem = savedEntryProblem(db, ownerId, entry, today);
    if (problem) {
      failed.push({ plan_id: plan.id, occurrence_id: occurrence.id, name: plan.name, due_date: occurrence.effective_due_date, error: problem.message });
      if (occurrence.last_error !== problem.message) {
        db.prepare('UPDATE planned_occurrences SET last_error = ?, last_error_code = ?, updated_at = ?, row_version = row_version + 1 WHERE id = ?')
          .run(problem.message, problem.code || 'INVALID', nowIso(db), occurrence.id);
        addOccurrenceEvent(db, occurrence, 'Failed', { error: problem.message });
      }
      continue;
    }
    recordOccurrence(db, plan, occurrence, occurrence.effective_due_date, today);
    processed += 1;
  }

  const last = batch.at(-1);
  const hasMore = due.length > limit;
  const remaining = hasMore ? db.prepare(`
    SELECT COUNT(*) AS n FROM planned_occurrences o JOIN planned_payments p ON p.id = o.plan_id
    WHERE o.owner_id = ? AND o.state = 'Pending' AND o.effective_due_date <= ? AND p.is_automatic = 1 AND p.is_paused = 0 AND p.retired_at IS NULL
      AND (o.effective_due_date, o.id) > (?, ?)
  `).get(ownerId, today, last.effective_due_date, last.id).n : 0;
  return { processed, failed: failed.length, failures: failed.slice(0, 20), remaining, cursor: hasMore ? `${last.effective_due_date}|${last.id}` : null, as_of_date: today };
}
