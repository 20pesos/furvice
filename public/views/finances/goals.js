import { apiFetch, esc, formatDate, formatInstant, formatPhp, parseMoney, plural } from '../../api.js';
import { act, field, moneyField, openForm } from '../../forms.js';
import { FINANCES, meter, plainAmount } from '../../money.js';
import { groupsOf, page } from './page.js';

const goalForm = (goal, reload) => openForm({
  title: goal ? 'Edit Goal' : 'New Goal',
  submitLabel: goal ? 'Save Goal' : 'Add Goal',
  record: goal,
  reload,
  fields: `
    ${field('name', 'Saving For', 'type="text" required maxlength="80"', goal?.name)}
    ${moneyField('target_php', 'Target Amount', plainAmount(goal?.target_php), { required: true })}
    ${goal ? '' : moneyField('saved_php', 'Already Saved (optional)')}
    ${field('target_date', 'Target Date (optional)', 'type="date"', goal?.target_date)}
    ${field('note', 'Why (optional)', 'type="text" maxlength="240"', goal?.note)}`,
  onSubmit: async (data, { save }) => {
    await save(`${FINANCES}/goals${goal ? `/${goal.id}` : ''}`, {
      method: goal ? 'PATCH' : 'POST',
      body: {
        name: data.get('name').trim(), target_php: parseMoney(data.get('target_php')), target_date: data.get('target_date') || null, note: data.get('note').trim(),
        ...(goal ? {} : { saved_php: parseMoney(data.get('saved_php')) })
      }
    });
    return goal ? 'Goal saved.' : 'Goal added.';
  }
});

const savingsForm = (goal, takeOut, reload) => openForm({
  title: takeOut ? `Take Out of ${goal.name}` : `Add to ${goal.name}`,
  submitLabel: takeOut ? 'Note Withdrawal' : 'Note Savings',
  record: goal,
  reload,
  fields: `
    <p class="muted">This is a note about what you set aside. No account balance changes.</p>
    ${moneyField('amount_php', 'Amount', '', { required: true, hint: takeOut ? `You have ${esc(formatPhp(goal.saved_php))} noted.` : '' })}
    ${field('note', 'Note (optional)', 'type="text" maxlength="160"')}`,
  onSubmit: async (data, { save }) => {
    const { saved_php: saved } = await save(`${FINANCES}/goals/${goal.id}/savings`, { body: { amount_php: parseMoney(data.get('amount_php')), take_out: takeOut, note: data.get('note').trim() } });
    return `${formatPhp(saved)} saved now.`;
  }
});

function goalNote(g) {
  if (g.over_php > 0) return `${formatPhp(g.over_php)} over the target`;
  if (g.left_php === 0) return g.status === 'Reached' ? 'Reached' : 'You have the full amount';
  return [
    `${formatPhp(g.left_php)} to go`,
    g.target_date ? `target ${formatDate(g.target_date)}` : '',
    g.needed_per_month_php ? `about ${formatPhp(g.needed_per_month_php)} a month needed` : '',
    g.expected_date ? `at your pace so far, ${formatDate(g.expected_date)}` : ''
  ].filter(Boolean).join(', ');
}

const history = (g) => [
  ...g.savings.map((s) => ({ at: s.saved_date, text: `${s.is_start ? 'Started with' : s.amount_php < 0 ? 'Took out' : 'Added'} ${formatPhp(Math.abs(s.amount_php))}${s.note ? `: ${s.note}` : ''}`, date: formatDate(s.saved_date) })),
  ...g.events.map((e) => ({ at: e.created_at, text: e.what, date: formatInstant(e.created_at) }))
].sort((a, b) => b.at.localeCompare(a.at));

const goalRow = (g) => {
  const events = history(g);
  return `
    <li class="goal-row">
      <div class="goal-head"><strong>${esc(g.name)}</strong><span class="tabular"><strong>${esc(formatPhp(g.saved_php))}</strong> of ${esc(formatPhp(g.target_php))}</span></div>
      ${meter(g.saved_php / g.target_php, 'ok')}
      <span class="ruled-note tabular">${esc(goalNote(g))}</span>
      ${g.note ? `<span class="ruled-note">${esc(g.note)}</span>` : ''}
      <details id="goal-${g.id}"><summary>${plural(events.length, 'event')}</summary><ul class="audit-list">${events.map((e) => `<li><span class="muted small tabular">${esc(e.date)}</span><span>${esc(e.text)}</span></li>`).join('')}</ul></details>
      <span class="tx-actions">
        ${g.status === 'Active' ? `
          <button type="button" class="btn btn-outline btn-sm" data-add="${g.id}">Add Savings</button>
          ${g.saved_php > 0 ? `<button type="button" class="btn btn-quiet btn-sm" data-take="${g.id}">Take Out</button>` : ''}
          <button type="button" class="btn btn-quiet btn-sm" data-reached="${g.id}">Mark as Reached</button>
          <button type="button" class="btn btn-quiet btn-sm" data-pause="${g.id}">Pause</button>`
          : `<button type="button" class="btn btn-quiet btn-sm" data-activate="${g.id}">Make Active</button>`}
        <button type="button" class="btn btn-quiet btn-sm" data-edit="${g.id}">Edit</button>
        <button type="button" class="btn btn-quiet btn-sm" data-delete="${g.id}">Delete</button>
      </span>
    </li>`;
};

export const renderGoals = page({
  title: 'Goals',
  intro: 'Keep track of what you set aside. This does not move money between accounts.',
  button: 'New Goal',
  fetch: () => apiFetch(`${FINANCES}/goals`),
  draw: ({ goals }) => (goals.length === 0
    ? '<p class="empty-note">No goals yet. A vet emergency fund or a new enclosure are common ones.</p>'
    : groupsOf(['Active', 'Paused', 'Reached'].map((status) => [status, goals.filter((g) => g.status === status)])).map(([status, list]) => `
      <section class="money-group"><h2>${status}</h2><ul class="ruled-list">${list.map(goalRow).join('')}</ul></section>`).join('')),
  bind: ({ data, load, on }) => {
    const of = (id) => data.goals.find((g) => g.id === id);
    const setStatus = (status, message) => (id) => act({ url: `${FINANCES}/goals/${id}`, method: 'PATCH', record: of(id), body: { status }, message, done: load });
    on('new', () => goalForm(null, load));
    on('edit', (id) => goalForm(of(id), load));
    on('add', (id) => savingsForm(of(id), false, load));
    on('take', (id) => savingsForm(of(id), true, load));
    on('reached', setStatus('Reached', 'Marked as reached. No money moved.'));
    on('pause', setStatus('Paused', 'Goal paused.'));
    on('activate', setStatus('Active', 'Goal is active again.'));
    on('delete', (id) => act({
      url: `${FINANCES}/goals/${id}`, method: 'DELETE', record: of(id), message: 'Goal deleted.', done: load,
      confirm: { title: `Delete "${of(id).name}"?`, message: 'Its savings notes are deleted too. Your accounts do not change.', confirmLabel: 'Delete Goal', danger: true }
    }));
  }
});
