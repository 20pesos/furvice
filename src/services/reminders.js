import { nowIso } from '../clock.js';
import { logAudit } from '../db.js';
import { fail, failField } from '../errors.js';
import { formatCentavos, toCentavos } from '../money.js';
import { addDaysIso, daysBetween, isValidIsoDate } from '../validators.js';
import { listAccounts } from './accounts.js';
import { listBudgets } from './budgets.js';
import { listDebts } from './moves.js';
import { checkVersion, findOwned, updateVersioned } from './operations.js';
import { listPlans } from './plans.js';
import { loadPreferences } from './preferences.js';
import { listReservations } from './reservations.js';

// Reminders are worked out from the records each time. Only "snoozed" and "read" are stored, under a
// key made of the source, its date and the condition, so a new date is always a new reminder.

const NEAR_DAYS = 7;
const FAR_DAYS = 30;
const php = (amount) => formatCentavos(toCentavos(amount));

/** The newest record of each treatment decides what is due next; the ones before it are history. */
export function healthDue(db, ownerId, until) {
  return db.prepare(`
    SELECT h.id, h.cat_id, h.log_type, h.title, h.administered_date, h.next_due_date, c.name AS cat_name, c.status AS cat_status
    FROM health_logs h JOIN cats c ON c.id = h.cat_id
    WHERE h.owner_id = ? AND h.next_due_date IS NOT NULL AND h.next_due_date <= ? AND c.status != 'Rehomed' AND c.is_archived = 0
      AND NOT EXISTS (
        SELECT 1 FROM health_logs n WHERE n.cat_id = h.cat_id AND n.log_type = h.log_type AND LOWER(n.title) = LOWER(h.title)
          AND (n.administered_date, n.id) > (h.administered_date, h.id)
      )
    ORDER BY h.next_due_date, h.id
  `).all(ownerId, until);
}

const SUPPLIES = [
  { supply: 'Cat Food', categories: ['Food - Wet', 'Food - Dry', 'Food - Treats'], setting: 'food_refill_days', category: 'Food - Dry' },
  { supply: 'Potty Litter', categories: ['Potty Litter'], setting: 'litter_refill_days', category: 'Potty Litter' }
];

