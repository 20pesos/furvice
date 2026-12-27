import { MONEY_INPUT, apiFetch, esc, formatDate, formatPhp, parseMoney, todayLocal } from '../api.js';
import { renderBalanceLine } from '../charts.js';
import { describeSchedule, openEntryPopup } from '../entryPopup.js';
import { icon } from '../icons.js';
import { openLabels } from '../labels.js';
import { openLayer, toast } from '../layers.js';
import { EXPENSE_CATEGORIES, FINANCES, act, bindChips, openForm, renderChips, renderFinanceTabs, showCurrentTab, signedMoney } from '../money.js';

const shift = (days) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const field = (name, label, attrs, value = '', hint = '') => `
  <div class="field">
    <label for="f-${name}">${label}</label>
    ${hint ? `<span class="field-hint">${hint}</span>` : ''}
    <input id="f-${name}" name="${name}" ${attrs} value="${esc(value ?? '')}" />
  </div>`;
const plain = (value) => (value === null || value === undefined ? '' : String(value));
const bar = (share, status = '') => `<span class="meter ${status}" aria-hidden="true"><span style="width:${Math.min(100, Math.max(0, share * 100)).toFixed(1)}%"></span></span>`;

/** Shared frame: tabs, heading, one main button, then the page. `draw` returns the HTML and `bind` wires it up. */
function page({ title, intro, button = '', fetch, draw, bind }) {
  return async ({ root, isStale }) => {
    async function load() {
      const data = await fetch();
      if (isStale()) return;
      root.innerHTML = `
        <div class="container finances money-page">
          ${renderFinanceTabs()}
          <header class="page-head">
            <h1>${title}</h1>
            ${button ? `<button type="button" class="btn btn-primary" data-new>${button}</button>` : ''}
            <p class="muted">${intro}</p>
          </header>
          ${draw(data)}
        </div>`;
      showCurrentTab(root);
      const on = (name, handler) => root.querySelectorAll(`[data-${name}]`).forEach((el) => {
        el.addEventListener('click', () => handler(Number(el.getAttribute(`data-${name}`)), el));
      });
      bind({ root, data, load, on });
    }
    await load();
  };
}

// ---------- Accounts ----------

const accountForm = (account, load) => openForm({
  title: account ? 'Edit Account' : 'New Account',
  fields: `
    ${field('name', 'Name', 'type="text" required maxlength="80"', account?.name)}
    ${account ? '' : `
      <fieldset class="field"><legend>Kind</legend>
        <div class="chip-group">${renderChips('kind', ['GCash', 'Bank Transfer', 'Cash'].map((k) => ({ value: k, label: k })), ['GCash'])}</div>
      </fieldset>`}
    ${field('opening', 'Opening Balance', 'type="text" inputmode="text" pattern="-?[0-9,]+([.][0-9]{1,2})?" title="Numbers only, for example 1,250.50"', plain(account?.opening_php), 'What was in it before your first entry here.')}
    ${field('low', 'Warn Me Below (Optional)', MONEY_INPUT, plain(account?.low_balance_php))}`,
  onReady: (form) => bindChips(form, 'kind'),
  onSubmit: async (data, layer) => {
    await apiFetch(`${FINANCES}/accounts${account ? `/${account.id}` : ''}`, {
      method: account ? 'PATCH' : 'POST',
      body: {
        name: data.get('name'),
        kind: layer.body.querySelector('[data-chip="kind"][aria-pressed="true"]')?.dataset.value,
        opening_php: parseMoney(data.get('opening')),
        low_balance_php: parseMoney(data.get('low'))
      }
    });
    load();
    return 'Account saved.';
  }
});

const adjustForm = (account, load) => openForm({
  title: `Correct ${account.name}`,
  submitLabel: 'Correct Balance',
  fields: `
    <p>It shows ${esc(formatPhp(account.balance_php))} now.</p>
    ${field('balance', 'Real Balance', 'type="text" required pattern="-?[0-9,]+([.][0-9]{1,2})?" title="Numbers only, for example 1,250.50"')}
    <fieldset class="field">
      <legend>How to Correct It</legend>
      <label class="check-label"><input type="radio" name="method" value="record" checked /> Record the difference as income or an expense</label>
      <label class="check-label"><input type="radio" name="method" value="opening" /> Change the opening balance</label>
    </fieldset>`,
  onSubmit: async (data) => {
    await apiFetch(`${FINANCES}/accounts/${account.id}/adjust`, {
      method: 'POST', body: { balance_php: parseMoney(data.get('balance')), method: data.get('method') }
    });
    load();
    return 'Balance corrected.';
  }
});

