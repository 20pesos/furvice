import { addDaysIso } from './validators.js';

// Adds months and keeps the day, or uses the last day when the month is shorter
export function addMonthsIso(iso, count) {
  const [y, m, d] = iso.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m + count, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + count, Math.min(d, lastDay))).toISOString().slice(0, 10);
}

// Counting from the start date each time means 31 Jan, 28 Feb, 31 Mar does not drift
function dateNumber(plan, n) {
  if (plan.frequency === 'Once') return n === 0 ? plan.start_date : null;
  const steps = n * plan.every;
  if (plan.frequency === 'Daily') return addDaysIso(plan.start_date, steps);
  if (plan.frequency === 'Weekly') return addDaysIso(plan.start_date, steps * 7);
  return addMonthsIso(plan.start_date, plan.frequency === 'Yearly' ? steps * 12 : steps);
}

/** The next due date after `ahead` more payments, or null once the plan has ended. */
export function nextDate(plan, ahead = 0) {
  const n = plan.done_count + ahead;
  if (plan.end_count !== null && n >= plan.end_count) return null;
  const date = dateNumber(plan, n);
  return date && plan.end_date && date > plan.end_date ? null : date;
}

/** Every due date not yet recorded, up to and including `until`. */
export function dueDates(plan, until) {
  const dates = [];
  for (let date = nextDate(plan); date && date <= until && dates.length < 800; date = nextDate(plan, dates.length)) {
    dates.push(date);
  }
  return dates;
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
