import { apiFetch, esc, formatPhp, maskAmounts, nearDate } from './api.js';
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

/** One reminder: what, when, why, where it comes from, and one next step. `extra` holds more buttons. */
export function renderReminder(item, { extra = '', primary = false } = {}) {
  const look = `btn btn-sm ${primary ? 'btn-primary' : 'btn-outline'}`;
  const also = item.also?.length > 0 ? ` Also: ${item.also.map((a) => maskAmounts(a.reason || a)).join('; ')}.` : '';
  return `
    <li class="reminder-row ${item.is_read ? 'is-read' : ''} ${item.critical ? 'is-critical' : ''}">
      <div class="ruled-main"><strong>${esc(item.title)}</strong>
        <span class="ruled-note">${esc(maskAmounts(item.reason).replace(/([^.!?])$/, '$1.'))}${esc(also)}</span>
        <span class="ruled-note">${TYPE_NAMES[item.type] || ''}${item.date ? `, ${esc(nearDate(item.date))}` : ''}${item.amount_php && ['planned', 'debts'].includes(item.type) ? `, <span class="tabular">${esc(formatPhp(item.amount_php))}</span>` : ''}</span></div>
      <span class="tx-actions">
        ${opensForm(item) ? `<button type="button" class="${look}" data-remind="${esc(item.key)}">${esc(item.action)}</button>`
          : `<a class="${look}" href="${item.link}" data-link="${item.link}">${esc(item.action)}</a>`}
        ${extra}
      </span>
    </li>`;
}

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