const renderAccounts = page({
  title: 'Accounts',
  intro: 'Where your money is. Reservation payments go to the first account of their kind.',
  button: 'New Account',
  fetch: () => apiFetch(`${FINANCES}/accounts`),
  draw: ({ accounts, transfers }) => {
    const total = accounts.reduce((sum, a) => sum + a.balance_php, 0);
    return `
      <ul class="ruled-list">
        ${accounts.map((a) => `
          <li class="account-row ${a.is_archived ? 'is-quiet' : ''}">
            ${icon(a.kind)}
            <div class="ruled-main"><strong>${esc(a.name)}</strong>
              <span class="ruled-note">${[
                a.is_archived ? 'Archived' : a.kind === a.name ? '' : esc(a.kind),
                a.low_balance_php !== null && a.balance_php < a.low_balance_php ? `<span class="negative">Below ${esc(formatPhp(a.low_balance_php))}</span>` : ''
              ].filter(Boolean).join(', ')}</span></div>
            <strong class="account-balance tabular">${signedMoney(a.balance_php)}</strong>
            <span class="tx-actions">
              ${a.is_archived ? '' : `<button type="button" class="btn btn-quiet btn-sm" data-adjust="${a.id}">Correct Balance</button>`}
              <button type="button" class="btn btn-quiet btn-sm" data-edit="${a.id}">Edit</button>
              ${a.is_default ? '' : `
                <button type="button" class="btn btn-quiet btn-sm" data-archive="${a.id}">${a.is_archived ? 'Use Again' : 'Archive'}</button>
                <button type="button" class="icon-btn icon-btn-danger" data-delete="${a.id}" aria-label="Delete ${esc(a.name)}">${icon('close')}</button>`}
            </span>
          </li>`).join('')}
        <li class="account-row account-total"><span></span><strong class="ruled-main">Total</strong><strong class="account-balance tabular">${signedMoney(total)}</strong><span></span></li>
      </ul>

      <section class="finance-section">
        <div class="section-row"><h2>Transfers</h2><button type="button" class="btn btn-outline" data-transfer>Transfer Money</button></div>
        ${transfers.length === 0 ? '<p class="muted">No transfers yet. Moving money between accounts does not count as income or an expense.</p>' : `
          <ul class="ruled-list">
            ${transfers.map((t) => `
              <li class="ruled-row">
                <div class="ruled-main"><strong>${esc(t.from_name)} to ${esc(t.to_name)}</strong>
                  <span class="ruled-note">${formatDate(t.tx_date)}${t.note ? `, ${esc(t.note)}` : ''}</span></div>
                <span class="tabular">${esc(formatPhp(t.amount_php))}</span>
                <button type="button" class="icon-btn icon-btn-danger" data-undo="${t.id}" aria-label="Delete this transfer">${icon('close')}</button>
              </li>`).join('')}
          </ul>`}
      </section>`;
  },
  bind: ({ data, load, on }) => {
    const of = (id) => data.accounts.find((a) => a.id === id);
    on('new', () => accountForm(null, load));
    on('edit', (id) => accountForm(of(id), load));
    on('adjust', (id) => adjustForm(of(id), load));
    on('archive', (id) => act({
      url: `/accounts/${id}`, method: 'PATCH', body: { is_archived: !of(id).is_archived },
      message: of(id).is_archived ? 'Account is in use again.' : 'Account archived. Its records and balance stay.', done: load
    }));
    on('delete', (id) => act({
      url: `/accounts/${id}`, method: 'DELETE', done: load,
      confirm: { title: `Delete ${of(id).name}?`, message: 'Only an account with no records can be deleted.', confirmLabel: 'Delete Account', danger: true }
    }));
    on('transfer', () => openEntryPopup({ transfer: true, onSaved: (m) => { if (m) toast(m); load(); } }));
    on('undo', (id) => act({
      url: `/transfers/${id}`, method: 'DELETE', done: load, message: 'Transfer deleted.',
      confirm: { title: 'Delete this transfer?', message: 'The money goes back to the account it came from.', confirmLabel: 'Delete Transfer', danger: true }
    }));
  }
});

// ---------- Budgets ----------

const STATUS_CLASS = { 'On Track': 'ok', 'Trending Over': 'warn', 'Over Budget': 'over' };
const PERIODS = ['Weekly', 'Monthly', 'Yearly', 'One-Time'];

const budgetCovers = (b, labels) => (b.categories.length + b.label_ids.length === 0 ? 'All expenses'
  : [...b.categories, ...labels.filter((l) => b.label_ids.includes(l.id)).map((l) => l.name)].join(', '));

function budgetForm(budget, labels, done) {
  openForm({
    title: budget ? 'Edit Budget' : 'New Budget',
    submitLabel: 'Save Budget',
    fields: `
      ${field('name', 'Name', 'type="text" required maxlength="80"', budget?.name)}
      ${field('amount', 'Amount', `${MONEY_INPUT} required`, plain(budget?.amount_php))}
      <fieldset class="field"><legend>Period</legend>
        <div class="chip-group">${renderChips('period', PERIODS.map((p) => ({ value: p, label: p })), [budget?.period || 'Monthly'])}</div>
      </fieldset>
      <div class="form-grid" data-one-time>
        ${field('start', 'From', 'type="date"', budget?.start_date || todayLocal())}
        ${field('end', 'To', 'type="date"', budget?.end_date)}
      </div>
      <fieldset class="field"><legend>Categories</legend>
        <span class="field-hint">Choose none, and no labels, to count every expense.</span>
        <div class="chip-group">${renderChips('categories', EXPENSE_CATEGORIES.map((c) => ({ value: c, label: c })), budget?.categories || [])}</div>
      </fieldset>
      ${labels.length === 0 ? '' : `
        <fieldset class="field"><legend>Labels</legend>
          <div class="chip-group">${renderChips('labels', labels.map((l) => ({ value: String(l.id), label: l.name })), (budget?.label_ids || []).map(String))}</div>
        </fieldset>`}`,
    onReady: (form) => {
      const dates = form.querySelector('[data-one-time]');
      const showDates = ([period]) => { dates.hidden = period !== 'One-Time'; };
      bindChips(form, 'period', { onChange: showDates });
      bindChips(form, 'categories', { multiple: true });
      bindChips(form, 'labels', { multiple: true });
      showDates([budget?.period || 'Monthly']);
    },
    onSubmit: async (data, layer) => {
      const chosen = (name) => [...layer.body.querySelectorAll(`[data-chip="${name}"][aria-pressed="true"]`)].map((c) => c.dataset.value);
      await apiFetch(`${FINANCES}/budgets${budget ? `/${budget.id}` : ''}`, {
        method: budget ? 'PATCH' : 'POST',
        body: {
          name: data.get('name'), amount_php: parseMoney(data.get('amount')), period: chosen('period')[0],
          categories: chosen('categories'), label_ids: chosen('labels').map(Number),
          start_date: data.get('start') || null, end_date: data.get('end') || null
        }
      });
      done();
      return 'Budget saved.';
    }
  });
}

