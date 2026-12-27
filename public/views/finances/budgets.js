import { apiFetch, esc, formatDate, formatPhp, parseMoney, plural, todayLocal } from '../../api.js';
import { act, bindChips, checkField, chipField, field, moneyField, openForm, radioField, readChips } from '../../forms.js';
import { bindChanges, changeSection } from '../../history.js';
import { openLayer, showLayerError } from '../../layers.js';
import { EXPENSE_CATEGORIES, FINANCES, categoryName, meter, plainAmount } from '../../money.js';
import { groupsOf, page } from './page.js';

export const STATUS_CLASS = { 'On Track': 'ok', 'Trending Over': 'warn', 'Over Budget': 'over', 'Needs history': '', Final: '' };
const PERIODS = ['Weekly', 'Monthly', 'Yearly', 'One-Time'];

const nameOf = (list, ids) => list.filter((x) => ids.includes(x.id)).map((x) => (x.is_archived ? `${x.name} (archived)` : x.name));

/** "Food - Wet or Birthday, in GCash" */
function budgetCovers(b, { labels, accounts }) {
  const parts = [...b.categories.map(categoryName), ...nameOf(labels, b.label_ids)];
  return `${parts.length === 0 ? 'All expenses' : parts.join(' or ')}${b.account_ids.length > 0 ? `, in ${nameOf(accounts, b.account_ids).join(' or ')}` : ''}`;
}

function budgetForm(budget, lookups, reload) {
  const { labels, accounts } = lookups;
  const offered = (list, ids = []) => list.filter((x) => !x.is_archived || ids.includes(x.id)).map((x) => ({ value: String(x.id), label: x.is_archived ? `${x.name} (archived)` : x.name }));
  const labelChips = offered(labels, budget?.label_ids);
  openForm({
    title: budget ? 'Edit Budget' : 'New Budget',
    submitLabel: 'Save Budget',
    record: budget,
    reload,
    fields: `
      ${field('name', 'Name', 'type="text" required maxlength="80"', budget?.name)}
      ${moneyField('amount_php', 'Limit', plainAmount(budget?.amount_php), { required: true })}
      ${budget && budget.period !== 'One-Time' ? `<div data-scope hidden>${radioField('limit_scope', 'The New Limit Counts For', [
        ['period', 'This period only', `${formatDate(budget.from)} to ${formatDate(budget.to)}`],
        ['future', 'This and future periods', 'Earlier periods keep the limit they had.']
      ], 'future')}</div>` : ''}
      ${chipField('period', 'Period', PERIODS, [budget?.period || 'Monthly'])}
      <div class="form-grid" data-one-time>
        ${field('start_date', 'From', 'type="date"', budget?.start_date || todayLocal())}
        ${field('end_date', 'To', 'type="date"', budget?.end_date)}
      </div>
      ${chipField('categories', 'Categories', EXPENSE_CATEGORIES.map((c) => ({ value: c, label: categoryName(c) })), budget?.categories || [], 'Choose none, and no labels, to count every expense. An expense counts when its category or one of its labels is chosen.')}
      ${labelChips.length === 0 ? '' : chipField('label_ids', 'Labels', labelChips, (budget?.label_ids || []).map(String))}
      ${accounts.length < 2 ? '' : chipField('account_ids', 'Only From These Accounts (optional)', offered(accounts, budget?.account_ids), (budget?.account_ids || []).map(String))}
      ${field('purpose', 'What It Is For (optional)', 'type="text" maxlength="240"', budget?.purpose)}
      ${checkField('warn_at_75', 'Also remind me when 75% is spent', Boolean(budget?.warn_at_75))}`,
    onReady: (form) => {
      const dates = form.querySelector('[data-one-time]');
      const showDates = ([period]) => { dates.hidden = period !== 'One-Time'; };
      bindChips(form, 'period', { onChange: showDates });
      ['categories', 'label_ids', 'account_ids'].forEach((name) => bindChips(form, name, { multiple: true }));
      showDates([budget?.period || 'Monthly']);
      const scope = form.querySelector('[data-scope]');
      if (scope) form.elements.amount_php.addEventListener('input', () => { scope.hidden = parseMoney(form.elements.amount_php.value) === budget.amount_php; });
    },
    onSubmit: async (data, { save, form }) => {
      const once = readChips(form, 'period')[0] === 'One-Time';
      const result = await save(`${FINANCES}/budgets${budget ? `/${budget.id}` : ''}`, {
        method: budget ? 'PATCH' : 'POST',
        body: {
          name: data.get('name').trim(), amount_php: parseMoney(data.get('amount_php')), period: readChips(form, 'period')[0], purpose: data.get('purpose').trim(),
          categories: readChips(form, 'categories'), label_ids: readChips(form, 'label_ids').map(Number), account_ids: readChips(form, 'account_ids').map(Number),
          warn_at_75: data.has('warn_at_75'), start_date: once ? data.get('start_date') || null : null, end_date: once ? data.get('end_date') || null : null,
          ...(data.get('limit_scope') ? { limit_scope: data.get('limit_scope') } : {})
        }
      });
      return `Budget saved.${result.kept_overrides?.length > 0 ? ` ${plural(result.kept_overrides.length, 'later period keeps its own limit', 'later periods keep their own limits')}.` : ''}`;
    }
  });
}

