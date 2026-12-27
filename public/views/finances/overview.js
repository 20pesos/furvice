import { renderAccountSwitch, openAccountSwitch, currentAccountId } from '../../accountSwitch.js';
import { mountAgenda, renderDayItem } from '../../agenda.js';
import { apiFetch, esc, formatDate, formatPhp, plural, todayLocal } from '../../api.js';
import { longDate } from '../../calendar.js';
import { assignColors, renderDonut, renderMargin, renderMonthChart } from '../../charts.js';
import { openEntryPopup } from '../../entryPopup.js';
import { icon } from '../../icons.js';
import { openLayer, redraw, showLayerError, toast } from '../../layers.js';
import { FINANCES, categoryColor, categoryName, meter, renderFinanceTabs, showCurrentTab, signedMoney } from '../../money.js';
import { bindReminders, renderReminder } from '../../reminders.js';
import { STATUS_CLASS } from './budgets.js';

const HISTORY = '/owner/finances/ledger';
const VIEWS = [['by_category', 'By Category'], ['by_cat', 'By Cat']];
const PERIOD_NAMES = { 30: '30 Days', 7: '7 Days', 1: '1 Day' };
const PER_DAY = 4;

/** Adds the owner's own names and colors for categories. */
const named = (structure) => ({
  ...structure,
  by_category: structure.by_category.map((c) => ({ ...c, key: c.label, label: categoryName(c.label), color: categoryColor(c.label) }))
});

const choices = (name, label, options, chosen, look = 'segments') => `
  <div class="${look}" role="group" aria-label="${label}">${options.map(([value, text]) => `<button type="button" data-${name}="${value}" aria-pressed="${String(value) === String(chosen)}">${text}</button>`).join('')}</div>`;

/** Colors are given out once for all periods, so a category looks the same in each of them. */
function colorsFor(structures) {
  const all = (key) => {
    const seen = new Map();
    for (const s of structures) for (const item of s[key]) if (!seen.has(item.label)) seen.set(item.label, item);
    return assignColors([...seen.values()]);
  };
  return { by_category: all('by_category'), by_cat: all('by_cat') };
}

const summaryOfSettling = (s) => {
  if (!s || s.seen) return '';
  s.seen = true;
  if (s.error) return `<p class="notice notice-warn">Automatic entries could not be checked: ${esc(s.error)}</p>`;
  if (s.processed === 0 && s.remaining === 0) return '';
  return `<p class="notice notice-info">${s.processed > 0 ? `${plural(s.processed, 'automatic entry', 'automatic entries')} recorded.` : ''}
    ${s.remaining > 0 ? ` ${plural(s.remaining, 'more is', 'more are')} waiting.` : ''} <a href="/owner/finances/planned" data-link="/owner/finances/planned">Open Planned</a></p>`;
};

