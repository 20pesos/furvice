import { apiFetch, esc, formatPhp, todayLocal } from './api.js';
import { currentAccountId } from './accountSwitch.js';
import { daysShown, drawCalendar, longDate } from './calendar.js';
import { icon } from './icons.js';
import { categoryIcon } from './money.js';

// The calendar with everything that has a date, and the chosen day beside it.

// The chart colors again, one for each kind of thing. Every item also has its name and icon.
const KINDS = {
  planned: { name: 'Payments', color: '#AE5932', icon: 'Installment' },
  health: { name: 'Care', color: '#00929C', icon: 'Vet Care' },
  releases: { name: 'Handovers', color: '#C08A1A', icon: 'cat' },
  follow_ups: { name: 'Follow-Ups', color: '#2F6DB0', icon: 'Reservation Fee' },
  debts: { name: 'Loans', color: '#728F2E', icon: 'loan' },
  goals: { name: 'Goals', color: '#B0406A', icon: 'check' }
};
export const kindIcon = (item) => (item.type === 'planned' && item.category ? categoryIcon(item.category) : icon(KINDS[item.type]?.icon || 'none'));

const amountOf = (i) => (i.amount_php === null ? '' : `<span class="tabular ${i.tx_type === 'Income' ? 'positive' : ''}">${i.tx_type === 'Income' ? '+' : ''}${esc(formatPhp(i.amount_php))}</span>`);

/** One thing on a day. `late` says on which day it was due. */
export const renderDayItem = (i, { late = '' } = {}) => `
  <li class="day-item ${i.is_done ? 'is-done' : ''}"><a href="${i.link}" data-link="${i.link}">
    <span class="day-icon" style="--mark:${KINDS[i.type].color}">${i.is_done ? icon('check') : kindIcon(i)}</span>
    <span class="day-text"><strong>${esc(i.title)}</strong>${late || i.detail ? `<small>${[late ? `<b class="negative">${esc(late)}</b>` : '', esc(i.detail)].filter(Boolean).join(', ')}</small>` : ''}</span>
    ${amountOf(i)}</a></li>`;

/**
 * Mounts the calendar. `types` limits what is on it, `mode` is "month" or "week".
 * `side(day, items)` can replace the panel of the chosen day, `onSide` wires it up.
 */
export function mountAgenda(box, { mode = 'month', types = null, account = currentAccountId(), label = 'Calendar', selected = todayLocal(), side = null, onSide = () => {}, onDay = () => {}, isStale = () => false }) {
  const known = new Map(); // first day shown -> items of those days
  const hidden = new Set();
  let day = selected;
  let ticket = 0;

  box.classList.add('agenda', `agenda-${mode}`);
  box.innerHTML = '<div data-cal></div><div class="agenda-day" data-side></div>';
  const cal = box.querySelector('[data-cal]');
  const panel = box.querySelector('[data-side]');

  async function fetchDays(force = false) {
    const days = daysShown(day, mode);
    if (!force && known.has(days[0])) return known.get(days[0]);
    const query = new URLSearchParams({ from: days[0], to: days[days.length - 1] });
    if (account) query.set('account', account);
    const { items } = await apiFetch(`/api/owner/calendar?${query}`);
    const wanted = items.filter((i) => !types || types.includes(i.type)).map((i) => ({ ...i, color: KINDS[i.type].color }));
    known.set(days[0], wanted);
    return wanted;
  }

  function draw(items, focus) {
    const shown = items.filter((i) => !hidden.has(i.type));
    drawCalendar(cal, { selected: day, mode, label, itemsOf: (iso) => shown.filter((i) => i.date === iso), onMove: go });
    const present = Object.keys(KINDS).filter((t) => (!types || types.includes(t)) && items.some((i) => i.type === t));
    if (mode === 'month' && present.length > 1) {
      cal.insertAdjacentHTML('beforeend', `<div class="cal-key" role="group" aria-label="Show on the calendar">${present.map((t) => `
        <button type="button" data-kind="${t}" aria-pressed="${!hidden.has(t)}"><i style="--mark:${KINDS[t].color}"></i>${KINDS[t].name}</button>`).join('')}</div>`);
      cal.querySelectorAll('[data-kind]').forEach((b) => b.addEventListener('click', () => {
        if (!hidden.delete(b.dataset.kind)) hidden.add(b.dataset.kind);
        draw(items, `[data-kind="${b.dataset.kind}"]`);
      }));
    }
    const list = shown.filter((i) => i.date === day);
    panel.innerHTML = side ? side(day, list) : `
      <h3>${longDate(day)}</h3>
      ${list.length === 0 ? '<p class="muted">Nothing on this day.</p>' : `<ul class="day-list">${list.map((i) => renderDayItem(i)).join('')}</ul>`}`;
    onSide(panel, day, list);
    if (focus) cal.querySelector(focus)?.focus({ preventScroll: true });
  }

  async function go(iso = day, { focus = '', picked = false, force = false } = {}) {
    const moved = iso !== day;
    day = iso;
    const mine = ++ticket;
    try {
      const items = await fetchDays(force);
      if (mine !== ticket || isStale() || !box.isConnected) return;
      draw(items, focus);
      if (moved || picked) onDay(iso, picked);
    } catch (err) {
      if (mine !== ticket || isStale()) return;
      cal.innerHTML = `<p class="notice notice-error" role="alert">${esc(err.message)}</p><button type="button" class="btn btn-outline" data-again>Try Again</button>`;
      cal.querySelector('[data-again]').addEventListener('click', () => go());
    }
  }

  const ready = go();
  return {
    ready,
    go,
    day: () => day,
    /** Forgets what was loaded, after something changed. */
    reload: () => {
      known.clear();
      return go(day, { force: true });
    }
  };
}

