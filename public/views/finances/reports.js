import { currentAccountId } from '../../accountSwitch.js';
import { apiFetch, esc, formatDate, formatPhp, plural } from '../../api.js';
import { dateTile } from '../../calendar.js';
import { assignColors, renderBalanceLine, renderDonut } from '../../charts.js';
import { PRESETS, filterQuery, openFilters, putInAddress, readAddress, renderActiveFilters, withoutFilter } from '../../filters.js';
import { bindChips, renderChips } from '../../forms.js';
import { icon } from '../../icons.js';
import { openLabels, renderLabel } from '../../labels.js';
import { EXPENSE_CATEGORIES, FINANCES, INCOME_CATEGORIES, categoryColor, categoryName, categoryOptions, renderFinanceTabs, showCurrentTab, signedMoney } from '../../money.js';

const VIEWS = [['cash', 'Cash Flow'], ['spending', 'Spending'], ['cats', 'By Cat or Group'], ['balances', 'Account Balances'], ['outlook', 'Planned Outlook']];
const KEYS = ['preset', 'from', 'to', 'account', 'category', 'label', 'cat'];
const HISTORY = '/owner/finances/ledger';

function change(now, before) {
  if (before === 0) return now === 0 ? '' : 'New';
  const pct = Math.round(((now - before) / before) * 100);
  return pct === 0 ? 'Same' : `${pct > 0 ? '+' : '−'}${Math.abs(pct)}%`;
}

const table = (head, rows, label) => `
  <div class="table-wrap" tabindex="0" role="region" aria-label="${label}"><table class="report-table tabular">
    <thead><tr>${head.map((h, i) => `<th scope="col" class="${i > 0 ? 'num-col' : ''} ${{ Entries: 'count-col', 'Period Before': 'was-col' }[h] || ''}">${h}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;

