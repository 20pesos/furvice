import { fail } from '../errors.js';
import { toPhp } from '../money.js';
import { daysBetween, isValidIsoDate } from '../validators.js';
import { listGoals } from './goals.js';
import { listDebts } from './moves.js';
import { pendingUntil } from './plans.js';
import { healthDue } from './reminders.js';
import { listReservations } from './reservations.js';

const MAX_DAYS = 62;

/**
 * Everything with a date between two days, whether it is still waiting or already done, for the
 * calendars. Each item says what it is about: { date, type, title, detail, amount_php, is_done, link }.
 */
export function calendarItems(db, user, today, { from, to, accountId = null }) {
  if (!isValidIsoDate(from) || !isValidIsoDate(to) || from > to) fail('Choose the days to show.');
  if (daysBetween(from, to) >= MAX_DAYS) fail(`Show up to ${MAX_DAYS} days at a time.`);
  const owner = user.id;
  const within = (date) => Boolean(date) && date >= from && date <= to;
  const items = [];
  const add = (item) => {
    if (within(item.date)) items.push({ detail: '', amount_php: null, is_done: false, ...item });
  };

  // Planned payments: the ones waiting, then the ones already dealt with
  for (const p of pendingUntil(db, owner, to)) {
    if (accountId !== null && p.entry.account_id !== accountId) continue;
    add({
      date: p.date, type: 'planned', source_id: p.occurrence_id, plan_id: p.plan_id, title: p.name, amount_php: toPhp(p.cents), tx_type: p.entry.tx_type,
      category: p.entry.category, detail: p.is_automatic ? 'Automatic' : '', link: `/owner/finances/planned?plan=${p.plan_id}`
    });
  }
  for (const o of db.prepare(`
    SELECT o.id, o.plan_id, o.effective_due_date AS date, o.state, o.transaction_id, p.name, p.entry
    FROM planned_occurrences o JOIN planned_payments p ON p.id = o.plan_id
    WHERE o.owner_id = ? AND o.state IN ('Recorded', 'Skipped') AND o.effective_due_date BETWEEN ? AND ?
  `).all(owner, from, to)) {
    const entry = JSON.parse(o.entry);
    if (accountId !== null && entry.account_id !== accountId) continue;
    add({
      date: o.date, type: 'planned', source_id: o.id, plan_id: o.plan_id, title: o.name, amount_php: entry.amount_php, tx_type: entry.tx_type,
      category: entry.category, detail: o.state, is_done: true, link: `/owner/finances/planned?plan=${o.plan_id}`
    });
  }

  // Care: what is due, and what was given
  for (const h of healthDue(db, owner, to)) {
    add({ date: h.next_due_date, type: 'health', source_id: h.id, cat_id: h.cat_id, title: `${h.title} for ${h.cat_name}`, detail: h.log_type, link: `/owner/cats/${h.cat_id}?section=care` });
  }
  for (const h of db.prepare(`
    SELECT h.id, h.cat_id, h.title, h.log_type, h.administered_date AS date, c.name AS cat_name FROM health_logs h JOIN cats c ON c.id = h.cat_id
    WHERE h.owner_id = ? AND h.administered_date BETWEEN ? AND ?
  `).all(owner, from, to)) {
    add({ date: h.date, type: 'health', source_id: h.id, cat_id: h.cat_id, title: `${h.title} for ${h.cat_name}`, detail: h.log_type, is_done: true, link: `/owner/cats/${h.cat_id}?section=care` });
  }

  for (const r of listReservations(db, user, today)) {
    const base = { source_id: r.id, title: `${r.cat_name} for ${r.buyer_name}`, link: `/owner/reservations/${r.id}` };
    if (r.status === 'Cancelled') continue;
    add({ ...base, date: r.release_date, type: 'releases', detail: ['Handover', r.release_time, r.meetup_location].filter(Boolean).join(', '), is_done: r.status === 'Completed' });
    if (r.status === 'Confirmed') add({ ...base, date: r.next_follow_up_date, type: 'follow_ups', detail: r.follow_up_note || 'Follow up with the buyer' });
  }

  for (const d of listDebts(db, owner)) {
    if (d.is_archived || d.status !== 'Open') continue;
    add({ date: d.due_date, type: 'debts', source_id: d.id, title: d.person, amount_php: d.left_php, detail: d.direction === 'Lent' ? 'Owes you' : 'You owe', link: '/owner/finances/debts' });
  }
  for (const g of listGoals(db, owner, today)) {
    if (g.status === 'Active') add({ date: g.target_date, type: 'goals', source_id: g.id, title: g.name, amount_php: g.left_php, detail: 'Goal target date', link: '/owner/finances/goals' });
  }

  return { from, to, as_of_date: today, items: items.sort((a, b) => a.date.localeCompare(b.date) || a.is_done - b.is_done || a.title.localeCompare(b.title)) };
}