async function openBudget(id, labels, load) {
  const layer = openLayer({ title: 'Budget', className: 'layer-wide', body: '<p class="muted">Loading...</p>' });
  const { budget: b } = await apiFetch(`${FINANCES}/budgets/${id}`);
  if (!layer.isOpen) return;
  // Skip the empty periods before the first record
  const firstUsed = b.past.findIndex((p) => p.spent_php > 0);
  const past = firstUsed === -1 ? [] : b.past.slice(firstUsed);
  const most = Math.max(b.amount_php, ...past.map((p) => p.spent_php));
  layer.body.innerHTML = `
    <h3 class="budget-title">${esc(b.name)}</h3>
    <p class="muted">${esc(budgetCovers(b, labels))}. ${formatDate(b.from)} to ${formatDate(b.to)}.</p>
    <dl class="info-list">
      <div><dt>Spent so far</dt><dd class="tabular">${esc(formatPhp(b.spent_php))}</dd></div>
      <div><dt>Planned payments to come</dt><dd class="tabular">${esc(formatPhp(b.planned_php))}</dd></div>
      <div><dt>Usual spending for the days left</dt><dd class="tabular">${b.period === 'One-Time' ? 'Not used for one-time budgets' : esc(formatPhp(b.usual_php))}</dd></div>
      <div><dt><strong>Expected by the end</strong></dt><dd class="tabular"><strong>${esc(formatPhp(b.expected_php))}</strong> of ${esc(formatPhp(b.amount_php))}</dd></div>
    </dl>
    ${past.length === 0 ? '' : `
      <h3>Earlier Periods</h3>
      <ul class="ruled-list past-list">
        ${past.map((p) => `<li><span class="muted">${formatDate(p.from)}</span>${bar(p.spent_php / most, p.spent_php > b.amount_php ? 'over' : 'ok')}<span class="tabular">${esc(formatPhp(p.spent_php))}</span></li>`).join('')}
      </ul>`}
    <h3>Entries in This Budget</h3>
    ${b.entries.length === 0 ? '<p class="muted">Nothing spent in this period yet.</p>' : `
      <ul class="ruled-list">${b.entries.map((t) => `
        <li class="ruled-row"><div class="ruled-main"><strong>${esc(t.category)}</strong><span class="ruled-note">${formatDate(t.tx_date)}${t.description ? `, ${esc(t.description)}` : ''}</span></div>
          <span class="tabular">${esc(formatPhp(t.amount_php))}</span></li>`).join('')}</ul>`}
    <div class="layer-buttons">
      <button type="button" class="btn btn-outline" data-edit>Edit Budget</button>
      <button type="button" class="btn btn-quiet" data-archive>${b.is_archived ? 'Use Again' : 'Archive'}</button>
      <button type="button" class="btn btn-danger" data-delete>Delete</button>
    </div>`;
  const done = () => { layer.close(); load(); };
  layer.body.querySelector('[data-edit]').addEventListener('click', () => budgetForm(b, labels, done));
  layer.body.querySelector('[data-archive]').addEventListener('click', () => act({
    url: `/budgets/${id}`, method: 'PATCH', body: { is_archived: !b.is_archived }, message: b.is_archived ? 'Budget is in use again.' : 'Budget archived.', done
  }));
  layer.body.querySelector('[data-delete]').addEventListener('click', () => act({
    url: `/budgets/${id}`, method: 'DELETE', message: 'Budget deleted.', done,
    confirm: { title: `Delete "${b.name}"?`, message: 'Your entries stay as they are.', confirmLabel: 'Delete Budget', danger: true }
  }));
}

const budgetRow = (b, labels) => `
  <li><button type="button" class="budget-row" data-open="${b.id}">
    <span class="budget-name"><strong>${esc(b.name)}</strong><span class="ruled-note">${esc(budgetCovers(b, labels))}</span></span>
    <span class="budget-numbers tabular"><strong>${esc(formatPhp(b.spent_php))}</strong> of ${esc(formatPhp(b.amount_php))}</span>
    ${bar(b.spent_php / b.amount_php, STATUS_CLASS[b.status])}
    <span class="budget-status ${STATUS_CLASS[b.status]}">${b.status}</span>
    <span class="ruled-note tabular">${b.left_php < 0 ? `${esc(formatPhp(-b.left_php))} over` : `${esc(formatPhp(b.left_php))} left`}${b.days_left > 0 && b.left_php > 0 ? `, ${esc(formatPhp(b.daily_allowance_php))} a day for ${b.days_left} ${b.days_left === 1 ? 'day' : 'days'}` : ''}</span>
  </button></li>`;

