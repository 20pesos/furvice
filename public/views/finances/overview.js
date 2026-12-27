import { apiFetch, esc, formatDate, formatPhp, nearDate, plural } from '../../api.js';
import { assignColors, renderDonut, renderMonthChart } from '../../charts.js';
import { openEntryPopup } from '../../entryPopup.js';
import { icon } from '../../icons.js';
import { openLayer, redraw, showLayerError, toast } from '../../layers.js';
import { FINANCES, categoryColor, categoryIcon, categoryName, meter, renderFinanceTabs, showCurrentTab, signedMoney } from '../../money.js';
import { BUCKETS, bindReminders, renderReminder } from '../../reminders.js';
import { STATUS_CLASS } from './budgets.js';

const LEDGER = '/owner/finances/ledger';
const VIEWS = [['by_category', 'By Category'], ['by_cat', 'By Cat']];
const PER_BUCKET = 5;

/** Adds the owner's own names and colors for categories. */
const named = (structure) => ({
  ...structure,
  by_category: structure.by_category.map((c) => ({ ...c, key: c.label, label: categoryName(c.label), color: categoryColor(c.label) }))
});

/** Donut plus the By Category / By Cat choice, used on the page and in the monthly pop-up. */
function mountStructure(container, { structure, colors, emptyText, dates = '', view = 'by_category', onView = () => {} }) {
  container.innerHTML = `
    <div class="tab-row" role="group" aria-label="Divide expenses">
      ${VIEWS.map(([key, label]) => `<button type="button" data-view="${key}">${label}</button>`).join('')}
    </div>
    <div data-chart></div>`;
  const show = (key) => {
    container.querySelectorAll('[data-view]').forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.view === key)));
    renderDonut(container.querySelector('[data-chart]'), {
      items: structure[key],
      total: structure.total_php,
      colors: colors[key],
      emptyText,
      linkOf: (item) => `${LEDGER}?${dates}kind=Expense&amp;${key === 'by_category' ? `category=${encodeURIComponent(item.key)}` : `cat=${item.cat_id ?? 'none'}`}`
    });
    onView(key);
  };
  container.querySelectorAll('[data-view]').forEach((btn) => btn.addEventListener('click', () => show(btn.dataset.view)));
  show(view);
}

const lastDay = (month) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);

function renderToday(items) {
  if (items.length === 0) return '<p class="muted">Nothing is due today or in the next seven days.</p>';
  return BUCKETS.filter(([key]) => key !== 'Later').map(([key, label]) => {
    const list = items.filter((i) => i.bucket === key);
    if (list.length === 0) return '';
    return `
      <h3 class="bucket-title">${label}${list.length > 1 ? ` <span class="muted">${list.length}</span>` : ''}</h3>
      <ul class="ruled-list">${list.slice(0, PER_BUCKET).map((i, n) => renderReminder(i, { primary: key !== 'Next 7 days' && n === 0 })).join('')}</ul>
      ${list.length > PER_BUCKET ? `<a class="text-link" href="/owner/reminders" data-link="/owner/reminders">Show all ${list.length}</a>` : ''}`;
  }).join('');
}

const summaryOfSettling = (s) => {
  if (!s || s.seen) return '';
  s.seen = true;
  if (s.error) return `<p class="notice notice-warn">Automatic entries could not be checked: ${esc(s.error)}</p>`;
  if (s.processed === 0 && s.remaining === 0) return '';
  return `<p class="notice notice-info">${s.processed > 0 ? `${plural(s.processed, 'automatic entry was', 'automatic entries were')} recorded, using ${s.processed === 1 ? 'its' : 'their'} due date${s.processed === 1 ? '' : 's'}.` : ''}
    ${s.remaining > 0 ? ` ${plural(s.remaining, 'more is', 'more are')} waiting.` : ''} <a href="/owner/finances/planned" data-link="/owner/finances/planned">Open Planned</a></p>`;
};