export async function renderOverview({ root, state, isStale }) {
  // Kept while moving around
  const kept = (state.screens.overview ||= { days: 30, view: 'by_category' });

  async function load() {
    const account = currentAccountId();
    const [s, reminders, { budgets }, { accounts }] = await Promise.all([
      apiFetch(`${FINANCES}/summary${account ? `?account=${account}` : ''}`), apiFetch('/api/owner/reminders'), apiFetch(`${FINANCES}/budgets`), apiFetch(`${FINANCES}/accounts`)
    ]);
    if (isStale()) return;
    const periods = new Map(s.periods.map((p) => [p.days, { ...p, expense_structure: named(p.expense_structure) }]));
    const colors = colorsFor([...[30, 7, 1].map((d) => periods.get(d).expense_structure), named(s.expense_structure)]);
    const active = budgets.filter((b) => !b.is_archived && b.phase !== 'Final');
    const today = todayLocal();
    const due = reminders.items.filter((i) => i.bucket === 'Overdue' || i.bucket === 'Today');

    redraw(root, `
      <div class="container finances">
        ${renderFinanceTabs()}
        <h1 class="visually-hidden">Finances Overview</h1>
        ${summaryOfSettling(state.settled)}
        <div class="money-now">
          <section class="balance">
            <h2>Total Cash</h2>
            <p class="balance-figure tabular">${signedMoney(s.current_balance_php)}</p>
            ${renderAccountSwitch(accounts)}
            <a class="btn btn-outline" href="${HISTORY}" data-link="${HISTORY}">${icon('history')} Transaction History</a>
          </section>
          <section class="spending" aria-label="Expenses">
            <div class="spending-head">
              ${choices('days', 'Period', Object.entries(PERIOD_NAMES).sort((a, b) => b[0] - a[0]), kept.days)}
              ${choices('view', 'Divide expenses', VIEWS, kept.view, 'tab-row')}
            </div>
            <div id="structure"></div>
          </section>
          <section class="cash-margin" id="margin" aria-live="polite"></section>
        </div>

        <section class="finance-section" id="week">
          <div class="section-row"><h2>This Week</h2><a class="text-link" href="/owner/reminders" data-link="/owner/reminders">Full Calendar</a></div>
          <div data-week></div>
        </section>

        <div class="overview-pair">
          <section class="finance-section">
            <h2>Six Months</h2>
            <div id="months"></div>
          </section>
          <section class="finance-section">
            <div class="section-row"><h2>Budgets</h2><a class="text-link" href="/owner/finances/budgets" data-link="/owner/finances/budgets">All Budgets</a></div>
            ${active.length === 0 ? '<p class="muted">No budget is running.</p>' : `
              <ul class="budget-glance">${active.slice(0, 5).map((b) => `
                <li><strong>${esc(b.name)}</strong><span class="tabular">${esc(formatPhp(b.spent_php))} <span class="muted">of ${esc(formatPhp(b.amount_php))}</span></span>
                  ${meter(b.spent_php / b.amount_php, STATUS_CLASS[b.status])}
                  ${['warn', 'over'].includes(STATUS_CLASS[b.status]) ? `<span class="budget-status ${STATUS_CLASS[b.status]}">${b.status}</span>` : ''}</li>`).join('')}</ul>`}
          </section>
        </div>
      </div>
      <button type="button" class="fab" id="add-entry" aria-label="Record income or expense" title="Record income or expense">${icon('plus')}</button>`);
    showCurrentTab(root);

    // ---------- The chart and the margin of one period ----------

    function showPeriod() {
      const p = periods.get(kept.days);
      root.querySelectorAll('.spending [data-days]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.days) === kept.days)));
      root.querySelectorAll('.spending [data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === kept.view)));
      document.getElementById('margin').innerHTML = renderMargin(p, PERIOD_NAMES[kept.days]);
      renderDonut(document.getElementById('structure'), {
        items: p.expense_structure[kept.view], total: p.expense_structure.total_php, colors: colors[kept.view],
        emptyText: kept.days === 1 ? 'No expenses today' : `No expenses in ${kept.days} days`
      });
    }
    root.querySelectorAll('.spending [data-days]').forEach((b) => b.addEventListener('click', () => {
      kept.days = Number(b.dataset.days);
      showPeriod();
    }));
    root.querySelectorAll('.spending [data-view]').forEach((b) => b.addEventListener('click', () => {
      kept.view = b.dataset.view;
      showPeriod();
    }));
    showPeriod();

    renderMonthChart(document.getElementById('months'), s.month_over_month, async (month) => {
      const layer = openLayer({ title: `Expenses in ${formatDate(month)}`, className: 'layer-wide', body: '<p class="muted">Loading...</p>' });
      try {
        const structure = named(await apiFetch(`${FINANCES}/breakdown?month=${month}${account ? `&account=${account}` : ''}`));
        if (!layer.isOpen) return;
        let view = 'by_category';
        const show = () => {
          layer.body.innerHTML = `${choices('view', 'Divide expenses', VIEWS, view, 'tab-row')}<div data-chart></div>`;
          renderDonut(layer.body.querySelector('[data-chart]'), { items: structure[view], total: structure.total_php, colors: colors[view], emptyText: 'No expenses in this month' });
          layer.body.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
            ({ view } = b.dataset);
            show();
            layer.body.querySelector(`[data-view="${view}"]`).focus();
          }));
        };
        show();
      } catch (err) {
        showLayerError(layer, err.message);
      }
    });

    // ---------- The week. Today lists what is due, with the button that deals with it. ----------

    const week = mountAgenda(root.querySelector('[data-week]'), {
      mode: 'week', label: 'This week', isStale,
      side: (day, items) => {
        const rows = day === today ? due.map((i) => renderReminder(i, { from: today })) : items.map((i) => renderDayItem(i));
        const done = day === today ? items.filter((i) => i.is_done).map((i) => renderDayItem(i)) : [];
        const list = [...rows, ...done];
        return `<h3>${day === today ? 'Today' : longDate(day)}</h3>
          ${list.length === 0 ? '<p class="muted">Nothing on this day.</p>' : `<ul class="day-list">${list.slice(0, PER_DAY + 1).join('')}</ul>`}
          ${list.length > PER_DAY + 1 ? `<a class="text-link" href="/owner/reminders" data-link="/owner/reminders">Show All ${list.length}</a>` : ''}`;
      },
      onSide: (panel, day) => { if (day === today) bindReminders(panel, due, load); }
    });
    await week.ready;
    if (isStale()) return;

    const saved = (message) => {
      if (message) toast(message);
      load();
    };
    document.getElementById('add-entry').addEventListener('click', () => openEntryPopup({ onSaved: saved }));
    root.querySelector('[data-switch-account]').addEventListener('click', () => openAccountSwitch(accounts, load));
  }
  await load();
}