const renderBudgets = page({
  title: 'Budgets',
  intro: 'Set a limit and see early if you are likely to pass it.',
  button: 'New Budget',
  fetch: async () => {
    const [{ budgets }, { labels }] = await Promise.all([apiFetch(`${FINANCES}/budgets`), apiFetch(`${FINANCES}/labels`)]);
    return { budgets, labels };
  },
  draw: ({ budgets, labels }) => {
    if (budgets.length === 0) return '<p class="empty-note">No budgets yet. A monthly food budget is a good first one.</p>';
    const groups = [...PERIODS.map((p) => [p, budgets.filter((b) => b.period === p && !b.is_archived)]), ['Archived', budgets.filter((b) => b.is_archived)]];
    return groups.filter(([, list]) => list.length > 0).map(([name, list]) => `
      <section class="money-group"><h2>${name}</h2><ul class="ruled-list">${list.map((b) => budgetRow(b, labels)).join('')}</ul></section>`).join('');
  },
  bind: ({ data, load, on }) => {
    on('new', () => budgetForm(null, data.labels, load));
    on('open', (id) => openBudget(id, data.labels, load));
  }
});

// ---------- Planned payments ----------

const renderPlanned = page({
  title: 'Planned Payments',
  intro: 'Bills and income you know are coming. Automatic ones are recorded on their due date.',
  button: 'New Planned Payment',
  fetch: () => apiFetch(`${FINANCES}/planned`),
  draw: ({ planned }) => {
    if (planned.length === 0) return '<p class="empty-note">Nothing planned yet. Try your monthly litter order or a yearly registration fee.</p>';
    const today = todayLocal();
    const groups = [
      ['Due', planned.filter((p) => p.next_date && p.next_date <= today)],
      ['Coming Up', planned.filter((p) => p.next_date && p.next_date > today)],
      ['Finished', planned.filter((p) => !p.next_date)]
    ];
    return groups.filter(([, list]) => list.length > 0).map(([name, list]) => `
      <section class="money-group"><h2>${name}</h2><ul class="ruled-list">
        ${list.map((p) => `
          <li class="plan-row">
            ${icon(p.entry.category)}
            <div class="ruled-main"><strong>${esc(p.name)}</strong>
              <span class="ruled-note">${esc(p.entry.category)}, ${esc(p.account_name)}. ${p.next_date ? esc(describeSchedule({ ...p, start_date: p.next_date })) : 'All payments done'}${p.is_automatic ? '. Automatic' : ''}</span>
              ${p.overdue_count > 0 ? `<span class="negative small">${p.overdue_count === 1 ? 'Overdue' : `${p.overdue_count} payments overdue`}${p.is_automatic ? '. It could not be recorded; check its cat or group' : ''}</span>` : ''}</div>
            <strong class="tabular ${p.entry.tx_type === 'Income' ? 'positive' : ''}">${p.entry.tx_type === 'Income' ? '+' : ''}${esc(formatPhp(p.entry.amount_php))}</strong>
            <span class="tx-actions">
              ${p.next_date ? `
                <button type="button" class="btn ${p.next_date <= today ? 'btn-primary' : 'btn-quiet'} btn-sm" data-confirm="${p.id}">${p.next_date <= today ? 'Record' : 'Record Now'}</button>
                <button type="button" class="btn btn-quiet btn-sm" data-skip="${p.id}">Skip</button>` : ''}
              <button type="button" class="icon-btn" data-edit="${p.id}" aria-label="Edit ${esc(p.name)}">${icon('pencil')}</button>
              <button type="button" class="icon-btn icon-btn-danger" data-delete="${p.id}" aria-label="Delete ${esc(p.name)}">${icon('close')}</button>
            </span>
          </li>`).join('')}
      </ul></section>`).join('');
  },
  bind: ({ data, load, on }) => {
    const of = (id) => data.planned.find((p) => p.id === id);
    const saved = (message) => { if (message) toast(message); load(); };
    on('new', () => openEntryPopup({ plan: {}, onSaved: saved }));
    on('edit', (id) => openEntryPopup({ plan: of(id), onSaved: saved }));
    on('confirm', (id) => act({ url: `/planned/${id}/confirm`, body: { due_date: of(id).next_date }, message: `${of(id).name} recorded.`, done: load }));
    on('skip', (id) => act({
      url: `/planned/${id}/skip`, body: { due_date: of(id).next_date }, message: 'Skipped.', done: load,
      confirm: { title: 'Skip this payment?', message: `${of(id).name} on ${formatDate(of(id).next_date)} will not be recorded.`, confirmLabel: 'Skip Payment' }
    }));
    on('delete', (id) => act({
      url: `/planned/${id}`, method: 'DELETE', message: 'Planned payment deleted.', done: load,
      confirm: { title: `Delete "${of(id).name}"?`, message: 'Payments already recorded stay in your history.', confirmLabel: 'Delete', danger: true }
    }));
  }
});

