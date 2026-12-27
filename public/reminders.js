import { apiFetch, esc, formatPhp, maskAmounts, plural, todayLocal } from './api.js';
import { dateTile } from './calendar.js';
import { openHealthForm } from './catActions.js';
import { openEntryPopup } from './entryPopup.js';
import { showProblem, toast } from './layers.js';
import { FINANCES } from './money.js';
import { recordOccurrence } from './views/finances/occurrence.js';

export const TYPE_NAMES = {
  health: 'Care', payments: 'Buyer Payment', follow_ups: 'Follow-Up', releases: 'Handover', supplies: 'Supplies', planned: 'Planned Payment',
  debts: 'Loan', low_balance: 'Low Balance', budgets: 'Budget'
};
export const BUCKETS = [['Overdue', 'Overdue'], ['Today', 'Due Today'], ['Next 7 days', 'Next 7 Days'], ['Later', 'Later']];

// These open a form here. Everything else leads to the record it is about.
const opensForm = (i) => i.type === 'health' || i.type === 'supplies' || (i.type === 'planned' && !i.critical);

/** The next step in one or two words. The full wording is read out. */
const SHORT = { health: 'Record', planned: 'Record', supplies: 'Record', payments: 'Open', follow_ups: 'Open', releases: 'Open', debts: 'Open', low_balance: 'Open', budgets: 'Open' };

/** One reminder: its date, what it is, why, and one next step. `extra` holds more buttons. */
export function renderReminder(item, { extra = '', from = '' } = {}) {
  const today = todayLocal();
  const late = item.date && item.date < today;
  const also = item.also?.length > 0 ? `. Also: ${item.also.map((a) => maskAmounts(a.reason || a)).join('; ')}` : '';
  // The type is only said when the title does not make it clear
  const why = item.type === 'health' ? TYPE_NAMES.health : item.type === 'planned' && !item.critical ? TYPE_NAMES.planned : maskAmounts(item.reason).split('. ')[0].replace(/\.$/, '');
  const amount = item.amount_php && ['planned', 'debts'].includes(item.type) ? `<span class="tabular">${esc(formatPhp(item.amount_php))}</span>, ` : '';
  const label = `${SHORT[item.type]}: ${item.title}`;
  return `
    <li class="reminder-row ${item.is_read ? 'is-read' : ''} ${late ? 'is-late' : ''}">
      ${from ? '' : dateTile(item.date, { tone: late ? 'is-late' : '' })}
      <div class="ruled-main"><strong>${esc(item.title)}</strong>
        <span class="ruled-note">${amount}${from && late ? `<b class="negative">${esc(lateBy(item.date, today))}</b>, ` : ''}${esc(why)}${esc(also)}</span></div>
      <span class="tx-actions">
        ${opensForm(item) ? `<button type="button" class="btn btn-sm btn-outline" data-remind="${esc(item.key)}" aria-label="${esc(label)}">${SHORT[item.type]}</button>`
          : `<a class="btn btn-sm btn-outline" href="${item.link}" data-link="${item.link}" aria-label="${esc(label)}">${SHORT[item.type]}</a>`}
        ${extra}
      </span>
    </li>`;
}
const lateBy = (date, today) => `${plural(Math.round((Date.parse(today) - Date.parse(date)) / 86400000), 'day')} late`;

/** Wires the next-step buttons of the reminders inside `root`. */
export function bindReminders(root, items, reload) {
  root.querySelectorAll('[data-remind]').forEach((btn) => btn.addEventListener('click', async () => {
    const item = items.find((i) => i.key === btn.dataset.remind);
    try {
      if (item.type === 'health') {
        const { cat } = await apiFetch(`/api/owner/cats/${item.cat_id}`);
        openHealthForm({ cat, preset: { log_type: item.log_type, title: item.log_title }, reload });
      } else if (item.type === 'supplies') {
        await openEntryPopup({
          context: { category: item.category },
          onSaved: (message) => {
            if (message) toast(message);
            reload();
          }
        });
      } else {
        const { plan } = await apiFetch(`${FINANCES}/planned/${item.plan_id}`);
        const occurrence = plan.pending.find((o) => o.id === item.occurrence_id);
        if (occurrence) await recordOccurrence({ plan, occurrence, reload });
        else reload();
      }
    } catch (err) {
      await showProblem({ title: 'Could Not Open', message: err.message });
    }
  }));
}