export async function renderOverview({ root, state, isStale }) {
  let view = 'by_category';

  async function load() {
    const [s, reminders, { budgets }, { planned }] = await Promise.all([
      apiFetch(`${FINANCES}/summary`), apiFetch('/api/owner/reminders'), apiFetch(`${FINANCES}/budgets`), apiFetch(`${FINANCES}/planned`)
    ]);
    if (isStale()) return;
    const structure = named(s.expense_structure);
    // Shared with the monthly pop-up so a category keeps its color everywhere
    const colors = { by_category: assignColors(structure.by_category), by_cat: assignColors(structure.by_cat) };
    const active = budgets.filter((b) => !b.is_archived && b.phase !== 'Final');
    const next = planned.filter((p) => p.next_occurrence && !p.is_paused).sort((a, b) => a.next_date.localeCompare(b.next_date)).slice(0, 4);

    redraw(root, `
      <div class="container finances">
        ${renderFinanceTabs()}
        <h1 class="visually-hidden">Finances Overview</h1>
        ${summaryOfSettling(state.settled)}
        <section class="cash-summary">
          <div class="balance">
            <h2>Total Cash</h2>
            <p class="balance-figure tabular">${signedMoney(s.current_balance_php)}</p>
            <p class="muted">Includes opening balances and loan movements; archived accounts included.</p>
          </div>
          <div class="cash-margin">
            <h2>30-Day Cash Margin</h2>
            <p class="margin-figure tabular">${signedMoney(s.cash_margin.last_30_days)}</p>
            <p class="muted">Recorded income minus expenses. Excludes loans and transfers.</p>
          </div>
        </section>

        <section class="finance-section" id="today">
          <div class="section-row"><h2>Today</h2><a class="text-link" href="/owner/reminders" data-link="/owner/reminders">All Reminders</a></div>
          ${renderToday(reminders.items)}
        </section>

        <section class="finance-section">
          <h2>Expenses</h2>
          <p class="muted">Everything recorded so far. Choose a name to see its entries.</p>
          <div id="structure"></div>
        </section>

        <section class="finance-section">
          <h2>Cash Margin</h2>
          <dl class="profits">
            <div><dt>Today</dt><dd class="tabular">${signedMoney(s.cash_margin.today)}</dd></div>
            <div><dt>Last 7 Days</dt><dd class="tabular">${signedMoney(s.cash_margin.last_7_days)}</dd></div>
            <div><dt>Last 30 Days</dt><dd class="tabular">${signedMoney(s.cash_margin.last_30_days)}</dd></div>
          </dl>
        </section>

        <section class="finance-section">
          <h2>Six-Month Cash Flow</h2>
          <p class="muted">Choose a month to see where the money went.</p>
          <div id="months"></div>
        </section>

        <div class="overview-pair">
          <section class="finance-section">
            <div class="section-row"><h2>Budgets</h2><a class="text-link" href="/owner/finances/budgets" data-link="/owner/finances/budgets">All Budgets</a></div>
            ${active.length === 0 ? '<p class="muted">No budget is running.</p>' : `
              <ul class="ruled-list">${active.slice(0, 4).map((b) => `
                <li class="ruled-row summary-budget"><span class="ruled-main"><strong>${esc(b.name)}</strong><span class="ruled-note tabular">${esc(formatPhp(b.spent_php))} of ${esc(formatPhp(b.amount_php))} spent</span>${meter(b.spent_php / b.amount_php, STATUS_CLASS[b.status])}</span>
                  <span class="budget-status ${STATUS_CLASS[b.status] || ''}">${b.status}</span></li>`).join('')}</ul>`}
          </section>
          <section class="finance-section">
            <div class="section-row"><h2>Planned Next</h2><a class="text-link" href="/owner/finances/planned" data-link="/owner/finances/planned">All Planned</a></div>
            ${next.length === 0 ? '<p class="muted">Nothing is planned.</p>' : `
              <ul class="ruled-list">${next.map((p) => `
                <li class="ruled-row">${categoryIcon(p.entry.category)}<span class="ruled-main"><strong>${esc(p.name)}</strong><span class="ruled-note">${nearDate(p.next_date)}</span></span>
                  <span class="tabular ${p.entry.tx_type === 'Income' ? 'positive' : ''}">${p.entry.tx_type === 'Income' ? '+' : ''}${esc(formatPhp(p.entry.amount_php))}</span></li>`).join('')}</ul>`}
          </section>
        </div>

        <section class="finance-section finance-history">
          <a class="btn btn-outline" href="${LEDGER}" data-link="${LEDGER}">Show Transaction History</a>
        </section>
      </div>
      <button type="button" class="fab" id="add-entry" aria-label="Record income or expense" title="Record income or expense">${icon('plus')}</button>`);
    showCurrentTab(root);

    mountStructure(document.getElementById('structure'), {
      structure, colors, emptyText: 'No expenses recorded yet. Use the + button to add the first one.', view, onView: (key) => { view = key; }
    });
    renderMonthChart(document.getElementById('months'), s.month_over_month, async (month) => {
      const layer = openLayer({ title: `Expenses in ${formatDate(month)}`, className: 'layer-wide', body: '<p class="muted">Loading...</p>' });
      try {
        const data = named(await apiFetch(`${FINANCES}/breakdown?month=${month}`));
        if (layer.isOpen) mountStructure(layer.body, { structure: data, colors, dates: `preset=custom&amp;from=${month}-01&amp;to=${lastDay(month)}&amp;`, emptyText: 'No expenses were recorded in this month.' });
      } catch (err) {
        showLayerError(layer, err.message);
      }
    });
    bindReminders(document.getElementById('today'), reminders.items, load);
    document.getElementById('add-entry').addEventListener('click', () => openEntryPopup({
      onSaved: (message) => {
        if (message) toast(message);
        load();
      }
    }));
  }
  await load();
}