// ---------- Goals ----------

const goalForm = (goal, load) => openForm({
  title: goal ? 'Edit Goal' : 'New Goal',
  submitLabel: 'Save Goal',
  fields: `
    ${field('name', 'Saving For', 'type="text" required maxlength="80"', goal?.name)}
    ${field('target', 'Target Amount', `${MONEY_INPUT} required`, plain(goal?.target_php))}
    ${goal ? '' : field('saved', 'Already Saved (Optional)', MONEY_INPUT)}
    ${field('date', 'Target Date (Optional)', 'type="date"', goal?.target_date)}`,
  onSubmit: async (data) => {
    await apiFetch(`${FINANCES}/goals${goal ? `/${goal.id}` : ''}`, {
      method: goal ? 'PATCH' : 'POST',
      body: { name: data.get('name'), target_php: parseMoney(data.get('target')), saved_php: parseMoney(data.get('saved')), target_date: data.get('date') || null }
    });
    load();
    return 'Goal saved.';
  }
});

const savingsForm = (goal, takeOut, load) => openForm({
  title: takeOut ? `Take Out of ${goal.name}` : `Add to ${goal.name}`,
  submitLabel: takeOut ? 'Take Out' : 'Add',
  fields: field('amount', 'Amount', `${MONEY_INPUT} required`),
  onSubmit: async (data) => {
    await apiFetch(`${FINANCES}/goals/${goal.id}/savings`, { method: 'POST', body: { amount_php: parseMoney(data.get('amount')), take_out: takeOut } });
    load();
    return takeOut ? 'Amount taken out.' : 'Amount added.';
  }
});

const goalNote = (g) => {
  if (g.status === 'Reached') return 'Reached';
  if (g.left_php === 0) return 'You have the full amount';
  return [
    `${formatPhp(g.left_php)} to go`,
    g.target_date ? `target ${formatDate(g.target_date)}` : '',
    g.needed_per_month_php ? `about ${formatPhp(g.needed_per_month_php)} a month needed` : '',
    g.expected_date ? `at your pace, ${formatDate(g.expected_date)}` : ''
  ].filter(Boolean).join(', ');
};

const renderGoals = page({
  title: 'Goals',
  intro: 'Keep track of what you set aside. This does not move money between accounts.',
  button: 'New Goal',
  fetch: () => apiFetch(`${FINANCES}/goals`),
  draw: ({ goals }) => (goals.length === 0
    ? '<p class="empty-note">No goals yet. A vet emergency fund or a new enclosure are common ones.</p>'
    : ['Active', 'Paused', 'Reached'].map((status) => [status, goals.filter((g) => g.status === status)]).filter(([, l]) => l.length > 0).map(([status, list]) => `
      <section class="money-group"><h2>${status}</h2><ul class="ruled-list">
        ${list.map((g) => `
          <li class="goal-row">
            <div class="goal-head"><strong>${esc(g.name)}</strong><span class="tabular"><strong>${esc(formatPhp(g.saved_php))}</strong> of ${esc(formatPhp(g.target_php))}</span></div>
            ${bar(g.saved_php / g.target_php, 'ok')}
            <span class="ruled-note tabular">${esc(goalNote(g))}</span>
            <span class="tx-actions">
              ${g.status === 'Active' ? `
                <button type="button" class="btn btn-outline btn-sm" data-add="${g.id}">Add Money</button>
                ${g.saved_php > 0 ? `<button type="button" class="btn btn-quiet btn-sm" data-take="${g.id}">Take Out</button>` : ''}
                <button type="button" class="btn btn-quiet btn-sm" data-status="${g.id}" data-to="Reached">Mark as Reached</button>
                <button type="button" class="btn btn-quiet btn-sm" data-status="${g.id}" data-to="Paused">Pause</button>` : `
                <button type="button" class="btn btn-quiet btn-sm" data-status="${g.id}" data-to="Active">Make Active</button>`}
              <button type="button" class="icon-btn" data-edit="${g.id}" aria-label="Edit ${esc(g.name)}">${icon('pencil')}</button>
              <button type="button" class="icon-btn icon-btn-danger" data-delete="${g.id}" aria-label="Delete ${esc(g.name)}">${icon('close')}</button>
            </span>
          </li>`).join('')}
      </ul></section>`).join('')),
  bind: ({ data, load, on }) => {
    const of = (id) => data.goals.find((g) => g.id === id);
    on('new', () => goalForm(null, load));
    on('edit', (id) => goalForm(of(id), load));
    on('add', (id) => savingsForm(of(id), false, load));
    on('take', (id) => savingsForm(of(id), true, load));
    on('status', (id, el) => act({ url: `/goals/${id}`, method: 'PATCH', body: { status: el.dataset.to }, done: load }));
    on('delete', (id) => act({
      url: `/goals/${id}`, method: 'DELETE', message: 'Goal deleted.', done: load,
      confirm: { title: `Delete "${of(id).name}"?`, message: 'Its savings notes are deleted too. Your accounts do not change.', confirmLabel: 'Delete Goal', danger: true }
    }));
  }
});

// ---------- Debts ----------

const accountSelect = (accounts, label) => `
  <div class="field"><label for="f-account">${label}</label>
    <select id="f-account" name="account">
      ${accounts.filter((a) => !a.is_archived).map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}
      <option value="">Do not change any balance</option>
    </select></div>`;