const statusWords = (b) => (b.phase === 'Final' ? (b.left_php < 0 ? `Final, ${formatPhp(-b.left_php)} over` : `Final, ${formatPhp(b.left_php)} unspent`)
  : b.phase === 'Future' ? 'Not started' : `${b.status}${b.at_limit ? ', at limit' : ''}`);
const statusClass = (b) => (b.phase === 'Final' && b.left_php < 0 ? 'over' : STATUS_CLASS[b.status] || '');

/** Opens exactly the entries a budget counted, when the ledger can show them. */
function ledgerLink(b) {
  if (b.categories.length > 0 && b.label_ids.length > 0) return ''; // category OR label is not a ledger filter
  const query = new URLSearchParams({ kind: 'Expense', preset: 'custom', from: b.from, to: b.to });
  if (b.categories.length > 0) query.set('category', b.categories.join(','));
  if (b.label_ids.length > 0) query.set('label', b.label_ids.join(','));
  if (b.account_ids.length > 0) query.set('account', b.account_ids.join(','));
  const url = `/owner/finances/ledger?${query}`;
  return `<a class="text-link" href="${esc(url)}" data-link="${esc(url)}">Open in Ledger</a>`;
}

async function openBudget(id, lookups, reload) {
  const layer = openLayer({ title: 'Budget', className: 'layer-wide', body: '<p class="muted">Loading...</p>' });
  let b;
  try {
    ({ budget: b } = await apiFetch(`${FINANCES}/budgets/${id}`));
  } catch (err) {
    showLayerError(layer, err.message);
    return;
  }
  if (!layer.isOpen) return;
  layer.setTitle(b.name);
  // Skip the empty periods before the first record
  const firstUsed = b.past.findIndex((p) => p.spent_php > 0);
  const past = firstUsed === -1 ? [] : b.past.slice(firstUsed);
  const most = Math.max(b.amount_php, ...past.map((p) => p.spent_php), ...past.map((p) => p.limit_php));
  const row = (name, value, note = '') => `<div><dt>${name}${note ? `<small>${note}</small>` : ''}</dt><dd class="tabular">${value}</dd></div>`;
  const current = b.phase === 'Current';
  const planned = [...b.overdue_planned, ...b.planned];
  layer.body.innerHTML = `
    <p><strong class="budget-status ${statusClass(b)}">${esc(statusWords(b))}</strong></p>
    <p class="muted">${esc(budgetCovers(b, lookups))}. ${formatDate(b.from)} to ${formatDate(b.to)}.${b.purpose ? ` ${esc(b.purpose)}` : ''}</p>
    ${b.archived_labels.length > 0 ? `<p class="notice notice-info small">${esc(b.archived_labels.map((l) => l.name || l).join(', '))} is archived. Entries that have it still count.</p>` : ''}
    <dl class="info-list">
      ${row('Limit', esc(formatPhp(b.amount_php)))}
      ${row('Actual spent', esc(formatPhp(b.spent_php)))}
      ${b.phase === 'Final' ? '' : `
        ${row('Outstanding planned', esc(formatPhp(b.planned_php)), 'Planned payments still to come in this period')}
        ${b.overdue_php > 0 ? row('Overdue commitment', esc(formatPhp(b.overdue_php)), 'Planned payments from before this period, not recorded yet') : ''}
        ${b.period === 'One-Time' || !current ? '' : row('Usual spending estimate', b.usual_php === null ? 'More history needed' : esc(formatPhp(b.usual_php)),
          b.usual_php === null ? 'Known spending and plans only' : `From ${b.usual_basis.observed_days} days of entries that were not planned`)}
        ${current ? row('<strong>Forecast total</strong>', `<strong>${esc(formatPhp(b.expected_php))}</strong>`, 'An estimate, not money set aside') : ''}`}
      ${row(b.left_php < 0 ? 'Over the limit' : 'Remaining', esc(formatPhp(Math.abs(b.left_php))), 'Limit minus actual spent')}
      ${current ? row('Daily allowance', esc(formatPhp(b.daily_allowance_php)), `For ${plural(b.days_left, 'day')}, after planned payments`) : ''}
    </dl>
    ${planned.length === 0 ? '' : `
      <h3>Planned Payments Counted</h3>
      <ul class="ruled-list">${planned.map((p) => `
        <li class="ruled-row"><span class="ruled-main"><a class="row-link" href="/owner/finances/planned?plan=${p.plan_id}" data-link="/owner/finances/planned?plan=${p.plan_id}"><strong>${esc(p.name)}</strong></a><span class="ruled-note">Due ${formatDate(p.date)}</span></span><span class="tabular">${esc(formatPhp(p.amount_php))}</span></li>`).join('')}</ul>`}
    ${past.length === 0 ? '' : `
      <h3>Earlier Periods</h3>
      <ul class="ruled-list past-list">
        ${past.map((p) => `<li><span class="muted">${formatDate(p.from)}</span>${meter(p.spent_php / most, p.spent_php > p.limit_php ? 'over' : 'ok')}<span class="tabular">${esc(formatPhp(p.spent_php))} <small class="muted">of ${esc(formatPhp(p.limit_php))}${p.spent_php > p.limit_php ? ', over' : ''}</small></span></li>`).join('')}
      </ul>`}
    <div class="section-row"><h3>Entries in This Budget</h3>${ledgerLink(b)}</div>
    ${b.entries.length === 0 ? '<p class="muted">Nothing spent in this period yet.</p>' : `
      <ul class="ruled-list">${b.entries.slice(0, 50).map((t) => `
        <li class="ruled-row"><div class="ruled-main"><a class="row-link" href="/owner/finances/ledger/entry/${t.id}" data-link="/owner/finances/ledger/entry/${t.id}"><strong>${esc(categoryName(t.category))}</strong></a><span class="ruled-note">${formatDate(t.tx_date)}${t.description ? `, ${esc(t.description)}` : ''}</span></div>
          <span class="tabular">${esc(formatPhp(t.amount_php))}</span></li>`).join('')}</ul>${b.entries.length > 50 ? `<p class="muted small">The first 50 of ${b.entries.length}.</p>` : ''}`}
    <div class="record-actions">
      <button type="button" class="btn btn-outline" data-edit>Edit Budget</button>
      <button type="button" class="btn btn-quiet" data-archive>${b.is_archived ? 'Use Again' : 'Archive Budget'}</button>
      <button type="button" class="btn btn-danger" data-delete>Delete Budget</button>
    </div>
    ${changeSection('budget', b.id)}`;
  bindChanges(layer.body);
  const done = () => { layer.close(); reload(); };
  const url = `${FINANCES}/budgets/${id}`;
  layer.body.querySelector('[data-edit]').addEventListener('click', () => budgetForm(b, lookups, done));
  layer.body.querySelector('[data-archive]').addEventListener('click', () => act({
    url, method: 'PATCH', record: b, body: { is_archived: !b.is_archived }, message: b.is_archived ? 'Budget is in use again.' : 'Budget archived.', done
  }));
  layer.body.querySelector('[data-delete]').addEventListener('click', () => act({
    url, method: 'DELETE', record: b, message: 'Budget deleted.', done,
    confirm: { title: `Delete "${b.name}"?`, message: 'The limits of earlier periods go with it. Your entries stay as they are.', confirmLabel: 'Delete Budget', danger: true }
  }));
}

