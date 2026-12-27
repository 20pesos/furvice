import { esc, shiftDate, shortMonth, todayLocal } from './api.js';
import { icon } from './icons.js';

// A calendar that starts on Monday, as a whole month or as one week. The keyboard works like the date grid of the
// W3C guide: arrows move by a day or a week, Home and End within the week, Page Up and Page Down by a month.

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const dayOf = (iso) => Number(iso.slice(8, 10));
const monthOf = (iso) => iso.slice(0, 7);
const weekdayOf = (iso) => (new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7;
export const startOfWeek = (iso) => shiftDate(iso, -weekdayOf(iso));

/** "Monday, 4 May" with the year only when it is not this one. */
export function longDate(iso, today = todayLocal()) {
  const [y, m, d] = iso.split('-').map(Number);
  return `${WEEKDAYS[weekdayOf(iso)]}, ${d} ${MONTHS[m - 1]}${iso.slice(0, 4) === today.slice(0, 4) ? '' : ` ${y}`}`;
}
const monthName = (month) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/** The same day in another month, or the last one there is. */
export function shiftMonth(iso, months) {
  const [y, m, d] = iso.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

/** The days a view shows: whole weeks around the month of `iso`, or its week. */
export function daysShown(iso, mode = 'month') {
  if (mode === 'week') return Array.from({ length: 7 }, (_, i) => shiftDate(startOfWeek(iso), i));
  const first = startOfWeek(`${monthOf(iso)}-01`);
  const last = shiftDate(startOfWeek(shiftDate(shiftMonth(`${monthOf(iso)}-01`, 1), -1)), 6);
  const days = [];
  for (let d = first; d <= last; d = shiftDate(d, 1)) days.push(d);
  return days;
}

/** A leaf torn from a calendar: the day large, the month under it. Marks a row by its date. */
export function dateTile(iso, { tone = '' } = {}) {
  if (!iso) return '<span class="date-tile is-empty" aria-hidden="true"><b>&ndash;</b></span>';
  const today = todayLocal();
  const late = tone || (iso === today ? 'is-today' : '');
  return `<time class="date-tile ${late}" datetime="${iso}"><b>${dayOf(iso)}</b><span>${shortMonth(iso)}${iso.slice(0, 4) === today.slice(0, 4) ? '' : ` ${iso.slice(2, 4)}`}</span></time>`;
}

const MAX_NAMED = 2;

/**
 * Draws the calendar into `box`. `itemsOf(iso)` gives what is on a day: { title, color, is_done }.
 * `onMove(iso)` is called with the day to show and select; the caller draws again.
 */
export function drawCalendar(box, { selected, mode = 'month', itemsOf, onMove, label = 'Calendar' }) {
  const today = todayLocal();
  const days = daysShown(selected, mode);
  const month = monthOf(selected);
  const hadFocus = box.contains(document.activeElement) && document.activeElement.matches('[data-day]');
  const title = mode === 'month' ? monthName(month)
    : monthOf(days[0]) === monthOf(days[6]) ? monthName(monthOf(days[0])) : `${shortMonth(days[0])} to ${shortMonth(days[6])} ${days[6].slice(0, 4)}`;
  const step = mode === 'month' ? 'Month' : 'Week';
  const heading = mode === 'month' ? 'h2' : 'h3'; // a week stands under a heading of its own

  const cell = (iso) => {
    const items = itemsOf(iso);
    const waiting = items.filter((i) => !i.is_done).length;
    const words = [longDate(iso, today), iso === today ? 'today' : '', items.length > 0 ? items.map((i) => `${i.title}${i.is_done ? ' (done)' : ''}`).join(', ') : 'nothing'].filter(Boolean).join(', ');
    return `
      <td role="gridcell" aria-selected="${iso === selected}"><button type="button" data-day="${iso}" tabindex="${iso === selected ? 0 : -1}"
        class="cal-day ${iso === today ? 'is-today' : ''} ${mode === 'month' && monthOf(iso) !== month ? 'is-outside' : ''} ${waiting > 0 && iso < today ? 'is-late' : ''}">
        <span class="visually-hidden">${esc(words)}</span>
        ${mode === 'week' ? `<span class="cal-weekday" aria-hidden="true">${WEEKDAYS[weekdayOf(iso)].slice(0, 3)}</span>` : ''}
        <span class="cal-number" aria-hidden="true">${dayOf(iso)}</span>
        <span class="cal-items" aria-hidden="true">${items.slice(0, MAX_NAMED).map((i) => `<span class="cal-item ${i.is_done ? 'is-done' : ''}" style="--mark:${i.color}">${esc(i.title)}</span>`).join('')}
          ${items.length > MAX_NAMED ? `<span class="cal-more">+${items.length - MAX_NAMED}</span>` : ''}</span>
        <span class="cal-dots" aria-hidden="true">${items.slice(0, 4).map((i) => `<i class="${i.is_done ? 'is-done' : ''}" style="--mark:${i.color}"></i>`).join('')}</span>
      </button></td>`;
  };
  const weeks = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));

  box.innerHTML = `
    <div class="cal cal-${mode}">
      <div class="cal-head">
        <${heading} class="cal-title" aria-live="polite">${title}</${heading}>
        <button type="button" class="icon-btn" data-step="-1" aria-label="Previous ${step}">${icon('left')}</button>
        <button type="button" class="btn btn-outline btn-sm" data-today>Today</button>
        <button type="button" class="icon-btn" data-step="1" aria-label="Next ${step}">${icon('right')}</button>
      </div>
      <table role="grid" aria-label="${esc(label)}, ${esc(title)}">
        ${mode === 'month' ? `<thead><tr>${WEEKDAYS.map((d) => `<th scope="col" abbr="${d}">${d.slice(0, 3)}</th>`).join('')}</tr></thead>` : ''}
        <tbody>${weeks.map((w) => `<tr>${w.map(cell).join('')}</tr>`).join('')}</tbody>
      </table>
    </div>`;

  const move = (iso, how = {}) => onMove(iso, how);
  const jump = (iso, count) => (mode === 'month' ? shiftMonth(iso, count) : shiftDate(iso, 7 * count));
  box.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => move(jump(selected, Number(b.dataset.step)), { focus: `[data-step="${b.dataset.step}"]` })));
  box.querySelector('[data-today]').addEventListener('click', () => move(today, { focus: '[data-today]' }));
  box.querySelectorAll('[data-day]').forEach((b) => b.addEventListener('click', () => move(b.dataset.day, { focus: `[data-day="${b.dataset.day}"]`, picked: true })));
  box.querySelector('table').addEventListener('keydown', (e) => {
    const iso = document.activeElement?.dataset.day;
    if (!iso || e.altKey || e.ctrlKey || e.metaKey) return;
    const to = {
      ArrowLeft: () => shiftDate(iso, -1), ArrowRight: () => shiftDate(iso, 1), ArrowUp: () => shiftDate(iso, -7), ArrowDown: () => shiftDate(iso, 7),
      Home: () => startOfWeek(iso), End: () => shiftDate(startOfWeek(iso), 6),
      PageUp: () => shiftMonth(iso, e.shiftKey ? -12 : -1), PageDown: () => shiftMonth(iso, e.shiftKey ? 12 : 1)
    }[e.key]?.();
    if (!to) return;
    e.preventDefault();
    move(to, { focus: `[data-day="${to}"]` });
  });
  if (hadFocus) box.querySelector(`[data-day="${selected}"]`)?.focus({ preventScroll: true });
}