const debtForm = (debt, accounts, load) => openForm({
  title: debt ? 'Edit Debt' : 'New Debt',
  submitLabel: 'Save Debt',
  fields: `
    ${debt ? '' : `
      <fieldset class="field"><legend>Direction</legend>
        <div class="chip-group">${renderChips('direction', [{ value: 'Lent', label: 'I Lent' }, { value: 'Borrowed', label: 'I Borrowed' }], ['Lent'])}</div>
      </fieldset>`}
    ${field('person', 'With Whom', 'type="text" required maxlength="120"', debt?.person)}
    ${debt ? '' : field('amount', 'Amount', `${MONEY_INPUT} required`)}
    ${debt ? '' : accountSelect(accounts, 'Account')}
    ${field('note', 'What It Was For (Optional)', 'type="text" maxlength="240"', debt?.note)}
    <div class="form-grid">
      ${field('date', 'Date', `type="date" required max="${todayLocal()}"`, debt?.debt_date || todayLocal())}
      ${field('due', 'Due Date (Optional)', 'type="date"', debt?.due_date)}
    </div>`,
  onReady: (form) => bindChips(form, 'direction'),
  onSubmit: async (data, layer) => {
    await apiFetch(`${FINANCES}/debts${debt ? `/${debt.id}` : ''}`, {
      method: debt ? 'PATCH' : 'POST',
      body: {
        direction: layer.body.querySelector('[data-chip="direction"][aria-pressed="true"]')?.dataset.value,
        person: data.get('person'), note: data.get('note'), debt_date: data.get('date'), due_date: data.get('due') || null,
        ...(debt ? {} : { amount_php: parseMoney(data.get('amount')), account_id: Number(data.get('account')) || null })
      }
    });
    load();
    return 'Debt saved.';
  }
});

const debtMoveForm = (debt, effect, accounts, load) => openForm({
  title: effect === 'Repay' ? `Record a Repayment, ${debt.person}` : `Add to the Debt, ${debt.person}`,
  submitLabel: effect === 'Repay' ? 'Record Repayment' : 'Add to Debt',
  fields: `
    ${field('amount', 'Amount', `${MONEY_INPUT} required`, effect === 'Repay' ? plain(debt.left_php) : '')}
    ${accountSelect(accounts, 'Account')}
    ${field('date', 'Date', `type="date" required max="${todayLocal()}"`, todayLocal())}`,
  onSubmit: async (data) => {
    const { left_php: left } = await apiFetch(`${FINANCES}/debts/${debt.id}/moves`, {
      method: 'POST',
      body: { effect, amount_php: parseMoney(data.get('amount')), account_id: Number(data.get('account')) || null, tx_date: data.get('date') }
    });
    load();
    return left > 0 ? `${formatPhp(left)} left to repay.` : 'Paid back in full.';
  }
});

const renderDebts = page({
  title: 'Debts',
  intro: 'Money you lent or borrowed. It changes your balance, but is not counted as income or an expense.',
  button: 'New Debt',
  fetch: async () => {
    const [{ debts }, { accounts }] = await Promise.all([apiFetch(`${FINANCES}/debts`), apiFetch(`${FINANCES}/accounts`)]);
    return { debts, accounts };
  },
  draw: ({ debts }) => {
    if (debts.length === 0) return '<p class="empty-note">No debts recorded.</p>';
    const open = debts.filter((d) => d.status === 'Open');
    const groups = [['Owed to You', open.filter((d) => d.direction === 'Lent')], ['You Owe', open.filter((d) => d.direction === 'Borrowed')], ['Closed', debts.filter((d) => d.status !== 'Open')]];
    return groups.filter(([, list]) => list.length > 0).map(([name, list]) => `
      <section class="money-group"><h2>${name}</h2><ul class="ruled-list">
        ${list.map((d) => `
          <li class="goal-row">
            <div class="goal-head"><strong>${esc(d.person)}</strong><span class="tabular"><strong>${esc(formatPhp(d.left_php))}</strong> left of ${esc(formatPhp(d.amount_php))}</span></div>
            ${bar(d.repaid_php / d.amount_php, 'ok')}
            <span class="ruled-note">${[d.status === 'Open' ? '' : d.status === 'Paid' ? 'Paid back' : 'Forgiven', d.note, `since ${formatDate(d.debt_date)}`].filter(Boolean).map(esc).join(', ')}${d.status === 'Open' && d.due_date ? `, <span class="${d.due_date < todayLocal() ? 'negative' : ''}">due ${formatDate(d.due_date)}</span>` : ''}</span>
            <details><summary>${d.moves.length === 1 ? '1 record' : `${d.moves.length} records`}</summary>
              <ul class="plain-list tabular">${d.moves.map((m) => `<li>${formatDate(m.tx_date)}: ${m.debt_effect === 'Repay' ? 'repaid' : d.direction === 'Lent' ? 'lent' : 'borrowed'} ${esc(formatPhp(m.amount_php))}${m.account_name ? `, ${esc(m.account_name)}` : ', no balance changed'}</li>`).join('')}</ul></details>
            <span class="tx-actions">
              ${d.status === 'Open' ? `
                <button type="button" class="btn btn-outline btn-sm" data-repay="${d.id}">Record Repayment</button>
                <button type="button" class="btn btn-quiet btn-sm" data-more="${d.id}">Add to Debt</button>
                <button type="button" class="btn btn-quiet btn-sm" data-forgive="${d.id}">Forgive</button>`
                : d.status === 'Forgiven' ? `<button type="button" class="btn btn-quiet btn-sm" data-reopen="${d.id}">Reopen</button>` : ''}
              <button type="button" class="icon-btn" data-edit="${d.id}" aria-label="Edit debt with ${esc(d.person)}">${icon('pencil')}</button>
              <button type="button" class="icon-btn icon-btn-danger" data-delete="${d.id}" aria-label="Delete debt with ${esc(d.person)}">${icon('close')}</button>
            </span>
          </li>`).join('')}
      </ul></section>`).join('');
  },
  bind: ({ data, load, on }) => {
    const of = (id) => data.debts.find((d) => d.id === id);
    on('new', () => debtForm(null, data.accounts, load));
    on('edit', (id) => debtForm(of(id), data.accounts, load));
    on('repay', (id) => debtMoveForm(of(id), 'Repay', data.accounts, load));
    on('more', (id) => debtMoveForm(of(id), 'Increase', data.accounts, load));
    on('reopen', (id) => act({ url: `/debts/${id}`, method: 'PATCH', body: { status: 'Open' }, done: load }));
    on('forgive', (id) => act({
      url: `/debts/${id}`, method: 'PATCH', body: { status: 'Forgiven' }, message: 'Debt closed.', done: load,
      confirm: { title: 'Forgive this debt?', message: `The remaining ${formatPhp(of(id).left_php)} is dropped. Your balance does not change.`, confirmLabel: 'Forgive Debt' }
    }));
    on('delete', (id) => act({
      url: `/debts/${id}`, method: 'DELETE', message: 'Debt deleted.', done: load,
      confirm: { title: `Delete the debt with ${of(id).person}?`, message: 'Its records are removed, and any account balances they changed go back.', confirmLabel: 'Delete Debt', danger: true }
    }));
  }
});