function budgetNote(b) {
  if (b.phase !== 'Current') return '';
  const left = b.left_php < 0 ? `${formatPhp(-b.left_php)} over` : `${formatPhp(b.left_php)} left`;
  const daily = b.days_left > 0 && b.left_php > 0 ? `, ${formatPhp(b.daily_allowance_php)} a day for ${plural(b.days_left, 'day')}` : '';
  const history = b.status === 'Needs history' ? '. Known spending and plans only; more history needed.' : '';
  return `${left}${daily}${history}`;
}

const budgetRow = (b, lookups) => `
  <li><button type="button" class="budget-row" data-open="${b.id}">
    <span class="budget-name"><strong>${esc(b.name)}</strong><span class="ruled-note">${esc(budgetCovers(b, lookups))}</span></span>
    <span class="budget-numbers tabular"><strong>${esc(formatPhp(b.spent_php))}</strong> of ${esc(formatPhp(b.amount_php))}</span>
    ${meter(b.spent_php / b.amount_php, statusClass(b))}
    <span class="budget-status ${statusClass(b)}">${esc(statusWords(b))}</span>
    <span class="ruled-note tabular">${esc(budgetNote(b))}</span>
  </button></li>`;

export const renderBudgets = page({
  title: 'Budgets',
  intro: 'Set a limit and see early if you are likely to pass it. Budgets can overlap, so what is left in them does not add up to money you have.',
  button: 'New Budget',
  fetch: async () => {
    const [{ budgets }, { labels }, { accounts }] = await Promise.all([apiFetch(`${FINANCES}/budgets`), apiFetch(`${FINANCES}/labels`), apiFetch(`${FINANCES}/accounts`)]);
    return { budgets, labels, accounts };
  },
  draw: (data) => {
    if (data.budgets.length === 0) return '<p class="empty-note">No budgets yet. A monthly food budget is a good first one.</p>';
    const running = data.budgets.filter((b) => !b.is_archived);
    return groupsOf([...PERIODS.map((p) => [p, running.filter((b) => b.period === p)]), ['Archived', data.budgets.filter((b) => b.is_archived)]]).map(([name, list]) => `
      <section class="money-group"><h2>${name}</h2><ul class="ruled-list">${list.map((b) => budgetRow(b, data)).join('')}</ul></section>`).join('');
  },
  bind: ({ data, load, on }) => {
    on('new', () => budgetForm(null, data, load));
    on('open', (id) => openBudget(id, data, load));
  }
});
