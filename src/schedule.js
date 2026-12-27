import { addDaysIso } from './validators.js';

// Adds months and keeps the day, or uses the last day when the month is shorter
export function addMonthsIso(iso, count) {
  const [y, m, d] = iso.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m + count, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + count, Math.min(d, lastDay))).toISOString().slice(0, 10);
}

/**
 * The due date of payment number `n` (from 0), or null when a one-time plan has no such payment.
 * Counting from the start date each time means 31 Jan, 28 Feb, 31 Mar does not drift.
 */
export function dateNumber(plan, n) {
  if (plan.frequency === 'Once') return n === 0 ? plan.start_date : null;
  const steps = n * plan.every;
  if (plan.frequency === 'Daily') return addDaysIso(plan.start_date, steps);
  if (plan.frequency === 'Weekly') return addDaysIso(plan.start_date, steps * 7);
  return addMonthsIso(plan.start_date, plan.frequency === 'Yearly' ? steps * 12 : steps);
}

/** The due date of payment number `n`, or null once the plan's end date or count is reached. */
export function slotDate(plan, n) {
  if (plan.end_count !== null && n >= plan.end_count) return null;
  const date = dateNumber(plan, n);
  return date && plan.end_date && date > plan.end_date ? null : date;
}

/** Due dates from payment `first` up to and including `until`, as { ordinal, date }. */
export function slotsUntil(plan, first, until, limit = 800) {
  const slots = [];
  for (let n = first; slots.length < limit; n++) {
    const date = slotDate(plan, n);
    if (!date || date > until) break;
    slots.push({ ordinal: n, date });
  }
  return slots;
}

/** The week (from Monday), month or year around `day`, or a one-time budget's own dates. */
export function periodAround(budget, day) {
  if (budget.period === 'One-Time') return { from: budget.start_date, to: budget.end_date };
  if (budget.period === 'Weekly') {
    const weekday = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
    const from = addDaysIso(day, -weekday);
    return { from, to: addDaysIso(from, 6) };
  }
  const from = budget.period === 'Yearly' ? `${day.slice(0, 4)}-01-01` : `${day.slice(0, 7)}-01`;
  return { from, to: addDaysIso(addMonthsIso(from, budget.period === 'Yearly' ? 12 : 1), -1) };
}