// ---------- Reports ----------

const today = () => todayLocal();
const RANGES = [
  ['week', 'This Week', () => [shift(-((new Date().getDay() + 6) % 7)), today()]],
  ['month', 'This Month', () => [`${today().slice(0, 7)}-01`, today()]],
  ['30', 'Last 30 Days', () => [shift(-29), today()]],
  ['84', 'Last 12 Weeks', () => [shift(-83), today()]],
  ['year', 'This Year', () => [`${today().slice(0, 4)}-01-01`, today()]],
  ['all', 'All Time', () => ['', '']],
  ['custom', 'Choose Dates', null]
];

function change(now, before) {
  if (before === 0) return now === 0 ? '' : 'New';
  const pct = Math.round(((now - before) / before) * 100);
  return pct === 0 ? 'Same' : `${pct > 0 ? '+' : '−'}${Math.abs(pct)}%`;
}

function reportTable(r) {
  const rows = (type) => r.categories.filter((c) => c.tx_type === type).map((c) => `
    <tr><td>${esc(c.category)}</td><td class="num-col count-col">${c.count}</td><td class="num-col">${esc(formatPhp(c.total_php))}</td>
      <td class="num-col muted">${esc(formatPhp(c.previous_php))}</td><td class="num-col">${change(c.total_php, c.previous_php)}</td></tr>`).join('');
  const sum = (name, now, before) => `
    <tr class="sum-row"><td><strong>${name}</strong></td><td class="count-col"></td><td class="num-col"><strong>${signedMoney(now)}</strong></td>
      <td class="num-col muted">${esc(formatPhp(before))}</td><td class="num-col">${name === 'Left Over' ? '' : change(now, before)}</td></tr>`;
  return `
    <div class="table-wrap"><table class="report-table tabular">
      <thead><tr><th>Category</th><th class="num-col count-col">Entries</th><th class="num-col">This Period</th><th class="num-col">Period Before</th><th class="num-col">Change</th></tr></thead>
      <tbody>${sum('Income', r.income_php, r.previous.income_php)}${rows('Income')}${sum('Expenses', r.expense_php, r.previous.expense_php)}${rows('Expense')}${sum('Left Over', r.net_php, r.previous.net_php)}</tbody>
    </table></div>`;
}