/** An estimate from the last purchase and the usual interval. It does not know what is actually left. */
function supplyEstimates(db, user, today) {
  return SUPPLIES.map(({ supply, categories, setting, category }) => {
    const interval = user[setting];
    const { last } = db.prepare(`
      SELECT MAX(tx_date) AS last FROM transactions WHERE owner_id = ? AND is_void = 0 AND tx_type = 'Expense' AND category IN (${categories.map(() => '?').join(', ')})
    `).get(user.id, ...categories);
    const days = last ? daysBetween(last, today) : null;
    return {
      supply, category, last_purchase_date: last, days_since: days, interval_days: interval, due_date: last ? addDaysIso(last, interval) : null,
      urgency: days !== null && days > interval ? 'Overdue' : 'Due Soon',
      message: last ? `Last bought ${days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`}. You usually refill every ${interval} days.` : 'No purchase recorded yet.'
    };
  });
}

/** One line for each reservation: the most pressing thing first, the rest named beside it. */
function reservationItems(r, today, until) {
  if (r.status !== 'Confirmed') return [];
  const base = { source_id: r.id, title: `${r.cat_name} for ${r.buyer_name}`, link: `/owner/reservations/${r.id}` };
  const found = [];
  if (r.release_date && r.release_date <= until) {
    found.push({ type: 'releases', condition: 'release', date: r.release_date, reason: r.release_date < today ? 'Agreed handover date has passed' : 'Agreed handover', action: 'Prepare handover' });
  }
  if (r.next_follow_up_date && r.next_follow_up_date <= until) {
    found.push({ type: 'follow_ups', condition: 'follow-up', date: r.next_follow_up_date, reason: r.follow_up_note ? `Follow up: ${r.follow_up_note}` : 'Follow up with the buyer', action: 'Open reservation' });
  }
  if (r.flags.needs_payment) {
    // Asked for once a week, counted from the day it was reserved
    const week = Math.floor(r.days_since_reserved / 7);
    found.push({
      type: 'payments', condition: 'unpaid', date: addDaysIso(r.reserved_at, week * 7), key_date: r.reserved_at, amount_php: r.remaining_balance_php,
      reason: `${php(r.remaining_balance_php)} not collected yet${r.pending_paid_php > 0 ? `, ${php(r.pending_paid_php)} of it waiting for your check` : ''}`, action: 'Record a payment'
    });
  }
  return found.map((f) => ({ ...base, ...f }));
}

/** Everything worth attention, before the owner's own choices are applied. */
function collect(db, user, today, { until = addDaysIso(today, FAR_DAYS) } = {}) {
  const owner = user.id;
  const near = addDaysIso(today, NEAR_DAYS);
  const plans = listPlans(db, owner, today);
  const items = [];
  const add = (item) => items.push({ amount_php: null, ...item });

  for (const h of healthDue(db, owner, until)) {
    add({
      type: 'health', source_id: h.id, condition: 'due', date: h.next_due_date, title: `${h.title} for ${h.cat_name}`, reason: h.log_type,
      action: 'Record it', link: `/owner/cats/${h.cat_id}?section=care`, cat_id: h.cat_id, log_type: h.log_type, log_title: h.title
    });
  }

  const reservations = listReservations(db, user, today);
  for (const r of reservations) {
    const found = reservationItems(r, today, until);
    found.forEach((item, i) => add({ ...item, also: i === 0 ? found.slice(1).map((f) => f.reason) : [], covered_by: i === 0 ? null : found[0].type }));
  }

  for (const s of supplyEstimates(db, user, today)) {
    if (s.due_date && s.due_date > near) continue;
    add({
      type: 'supplies', source_id: s.supply === 'Cat Food' ? 1 : 2, condition: 'refill', date: s.due_date, title: s.supply, reason: `Estimated refill reminder. ${s.message}`,
      action: 'Record a purchase', link: '/owner/finances', category: s.category
    });
  }

  for (const p of plans) {
    for (const o of p.pending) {
      if (o.effective_due_date > until || p.is_paused) continue;
      // An automatic payment needs nothing from the owner unless it could not be recorded
      if (p.is_automatic && !o.needs_attention) continue;
      add({
        type: 'planned', source_id: o.id, condition: o.needs_attention ? 'failed' : 'due', date: o.effective_due_date, title: p.name, amount_php: p.entry.amount_php,
        reason: o.needs_attention ? `Could not be recorded: ${o.last_error}` : p.entry.tx_type === 'Income' ? 'Income to expect' : 'Payment to confirm',
        action: o.needs_attention ? 'Fix it' : 'Record it', link: '/owner/finances/planned', plan_id: p.id, occurrence_id: o.id, critical: o.needs_attention
      });
    }
  }

  for (const d of listDebts(db, owner)) {
    if (d.is_archived || d.status !== 'Open' || !d.due_date || d.due_date > until) continue;
    add({
      type: 'debts', source_id: d.id, condition: 'due', date: d.due_date, title: d.person, amount_php: d.left_php, reason: d.direction === 'Lent' ? 'Owes you' : 'You owe',
      action: 'Record a repayment', link: '/owner/finances/debts'
    });
  }

  for (const b of listBudgets(db, owner, today, { activeOnly: true })) {
    if (b.phase !== 'Current') continue;
    const over = b.status === 'Over Budget';
    const trending = b.status === 'Trending Over';
    if (!over && !trending && !(b.warn_at_75 && b.past_75)) continue;
    add({
      type: 'budgets', source_id: b.id, condition: over ? 'over' : trending ? 'trending' : 'at75', key_date: b.from, date: null, title: b.name,
      amount_php: over ? -b.left_php : trending ? b.expected_php - b.amount_php : b.spent_php,
      reason: over ? `Over budget by ${php(-b.left_php)}` : trending ? `Likely to go over by ${php(b.expected_php - b.amount_php)}` : 'More than 75% spent',
      action: 'Open budget', link: '/owner/finances/budgets', status: b.status
    });
  }

  for (const a of listAccounts(db, owner)) {
    if (a.is_archived || a.low_balance_php === null || a.balance_php >= a.low_balance_php) continue;
    add({
      type: 'low_balance', source_id: a.id, condition: 'low', key_date: '', date: null, title: a.name, amount_php: a.balance_php,
      reason: `Balance is down to ${php(a.balance_php)}`, action: 'Open account', link: `/owner/finances/accounts/${a.id}`
    });
  }
  return { items, plans, reservations };
}

const keyOf = (i) => `${i.type}.${i.source_id}.${(i.key_date ?? i.date) || 'none'}.${i.condition}`;

function bucketOf(item, today) {
  if (item.date === null) return 'Next 7 days';
  if (item.date < today) return 'Overdue';
  if (item.date === today) return 'Today';
  return item.date <= addDaysIso(today, NEAR_DAYS) ? 'Next 7 days' : 'Later';
}

function withState(db, ownerId, items, today) {
  const states = new Map(db.prepare('SELECT * FROM reminder_state WHERE owner_id = ?').all(ownerId).map((s) => [s.stable_key, s]));
  return items.map((item) => {
    const key = keyOf(item);
    const state = states.get(key);
    const snoozed = Boolean(state?.snoozed_until && state.snoozed_until > today);
    return { key, ...item, bucket: bucketOf(item, today), is_snoozed: snoozed, snoozed_until: snoozed ? state.snoozed_until : null, is_read: Boolean(state?.read_at) };
  });
}

/** Things that cannot go on by themselves. These are listed whatever the owner chose to hide. */
function needsAttention(db, ownerId, plans) {
  return [
    ...plans.filter((p) => p.needs_attention).map((p) => ({
      kind: 'plan', id: p.id, title: p.name, message: p.pending.find((o) => o.needs_attention)?.last_error || p.problem.message, link: `/owner/finances/planned?plan=${p.id}`
    })),
    ...db.prepare('SELECT * FROM review_items WHERE owner_id = ? AND resolved_at IS NULL ORDER BY id').all(ownerId).map((r) => ({
      kind: 'review', id: r.id, row_version: r.row_version, title: 'Check an older record', message: r.message, entity_type: r.entity_type, entity_id: r.entity_id, link: null
    }))
  ];
}

const byDate = (a, b) => (a.date || '9999').localeCompare(b.date || '9999') || a.title.localeCompare(b.title);

export function reminderFeed(db, user, today, { later = false } = {}) {
  const prefs = loadPreferences(db, user.id).reminders;
  const { items: found, plans, reservations } = collect(db, user, today);
  const all = withState(db, user.id, found, today).sort(byDate);
  // When the owner hides one kind, a reservation still shows under the next kind that applies
  const visible = [];
  const shownReservations = new Set();
  for (const item of all.filter((i) => prefs[i.type])) {
    if (['releases', 'follow_ups', 'payments'].includes(item.type)) {
      const first = all.find((o) => o.link === item.link && ['releases', 'follow_ups', 'payments'].includes(o.type) && prefs[o.type] && !o.is_snoozed) || item;
      if (first.key !== item.key || shownReservations.has(item.source_id)) continue;
      shownReservations.add(item.source_id);
    }
    visible.push(item);
  }
  const open = visible.filter((i) => !i.is_snoozed && (later || i.bucket !== 'Later'));
  // Taken from everything found: another reason may stand in for a snoozed one, which must stay possible to bring back
  const snoozed = all.filter((i) => prefs[i.type] && i.is_snoozed);
  const actionable = open.filter((i) => i.bucket !== 'Later');
  return {
    as_of_date: today,
    items: open.map(({ key_date: _k, covered_by: _c, ...i }) => i),
    snoozed: snoozed.map(({ key_date: _k, covered_by: _c, ...i }) => i),
    later_count: visible.filter((i) => i.bucket === 'Later' && !i.is_snoozed).length,
    hidden_types: Object.keys(prefs).filter((t) => !prefs[t]),
    needs_attention: needsAttention(db, user.id, plans),
    total_count: actionable.length,
    ...legacyLists(db, user, today, all, reservations)
  };
}

/** The lists older API clients read. They come from the same reminders, so nothing is worked out twice. */
function legacyLists(db, user, today, all, reservations) {
  const near = addDaysIso(today, NEAR_DAYS);
  const soon = (i) => i.date === null || i.date <= near;
  const urgency = (date) => (date && date < today ? 'Overdue' : 'Due Soon');
  const PAGES = { planned: 'planned', debts: 'debts', budgets: 'budgets', low_balance: 'accounts' };
  const reservation = new Map(reservations.map((r) => [r.id, r]));
  return {
    money: all.filter((i) => PAGES[i.type] && soon(i)).map((i) => ({
      page: PAGES[i.type], title: i.title, date: i.date, amount_php: i.amount_php, message: i.reason,
      urgency: i.type === 'low_balance' ? 'Low Balance' : i.type === 'budgets' ? i.status : urgency(i.date)
    })),
    health: healthDue(db, user.id, near).map((h) => ({ ...h, days_until: daysBetween(today, h.next_due_date), urgency: urgency(h.next_due_date) })),
    unpaid_reservations: all.filter((i) => i.type === 'payments').map((i) => {
      const r = reservation.get(i.source_id);
      return {
        reservation_id: r.id, cat_id: r.cat_id, cat_name: r.cat_name, buyer_name: r.buyer_name, buyer_contact: r.buyer_contact, reserved_at: r.reserved_at,
        days_elapsed: r.days_since_reserved, week_number: Math.floor(r.days_since_reserved / 7), remaining_balance_php: r.remaining_balance_php
      };
    }),
    supply_refills: supplyEstimates(db, user, today).filter((s) => s.days_since === null || s.days_since >= s.interval_days),
    upcoming_releases: all.filter((i) => i.type === 'releases' && soon(i)).map((i) => {
      const r = reservation.get(i.source_id);
      return {
        reservation_id: r.id, cat_id: r.cat_id, buyer_name: r.buyer_name, buyer_contact: r.buyer_contact, release_date: r.release_date, release_time: r.release_time,
        meetup_location: r.meetup_location, cat_name: r.cat_name, days_until: daysBetween(today, r.release_date),
        urgency: r.release_date < today ? 'Overdue' : r.release_date === today ? 'Today' : 'Upcoming'
      };
    })
  };
}

/** Finds a reminder by its key among the ones that exist right now. */
function findReminder(db, user, today, key) {
  const { items } = collect(db, user, today);
  return items.find((i) => keyOf(i) === key) || fail('That reminder is no longer there.', 404);
}

function saveState(db, ownerId, key, changes) {
  const now = nowIso(db);
  db.prepare('INSERT INTO reminder_state (owner_id, stable_key, updated_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(ownerId, key, now);
  db.prepare(`UPDATE reminder_state SET ${Object.keys(changes).map((c) => `${c} = ?, `).join('')}updated_at = ? WHERE owner_id = ? AND stable_key = ?`)
    .run(...Object.values(changes), now, ownerId, key);
}

/** Hides a reminder until a date. The record behind it, its due date and every total stay as they are. */
export function snoozeReminder(db, user, today, key, body) {
  findReminder(db, user, today, key);
  if (body.until === null) {
    saveState(db, user.id, key, { snoozed_until: null });
    return { ok: true, snoozed_until: null };
  }
  if (!isValidIsoDate(body.until) || body.until <= today) failField('until', 'Choose a date after today.');
  if (body.until > addDaysIso(today, 366)) failField('until', 'Choose a date within a year.');
  saveState(db, user.id, key, { snoozed_until: body.until });
  return { ok: true, snoozed_until: body.until };
}

export function markRead(db, user, today, key, body) {
  findReminder(db, user, today, key);
  saveState(db, user.id, key, { read_at: body.read === false ? null : nowIso(db) });
  return { ok: true };
}

export function markReviewed(db, ownerId, id, body) {
  const item = findOwned(db, 'review_items', ownerId, id, 'record to check');
  if (item.resolved_at) fail('This was already marked as reviewed.', 409, 'ALREADY_HANDLED');
  checkVersion(item, body.expected_version);
  updateVersioned(db, 'review_items', { id, ownerId, version: item.row_version }, { resolved_at: nowIso(db) });
  logAudit(db, { ownerId, entityType: item.entity_type, entityId: item.entity_id, action: 'REVIEW', note: item.message });
  return { ok: true };
}