export async function renderReports({ root, isStale }) {
  const query = new URLSearchParams(window.location.search);
  let view = VIEWS.some(([key]) => key === query.get('view')) ? query.get('view') : 'cash';
  let { filters } = readAddress(KEYS, 'date');
  // Without filters in the address, the report is about the account the owner is on
  if (Object.keys(filters).length === 0 && currentAccountId()) filters.account = String(currentAccountId());
  if (!filters.preset && !filters.from && !filters.to) filters.preset = 'month';
  const [{ accounts }, labelsRes, { cats }, { groups }] = await Promise.all([
    apiFetch(`${FINANCES}/accounts`), apiFetch(`${FINANCES}/labels`), apiFetch('/api/owner/cats'), apiFetch('/api/owner/groups')
  ]);
  if (isStale()) return;
  let { labels } = labelsRes;
  let latest = 0;
  let report = null;

  const spec = () => [
    { key: 'preset', label: 'Dates', dates: true },
    { key: 'account', label: 'Account', many: true, options: accounts.map((a) => [a.id, a.is_archived ? `${a.name} (archived)` : a.name]) },
    { key: 'category', label: 'Category', many: true, options: categoryOptions([...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES]) },
    ...(labels.length > 0 ? [{ key: 'label', label: 'Label', many: true, options: labels.map((l) => [l.id, l.is_archived ? `${l.name} (archived)` : l.name]) }] : []),
    { key: 'cat', label: 'Cat', many: true, options: [['none', 'Unassigned'], ...cats.map((c) => [c.id, c.name])] }
  ];

  root.innerHTML = `
    <div class="container finances money-page">
      ${renderFinanceTabs()}
      <header class="page-head"><h1>Reports</h1><button type="button" class="btn btn-outline" data-labels>Edit Labels</button></header>
      <div class="tab-row report-views" role="group" aria-label="Report">${VIEWS.map(([key, label]) => `<button type="button" data-view="${key}">${label}</button>`).join('')}</div>
      <div class="report-filters">
        <div class="chip-group" data-presets></div>
        <button type="button" class="btn btn-outline btn-sm" data-filters>${icon('filter')} Filters</button>
      </div>
      <div data-active></div>
      <div data-report><p class="muted" role="status">Loading...</p></div>
    </div>`;
  showCurrentTab(root);
  const $ = (selector) => root.querySelector(selector);
  const box = $('[data-report]');

  /** Opens the Transaction History on exactly what this report counted. */
  const historyButton = (extra = {}) => {
    const f = { ...filters, preset: 'custom', from: report.from, to: report.to, ...extra };
    const url = esc(`${HISTORY}?${filterQuery(Object.fromEntries(Object.entries(f).filter(([, v]) => v)))}`);
    return `<a class="btn btn-outline btn-sm" href="${url}" data-link="${url}">${icon('history')} Transaction History</a>`;
  };
  const about = (...notes) => `<details class="about"><summary>About these figures</summary>${notes.filter(Boolean).map((n) => `<p>${n}</p>`).join('')}</details>`;
  // Shown with every total, so a figure never stands without its dates and filters
  const scope = (extra) => `<div class="report-scope"><p>${report.from ? `${formatDate(report.from)} to ${formatDate(report.to)}` : 'All dates'}</p>${extra === null ? '' : historyButton(extra)}</div>`;

  // ---------- The five reports ----------

  const DRAW = {
    cash() {
      const r = report;
      const rows = (type) => r.categories.filter((c) => c.tx_type === type).map((c) => `
        <tr><td>${esc(categoryName(c.category))}</td><td class="num-col count-col">${c.count}</td><td class="num-col">${esc(formatPhp(c.total_php))}<span class="was">was ${esc(formatPhp(c.previous_php))}</span></td>
          <td class="num-col was-col muted">${esc(formatPhp(c.previous_php))}</td><td class="num-col">${change(c.total_php, c.previous_php)}</td></tr>`).join('');
      const sum = (name, now, before, margin = false) => `
        <tr class="sum-row"><td><strong>${name}</strong></td><td class="count-col"></td><td class="num-col"><strong>${signedMoney(now)}</strong><span class="was">was ${esc(formatPhp(before))}</span></td>
          <td class="num-col was-col muted">${esc(formatPhp(before))}</td><td class="num-col">${margin ? '' : change(now, before)}</td></tr>`;
      box.innerHTML = `
        ${scope()}
        <dl class="profits report-figures">
          <div><dt>Cash Margin</dt><dd class="tabular">${signedMoney(r.net_php)}</dd></div>
          <div><dt>Income a Day</dt><dd class="tabular">${signedMoney(r.average_income_per_day_php)}</dd></div>
          <div><dt>Expenses a Day</dt><dd class="tabular">${signedMoney(r.average_expense_per_day_php)}</dd></div>
        </dl>
        ${r.count === 0 && r.previous.count === 0 ? emptyNote() : table(['Category', 'Entries', 'This Period', 'Period Before', 'Change'],
          `${sum('Income', r.income_php, r.previous.income_php)}${rows('Income')}${sum('Expenses', r.expense_php, r.previous.expense_php)}${rows('Expense')}${sum('Cash Margin', r.net_php, r.previous.net_php, true)}`, 'Cash flow by category')}
        ${about('Loans and transfers are not included.', r.previous.from ? `The period before is ${formatDate(r.previous.from)} to ${formatDate(r.previous.to)}.` : '', shareNote())}`;
    },

    spending() {
      const r = report;
      const items = r.categories.filter((c) => c.tx_type === 'Expense' && c.total_php > 0).map((c) => ({ label: categoryName(c.category), key: c.category, color: categoryColor(c.category), total_php: c.total_php }));
      box.innerHTML = `
        ${scope({ kind: 'Expense' })}
        <section class="report-chart"><h2>By Category</h2><div data-donut></div></section>
        <section class="finance-section"><h2>By Label</h2>
          ${r.labels.length === 0 ? '<p class="muted">No entry in this period has a label.</p>' : `
            ${table(['Label', 'Income', 'Expenses'], r.labels.map((l) => `<tr><td>${renderLabel(l)}${l.is_archived ? ' <span class="muted small">archived</span>' : ''}</td><td class="num-col">${esc(formatPhp(l.income_php))}</td><td class="num-col">${esc(formatPhp(l.expense_php))}</td></tr>`).join(''), 'Totals by label')}`}
        </section>${about(r.labels.length > 0 ? 'An entry with two labels counts under both, so labels do not add up to the total.' : '', shareNote())}`;
      renderDonut($('[data-donut]'), { items, total: r.expense_php, colors: assignColors(items), emptyText: 'No expenses in this period.' });
    },

    async cats() {
      const r = report;
      box.innerHTML = `
        ${scope({ kind: 'Expense' })}
        <section class="report-chart"><h2>By Cat</h2><div data-donut></div></section>
        <section class="finance-section"><h2>By Group</h2>
          ${groups.length === 0 ? '<p class="muted">You have no groups yet.</p>' : `
            <label class="inline-select">Group <select data-group><option value="">Choose a group</option>${groups.map((g) => `<option value="${g.id}">${esc(g.group_name)}</option>`).join('')}</select></label>
            <div data-group-costs></div>`}
        </section>${about('Expenses follow the shares saved with each entry. A group counts the cats that are in it now: costs from before a cat joined count too, costs of cats that left do not.')}`;
      const items = r.by_cat.map((c) => ({ ...c, label: c.is_archived ? `${c.label} (archived)` : c.label }));
      renderDonut($('[data-donut]'), { items, total: r.expense_php, colors: assignColors(items), emptyText: 'No expenses in this period.' });
      $('[data-group]')?.addEventListener('change', async (e) => {
        const target = $('[data-group-costs]');
        if (!e.target.value) {
          target.innerHTML = '';
          return;
        }
        try {
          const dates = new URLSearchParams(Object.fromEntries(['preset', 'from', 'to'].filter((k) => filters[k]).map((k) => [k, filters[k]])));
          const g = await apiFetch(`/api/owner/groups/${e.target.value}/costs?${dates}`);
          target.innerHTML = `
            <dl class="info-list"><div><dt>Shared expenses</dt><dd class="tabular">${esc(formatPhp(g.spent_php))}</dd></div><div><dt>Income from their reservations</dt><dd class="tabular">${esc(formatPhp(g.income_php))}</dd></div><div><dt>Cash margin</dt><dd class="tabular">${signedMoney(g.cash_margin_php)}</dd></div></dl>
            ${g.by_cat.length === 0 ? '' : table(['Cat', 'Expenses'], g.by_cat.map((c) => `<tr><td><a href="/owner/cats/${c.cat_id}" data-link="/owner/cats/${c.cat_id}">${esc(c.name || c.label)}</a></td><td class="num-col">${esc(formatPhp(c.spent_php ?? c.total_php))}</td></tr>`).join(''), 'Expenses by cat in this group')}`;
        } catch (err) {
          target.innerHTML = `<p class="notice notice-error" role="alert">${esc(err.message)}</p>`;
        }
      });
    },

    balances() {
      const r = report;
      const scoped = filters.category || filters.label || filters.cat;
      box.innerHTML = `
        ${scope(null)}
        <div data-trend></div>
        ${table(['Account', 'Balance Now'], r.accounts.map((a) => `<tr><td><a href="/owner/finances/accounts/${a.id}" data-link="/owner/finances/accounts/${a.id}">${esc(a.name)}</a>${a.is_archived ? ' <span class="muted small">archived</span>' : ''}</td><td class="num-col">${signedMoney(a.balance_php)}</td></tr>`).join(''), 'Balance of each account')}
        ${about('Balances count the opening balance and every earlier entry, transfer and loan.', scoped ? 'Category, label and cat filters do not apply to balances.' : '')}`;
      renderBalanceLine($('[data-trend]'), r.balance_trend, 'Balance');
    },

    outlook() {
      const o = report.outlook;
      box.innerHTML = `
        <div class="report-scope"><p>Next 30 days</p></div>
        <dl class="profits report-figures">
          <div><dt>Cash Now</dt><dd class="tabular">${signedMoney(o.start_php)}</dd></div>
          <div><dt>Lowest Point</dt><dd class="tabular">${signedMoney(o.lowest.balance_php)}</dd><dd class="muted small">${formatDate(o.lowest.date)}</dd></div>
          ${o.overdue_count > 0 ? `<div><dt>Overdue, Counted Today</dt><dd class="tabular">${signedMoney(o.overdue_php)}</dd><dd class="muted small">${plural(o.overdue_count, 'planned entry', 'planned entries')}</dd></div>` : ''}
        </dl>
        ${o.lowest.balance_php < 0 ? `<p class="notice notice-warn">Your planned payments are more than the cash you have on ${formatDate(o.lowest.date)}.</p>` : ''}
        ${o.payments.length === 0 ? '<p class="empty-note">Nothing is planned for the next 30 days.</p>' : `
          <div data-line></div>
          <h2>Planned Entries</h2>
          <ul class="ruled-list">${o.payments.map((p) => `
            <li class="ruled-row">${dateTile(p.is_overdue ? p.due_date : p.date, { tone: p.is_overdue ? 'is-late' : '' })}<div class="ruled-main"><a class="row-link" href="/owner/finances/planned?plan=${p.plan_id}" data-link="/owner/finances/planned?plan=${p.plan_id}"><strong>${esc(p.name)}</strong></a>${p.is_overdue ? '<span class="ruled-note negative">Overdue, counted today</span>' : ''}</div><span class="tabular">${signedMoney(p.amount_php)}</span></li>`).join('')}</ul>`}
        ${about('Based on planned entries only. Unrecorded costs and unplanned buyer payments are not counted.')}`;
      if (o.payments.length > 0) renderBalanceLine($('[data-line]'), o.points, 'Expected cash');
    }
  };
  const emptyNote = () => '<p class="empty-note">No income or expenses in this period.</p>';
  const shareNote = () => (report.cat_share ? `These totals count whole entries. The chosen cats' own shares are ${esc(formatPhp(report.cat_share.income_php))} income and ${esc(formatPhp(report.cat_share.expense_php))} expenses.` : '');

  // ---------- Loading ----------

  function drawTools() {
    root.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
    const { preset: _p, from: _f, to: _t, ...others } = filters;
    $('[data-presets]').hidden = view === 'outlook'; // always the next 30 days
    $('[data-presets]').innerHTML = renderChips('preset', PRESETS.map(([value, label]) => ({ value, label })), [filters.preset || 'custom']);
    const chosen = $('[data-presets] [aria-pressed="true"]');
    if (chosen) $('[data-presets]').scrollLeft = chosen.offsetLeft - $('[data-presets]').offsetLeft;
    bindChips($('[data-presets]'), 'preset', {
      onChange: ([value]) => {
        if (value === 'custom') openSheet({ ...filters, preset: 'custom' });
        else apply({ ...others, preset: value });
      }
    });
    $('[data-active]').innerHTML = renderActiveFilters(spec().slice(1), others);
    root.querySelectorAll('[data-remove-filter]').forEach((b) => b.addEventListener('click', () => apply(withoutFilter(filters, b.dataset.removeFilter))));
    $('[data-reset-filters]')?.addEventListener('click', () => apply({ preset: 'month' }));
  }
  const openSheet = (current) => openFilters({ title: 'Report Filters', spec: spec(), filters: current, onApply: apply });

  function address() {
    putInAddress([view === 'cash' ? '' : `view=${view}`, filterQuery(filters)].filter(Boolean).join('&'));
  }
  function apply(next) {
    filters = Object.keys(next).length === 0 ? { preset: 'all' } : next;
    if (!filters.preset && !filters.from && !filters.to) filters.preset = 'all';
    load();
  }

  async function load() {
    const ticket = ++latest;
    address();
    drawTools();
    try {
      const r = await apiFetch(`${FINANCES}/report?${filterQuery(filters)}`);
      if (isStale() || ticket !== latest) return;
      report = r;
      DRAW[view]();
    } catch (err) {
      if (ticket === latest) box.innerHTML = `<p class="notice notice-error" role="alert">${esc(err.message)}</p>`;
    }
  }

  root.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
    view = b.dataset.view;
    address();
    drawTools();
    if (report) DRAW[view]();
  }));
  $('[data-filters]').addEventListener('click', () => openSheet(filters));
  $('[data-labels]').addEventListener('click', () => openLabels({
    onChanged: async () => {
      ({ labels } = await apiFetch(`${FINANCES}/labels`));
      load();
    }
  }));
  await load();
}