async function renderReports({ root, isStale }) {
  const state = { range: 'month', from: '', to: '', account: '', label: '' };
  const [{ accounts }, labelsRes] = await Promise.all([apiFetch(`${FINANCES}/accounts`), apiFetch(`${FINANCES}/labels`)]);
  if (isStale()) return;
  let { labels } = labelsRes;
  let latest = 0;

  const options = (list, all) => `<option value="">${all}</option>${list.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}`;
  root.innerHTML = `
    <div class="container finances money-page">
      ${renderFinanceTabs()}
      <header class="page-head"><h1>Reports</h1><button type="button" class="btn btn-outline" data-labels>Edit Labels</button></header>
      <div class="report-filters">
        <div class="chip-group">${renderChips('range', RANGES.map(([value, label]) => ({ value, label })), [state.range])}</div>
        <div class="report-dates" hidden>
          <label>From <input type="date" data-date="from" /></label>
          <label>To <input type="date" data-date="to" max="${today()}" /></label>
        </div>
        <select aria-label="Account" data-pick="account">${options(accounts, 'All accounts')}</select>
        <select aria-label="Label" data-pick="label">${options(labels, 'All labels')}</select>
      </div>
      <div data-report><p class="muted">Loading...</p></div>
    </div>`;
  showCurrentTab(root);
  const box = root.querySelector('[data-report]');

  async function load() {
    const ticket = ++latest;
    const range = RANGES.find(([key]) => key === state.range);
    if (range[2]) [state.from, state.to] = range[2]();
    const query = new URLSearchParams({ from: state.from, to: state.to, account_id: state.account, label_id: state.label });
    let r;
    try {
      r = await apiFetch(`${FINANCES}/report?${query}`);
    } catch (err) {
      if (ticket === latest) box.innerHTML = `<p class="notice notice-error">${esc(err.message)}</p>`;
      return;
    }
    if (isStale() || ticket !== latest) return;
    const { lowest, payments, points } = r.outlook;
    box.innerHTML = `
      <p class="muted">${formatDate(r.from)} to ${formatDate(r.to)}, compared with ${formatDate(r.previous.from)} to ${formatDate(r.previous.to)}.</p>
      <dl class="profits report-figures">
        <div><dt>Left Over</dt><dd class="tabular">${signedMoney(r.net_php)}</dd></div>
        <div><dt>Income a Day</dt><dd class="tabular">${signedMoney(r.average_income_per_day_php)}</dd></div>
        <div><dt>Expenses a Day</dt><dd class="tabular">${signedMoney(r.average_expense_per_day_php)}</dd></div>
      </dl>
      <section class="finance-section"><h2>Cash Flow</h2>${r.count === 0 && r.previous.count === 0 ? '<p class="muted">No entries in this period.</p>' : reportTable(r)}</section>
      <section class="finance-section"><h2>Balance</h2>${state.label ? '<p class="muted">Labels do not apply to balances, so this shows every entry.</p>' : ''}<div data-trend></div></section>
      <section class="finance-section">
        <h2>Next 30 Days</h2>
        <p class="muted">Your balance if every planned payment happens on time. ${payments.length === 0 ? 'Nothing is planned yet.' : `The lowest point is ${esc(formatPhp(lowest.balance_php))} on ${formatDate(lowest.date)}.`}</p>
        ${lowest.balance_php < 0 ? '<p class="notice notice-error">Your planned payments are more than the money you have.</p>' : ''}
        <div data-outlook></div>
        ${payments.length === 0 ? '' : `<ul class="ruled-list">${payments.map((p) => `
          <li class="ruled-row"><div class="ruled-main"><strong>${esc(p.name)}</strong><span class="ruled-note">${formatDate(p.date)}</span></div><span class="tabular">${signedMoney(p.amount_php)}</span></li>`).join('')}</ul>`}
      </section>
      ${r.labels.length === 0 ? '' : `
        <section class="finance-section"><h2>By Label</h2>
          <p class="muted">An entry with two labels counts under both.</p>
          <div class="table-wrap"><table class="report-table tabular"><thead><tr><th>Label</th><th class="num-col">Income</th><th class="num-col">Expenses</th></tr></thead>
            <tbody>${r.labels.map((l) => `<tr><td><span class="label-tag"><span class="color-key" style="background:${esc(l.color)}"></span>${esc(l.name)}</span></td><td class="num-col">${esc(formatPhp(l.income_php))}</td><td class="num-col">${esc(formatPhp(l.expense_php))}</td></tr>`).join('')}</tbody></table></div>
        </section>`}`;
    renderBalanceLine(box.querySelector('[data-trend]'), r.balance_trend, 'Balance');
    if (payments.length > 0) renderBalanceLine(box.querySelector('[data-outlook]'), points, 'Expected balance');
  }

  bindChips(root, 'range', {
    onChange: ([value]) => {
      state.range = value;
      root.querySelector('.report-dates').hidden = value !== 'custom';
      if (value === 'custom') {
        state.from ||= shift(-29);
        state.to ||= today();
        root.querySelectorAll('[data-date]').forEach((input) => { input.value = state[input.dataset.date]; });
      }
      load();
    }
  });
  root.querySelectorAll('[data-date]').forEach((input) => input.addEventListener('change', () => {
    state[input.dataset.date] = input.value;
    if (input.value) load();
  }));
  root.querySelectorAll('[data-pick]').forEach((select) => select.addEventListener('change', () => {
    state[select.dataset.pick] = select.value;
    load();
  }));
  root.querySelector('[data-labels]').addEventListener('click', () => openLabels({
    onChanged: async () => {
      ({ labels } = await apiFetch(`${FINANCES}/labels`));
      if (!labels.some((l) => String(l.id) === state.label)) state.label = '';
      const select = root.querySelector('[data-pick="label"]');
      select.innerHTML = options(labels, 'All labels');
      select.value = state.label;
      load();
    }
  }));
  await load();
}

export const FINANCE_PAGES = {
  '/owner/finances/accounts': renderAccounts,
  '/owner/finances/budgets': renderBudgets,
  '/owner/finances/planned': renderPlanned,
  '/owner/finances/goals': renderGoals,
  '/owner/finances/debts': renderDebts,
  '/owner/finances/reports': renderReports
};
