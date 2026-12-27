import { apiFetch, esc, exactPhp, formatDate, nearDate, parseMoney, plural, shiftDate, todayLocal } from '../../api.js';
import { act, field, moneyField, openForm } from '../../forms.js';
import { FINANCES, plainAmount } from '../../money.js';

const urlOf = (o) => `${FINANCES}/planned/${o.plan_id}/occurrences/${o.id}`;

/** Which cats an entry is shared with if it were recorded now. Groups change, so this is asked each time. */
async function sharingNow(entry) {
  if (entry.tx_type !== 'Expense' || entry.grouping_mode === 'Unassigned') return '';
  const query = new URLSearchParams({ grouping_mode: entry.grouping_mode });
  if (entry.cat_id) query.set('cat_id', entry.cat_id);
  if (entry.group_id) query.set('group_id', entry.group_id);
  try {
    const { cats, warning } = await apiFetch(`${FINANCES}/share-preview?${query}`);
    return `<p class="muted small">Shared evenly between ${plural(cats.length, 'cat')}: ${esc(cats.map((c) => c.name).join(', '))}.</p>${warning ? `<p class="notice notice-warn small">${esc(warning)}</p>` : ''}`;
  } catch (err) {
    return `<p class="notice notice-error">${esc(err.message)} Edit the planned payment first.</p>`;
  }
}

/** Records one due date with the day it was really paid. `replace` records a new entry for one that was voided. */
export async function recordOccurrence({ plan, occurrence: o, replace = false, reload }) {
  const today = todayLocal();
  const early = !replace && o.effective_due_date > today;
  const sharing = await sharingNow(plan.entry);
  openForm({
    title: replace ? 'Record a Replacement' : early ? `Record Early on ${formatDate(today)}` : `Record ${plan.name}`,
    submitLabel: replace ? 'Record Replacement' : early ? 'Record Early' : plan.entry.tx_type === 'Income' ? 'Record Income' : 'Record Expense',
    record: o,
    reload,
    fields: `
      <p>${esc(plan.name)}, due ${formatDate(o.original_due_date)}${o.postponed ? `, postponed to ${formatDate(o.effective_due_date)}` : ''}.${replace ? ' The voided entry stays in the ledger and in the history of this plan.' : early ? ' The due date is kept for the history.' : ''}</p>
      ${moneyField('amount_php', 'Amount', plainAmount(plan.entry.amount_php), { required: true, hint: 'Change it if this time was different. The plan keeps its own amount.' })}
      ${field('paid_date', 'Paid On', `type="date" required max="${today}"`, today)}
      <p class="muted small">Account: ${esc(plan.account_name)}</p>
      ${sharing}`,
    onSubmit: async (data, { save }) => {
      const amount = parseMoney(data.get('amount_php'));
      await save(`${urlOf(o)}/${replace ? 'replace' : 'record'}`, { body: { paid_date: data.get('paid_date'), amount_php: amount } });
      return `${plan.name}: ${exactPhp(amount)} recorded.`;
    }
  });
}

export const skipOccurrence = ({ plan, occurrence: o, reload }) => act({
  url: `${urlOf(o)}/skip`, record: o, message: 'Skipped.', done: reload,
  confirm: {
    title: 'Skip this date?', message: `${plan.name} due ${formatDate(o.original_due_date)} will not be recorded, and no money is counted. Later dates stay.`,
    confirmLabel: 'Skip This Date', input: { label: 'Reason', required: true }
  }
});

export const postponeOccurrence = ({ plan, occurrence: o, reload }) => openForm({
  title: `Postpone ${plan.name}`,
  submitLabel: 'Postpone',
  record: o,
  reload,
  fields: `
    <p>Due ${nearDate(o.effective_due_date)}. Only this date moves. The others stay where they are.</p>
    ${field('new_date', 'New Date', `type="date" required min="${shiftDate(todayLocal(), 1)}"`, shiftDate(o.effective_due_date > todayLocal() ? o.effective_due_date : todayLocal(), 7))}`,
  onSubmit: async (data, { save }) => {
    await save(`${urlOf(o)}/postpone`, { body: { new_date: data.get('new_date') } });
    return `Postponed to ${formatDate(data.get('new_date'))}.`;
  }
});
