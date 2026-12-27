import { apiFetch, download, esc, formatDate, formatPhp, plural } from '../../api.js';
import { openEntryPopup } from '../../entryPopup.js';
import { filterQuery, openFilters, openSavedViews, putInAddress, readAddress, renderActiveFilters, withoutFilter } from '../../filters.js';
import { bindChips, chipField, field, openForm, radioField, readChips, selectField } from '../../forms.js';
import { openChangeLog } from '../../history.js';
import { icon } from '../../icons.js';
import { openLabels, renderLabel } from '../../labels.js';
import { redraw, showProblem, toast } from '../../layers.js';
import { EXPENSE_CATEGORIES, FINANCES, GROUPING_MODES, INCOME_CATEGORIES, categoryName, categoryOptions, renderFinanceTabs, showCurrentTab, signedMoney } from '../../money.js';
import { bindRecord, fetchRecord, recordActions, recordIcon, recordTitle, recordUrl, renderRecord } from './record.js';

const SOURCES = ['Manual', 'Imported', 'Planned', 'Reservation Payment', 'Reservation Refund', 'Transfer', 'Loan'];
const same = (list) => list.map((v) => [v, v]);
const SORTS = [['date:desc', 'Newest First'], ['date:asc', 'Oldest First'], ['amount:desc', 'Largest Amount'], ['amount:asc', 'Smallest Amount']];
const MAX_SELECTED = 200;
const PAGE = 50;

const ledgerSpec = ({ accounts, labels, cats, groups }) => [
  { key: 'preset', label: 'Dates', dates: true },
  { key: 'kind', label: 'Type', many: true, options: same(['Income', 'Expense', 'Transfer', 'Loan']) },
  { key: 'account', label: 'Account', many: true, options: accounts.map((a) => [a.id, a.is_archived ? `${a.name} (archived)` : a.name]) },
  { key: 'category', label: 'Category', many: true, options: categoryOptions([...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES]) },
  ...(labels.length > 0 ? [{ key: 'label', label: 'Label', many: true, options: labels.map((l) => [l.id, l.is_archived ? `${l.name} (archived)` : l.name]) }] : []),
  { key: 'cat', label: 'Cat', many: true, hint: 'By the shares saved with each entry, not by who is in a group today.', options: [['none', 'Unassigned'], ...cats.map((c) => [c.id, c.is_archived ? `${c.name} (archived)` : c.name])] },
  { key: 'grouping', label: 'Shared Between', many: true, options: same(GROUPING_MODES) },
  ...(groups.length > 0 ? [{ key: 'group', label: 'Group', many: true, options: groups.map((g) => [g.id, g.group_name]) }] : []),
  { key: 'source', label: 'Source', many: true, options: same(SOURCES) },
  { key: 'status', label: 'Status', any: 'Active Only', options: [['voided', 'Voided Only'], ['all', 'Active and Voided']] },
  { key: 'has_receipt', label: 'Receipt', options: [['1', 'With a Receipt'], ['0', 'Without a Receipt']] }
];
const KEYS = ['preset', 'from', 'to', 'kind', 'account', 'category', 'label', 'cat', 'grouping', 'group', 'source', 'status', 'has_receipt'];

export async function renderLedger({ root, state, isStale }) {
  // What stays when coming back from a record, but does not belong in the address
  const kept = (state.screens.ledger ||= { q: '', shown: PAGE });
  let { filters, sort } = readAddress(KEYS, 'date');
  const [{ accounts }, { labels }, { cats }, { groups }] = await Promise.all([
    apiFetch(`${FINANCES}/accounts`), apiFetch(`${FINANCES}/labels`), apiFetch('/api/owner/cats'), apiFetch('/api/owner/groups')
  ]);
  if (isStale()) return;
  const lookups = { accounts, labels, cats, groups };
  let spec = ledgerSpec(lookups);

  let items = [];
  let result = null;
  let ticket = 0;
  const selected = new Map(); // id -> { id, expected_version }
  let panel = null; // the record shown beside the list

  root.innerHTML = `
    <div class="container container-wide finances money-page">
      ${renderFinanceTabs()}
      <header class="page-head">
        <h1>Ledger</h1>
        <button type="button" class="btn btn-primary" data-new>Record Entry</button>
        <p class="muted">Every entry, transfer and loan movement in one list.</p>
      </header>
      <div class="list-tools">
        <input type="search" aria-label="Search description, payee, place or category" placeholder="Search" data-search value="${esc(kept.q)}" />
        <button type="button" class="btn btn-outline btn-sm" data-filters>${icon('filter')} Filters</button>
        <label class="inline-select">Order <select data-sort>${SORTS.map(([v, text]) => `<option value="${v}">${text}</option>`).join('')}</select></label>
        <button type="button" class="btn btn-quiet btn-sm" data-views>Saved Views</button>
        <button type="button" class="btn btn-quiet btn-sm" data-export>Export</button>
        <a class="btn btn-quiet btn-sm" href="/owner/finances/import" data-link="/owner/finances/import">Import</a>
        <button type="button" class="btn btn-quiet btn-sm" data-labels>Labels</button>
        <button type="button" class="btn btn-quiet btn-sm" data-log>Change Log</button>
      </div>
      <div data-active></div>
      <div class="ledger-layout">
        <div data-list><p class="muted" role="status">Loading...</p></div>
        <aside class="record record-panel" aria-label="Selected record" hidden></aside>
      </div>
    </div>`;
  showCurrentTab(root);
  const $ = (selector) => root.querySelector(selector);
  const list = $('[data-list]');
  const aside = $('.record-panel');

  const query = () => filterQuery(filters, sort, 'date');
  const request = (extra) => {
    const params = new URLSearchParams(query());
    if (kept.q) params.set('q', kept.q);
    for (const [key, value] of Object.entries(extra)) params.set(key, value);
    return apiFetch(`${FINANCES}/ledger?${params}`);
  };

  // ---------- Loading ----------

  /** Loads the list again, as long as it was. */
  async function load({ keepSelection = false } = {}) {
    const mine = ++ticket;
    if (!keepSelection) selected.clear();
    list.setAttribute('aria-busy', 'true');
    try {
      const next = await request({ limit: Math.min(200, Math.max(PAGE, kept.shown)) });
      if (isStale() || mine !== ticket) return;
      result = next;
      items = next.items;
      for (const [id] of selected) {
        const now = items.find((i) => i.key === `entry:${id}`);
        if (now) selected.set(id, { id, expected_version: now.row_version });
      }
      draw();
    } catch (err) {
      if (isStale() || mine !== ticket) return;
      result = null;
      list.innerHTML = `<p class="notice notice-error" role="alert">${esc(err.message)}</p><button type="button" class="btn btn-outline" data-again>Try Again</button>`;
      list.querySelector('[data-again]').addEventListener('click', () => load());
      drawActive();
    }
    list.removeAttribute('aria-busy');
  }

  async function loadMore(btn) {
    btn.disabled = true;
    const mine = ticket;
    try {
      const next = await request({ limit: PAGE, cursor: result.next_cursor });
      if (isStale() || mine !== ticket) return;
      items = [...items, ...next.items];
      result = { ...next, items };
      kept.shown = items.length;
      draw();
      list.querySelector('[data-more]')?.focus({ preventScroll: true });
    } catch (err) {
      btn.disabled = false;
      toast(err.message, true);
    }
  }

  function apply(next = {}) {
    if (next.filters) filters = next.filters;
    if (next.sort) sort = next.sort;
    kept.shown = PAGE;
    putInAddress(query());
    load();
  }

  // ---------- Drawing ----------

  function drawActive() {
    const search = kept.q ? `<button type="button" class="filter-chip" data-remove-filter="q" aria-label="Remove search"><span>Search: ${esc(kept.q)}</span>${icon('close')}</button>` : '';
    $('[data-active]').innerHTML = renderActiveFilters(spec, filters, search);
    $('[data-sort]').value = `${sort.by}:${sort.dir}`;
    $('[data-search]').value = kept.q;
    const count = spec.filter((s) => filters[s.key] || (s.dates && (filters.from || filters.to))).length;
    $('[data-filters]').innerHTML = `${icon('filter')} Filters${count > 0 ? ` (${count})` : ''}`;
    root.querySelectorAll('[data-remove-filter]').forEach((btn) => btn.addEventListener('click', () => {
      if (btn.dataset.removeFilter === 'q') kept.q = '';
      apply({ filters: withoutFilter(filters, btn.dataset.removeFilter) });
      $('[data-filters]').focus();
    }));
    root.querySelectorAll('[data-reset-filters]').forEach((btn) => btn.addEventListener('click', reset));
  }
  function reset() {
    kept.q = '';
    apply({ filters: {}, sort: { by: 'date', dir: 'desc' } });
    $('[data-filters]').focus();
  }

  const accountText = (i) => (i.kind === 'Transfer' ? i.accounts.map((a) => a.name).join(' to ') : i.accounts.map((a) => a.name).join(', ') || 'None');
  const catText = (i) => {
    if (i.kind !== 'Expense' && i.cats.length === 0) return '';
    if (i.cats.length === 0) return 'Unassigned';
    const names = i.cats.map((c) => c.name).join(', ');
    if (i.grouping_mode === 'Group of Cats') return `${i.group_name || 'Deleted group'} (${i.cats.length})`;
    return i.grouping_mode === 'All Cats' ? `All cats (${i.cats.length})` : names;
  };
  const amount = (i) => {
    if (i.no_cash_impact) return `${esc(formatPhp(i.amount_php))}<small>No account cash impact</small>`;
    if (i.kind === 'Transfer' && !i.filtered_to_account) return `${esc(formatPhp(i.amount_php))}<small>Transferred</small>`;
    const out = i.impact_php < 0;
    return `<span class="${out ? '' : 'positive'}">${out ? '-' : '+'}${esc(formatPhp(i.amount_php))}</span>`;
  };
  const menu = (i) => {
    const c = i.capabilities;
    const item = (name, label) => `<button type="button" class="btn btn-quiet btn-sm" data-run="${name}" data-key="${i.key}">${label}</button>`;
    const url = recordUrl(i);
    return `
      <details class="row-menu"><summary aria-label="Actions for ${esc(recordName(i))}">${icon('more')}</summary>
        <span class="menu-list">
          <a class="btn btn-quiet btn-sm" href="${url}" data-link="${url}">View</a>
          ${i.reservation_id ? `<a class="btn btn-quiet btn-sm" href="/owner/reservations/${i.reservation_id}" data-link="/owner/reservations/${i.reservation_id}">View Reservation</a>` : ''}
          ${c.edit ? item('edit', 'Edit') : ''}${c.clone ? item('clone', 'Record Again') : ''}${c.split ? item('split', 'Split') : ''}
          ${c.undo_split ? item('undo-split', 'Undo Split') : ''}${c.restore ? item('restore', 'Restore') : ''}${c.void ? item('void', 'Void') : ''}
        </span></details>`;
  };
  const recordName = (i) => `${i.movement || categoryName(i.category)} of ${formatDate(i.tx_date)}`;
  const statusText = (i) => (i.is_split ? 'Split' : i.is_void ? 'Void' : '');

  const row = (i) => {
    const isEntry = i.key.startsWith('entry:');
    const url = recordUrl(i);
    const status = statusText(i);
    return `
      <tr role="row" class="${i.is_void ? 'is-void' : ''} ${panel?.key === i.key ? 'is-open' : ''}">
        <td role="cell" class="cell-pick">${isEntry ? `<label class="tap"><input type="checkbox" data-pick="${i.id}" ${selected.has(i.id) ? 'checked' : ''} /><span class="visually-hidden">Select ${esc(recordName(i))}</span></label>` : ''}</td>
        <td role="cell" class="cell-date tabular">${formatDate(i.tx_date)}${i.tx_time ? `<small>${esc(i.tx_time)}</small>` : ''}</td>
        <td role="cell" class="cell-name"><a href="${url}" data-link="${url}" data-open="${i.key}">${recordIcon(i)}<span>${esc(i.movement || categoryName(i.category))}<small>${esc(i.kind)}${status ? `, <b class="status-word">${status}</b>` : ''}</small></span></a></td>
        <td role="cell" class="cell-details">${esc(i.description || i.payee)}${i.description && i.payee ? `<small>${esc(i.payee)}</small>` : ''}${i.split_parent_id ? '<small>Line of a split receipt</small>' : ''}${i.labels.length > 0 ? `<span class="label-row">${i.labels.map(renderLabel).join('')}</span>` : ''}</td>
        <td role="cell" class="cell-account">${esc(accountText(i))}</td>
        <td role="cell" class="cell-cats">${esc(catText(i))}</td>
        <td role="cell" class="cell-source">${esc(i.source)}${i.receipt_count > 0 ? `<small>${icon('clip')} ${plural(i.receipt_count, 'receipt')}</small>` : ''}</td>
        <td role="cell" class="cell-amount tabular">${amount(i)}</td>
        ${hasRunning() ? `<td role="cell" class="cell-running tabular">${i.running_balance_php === null || i.running_balance_php === undefined ? '' : `<small class="phone-only">Balance</small> ${signedMoney(i.running_balance_php)}`}</td>` : ''}
        <td role="cell" class="cell-menu">${menu(i)}</td>
      </tr>`;
  };
  const hasRunning = () => items.some((i) => i.running_balance_php !== undefined);

  function totals() {
    const t = result.full_filter_totals;
    const oneAccount = filters.account && !filters.account.includes(',');
    const figure = (name, value, plain = false) => `<div><dt>${name}</dt><dd class="tabular">${plain ? esc(formatPhp(value)) : signedMoney(value)}</dd></div>`;
    return `
      <dl class="ledger-totals">
        ${figure('Income', t.income_php)}${figure('Expenses', t.expense_php)}${figure('Cash Margin', t.cash_margin_php)}
        ${t.transferred_php > 0 ? figure('Transferred', t.transferred_php, true) : ''}
        ${t.loans_in_php > 0 ? figure('Loans In', t.loans_in_php) : ''}${t.loans_out_php > 0 ? figure('Loans Out', t.loans_out_php) : ''}
        ${oneAccount ? figure('Account Change', t.account_impact_php) : ''}
      </dl>
      <p class="muted small">Totals for all ${plural(result.count, 'matching record')}${result.voided_count > 0 ? `, without the ${result.voided_count} that ${result.voided_count === 1 ? 'is' : 'are'} void` : ''}.${result.cat_share ? ` These count whole entries. The chosen cats' own shares are ${esc(formatPhp(result.cat_share.income_php))} income and ${esc(formatPhp(result.cat_share.expense_php))} expenses.` : ''}</p>`;
  }

  function draw() {
    drawActive();
    const filtered = Boolean(kept.q) || Object.keys(filters).length > 0;
    if (items.length === 0) {
      redraw(list, filtered
        ? '<div class="empty-note"><p>Nothing matches these filters.</p><button type="button" class="btn btn-outline" data-reset-filters>Reset Filters</button></div>'
        : '<div class="empty-note"><p>Nothing is recorded yet. Record the first expense, for example your last bag of food.</p><button type="button" class="btn btn-primary" data-first>Record Entry</button></div>');
      list.querySelector('[data-reset-filters]')?.addEventListener('click', reset);
      list.querySelector('[data-first]')?.addEventListener('click', record);
      drawSelection();
      return;
    }
    redraw(list, `
      ${totals()}
      <div class="selection-bar" role="region" aria-label="Selected entries" hidden></div>
      <table class="ledger-table" role="table" aria-label="Ledger">
        <thead role="rowgroup"><tr role="row">
          <th role="columnheader" scope="col" class="cell-pick"><label class="tap"><input type="checkbox" data-pick-all /><span class="visually-hidden">Select every entry shown</span></label></th>
          <th role="columnheader" scope="col">Date</th><th role="columnheader" scope="col">Category or Movement</th><th role="columnheader" scope="col">Description and Labels</th>
          <th role="columnheader" scope="col">Account</th><th role="columnheader" scope="col">Cats</th><th role="columnheader" scope="col">Source</th>
          <th role="columnheader" scope="col" class="num-col">Amount</th>${hasRunning() ? '<th role="columnheader" scope="col" class="num-col">Balance After</th>' : ''}
          <th role="columnheader" scope="col"><span class="visually-hidden">Actions</span></th>
        </tr></thead>
        <tbody role="rowgroup">${items.map(row).join('')}</tbody>
      </table>
      ${result.next_cursor ? `<div class="more-row"><button type="button" class="btn btn-outline" data-more>Show More</button><span class="muted small">${items.length} of ${result.count} shown</span></div>` : ''}`);

    list.querySelector('[data-more]')?.addEventListener('click', (e) => loadMore(e.currentTarget));
    list.querySelectorAll('[data-pick]').forEach((box) => box.addEventListener('change', () => {
      const id = Number(box.dataset.pick);
      if (!box.checked) selected.delete(id);
      else if (selected.size >= MAX_SELECTED) {
        box.checked = false;
        toast(`You can select up to ${MAX_SELECTED} entries at a time.`, true);
      } else selected.set(id, { id, expected_version: items.find((i) => i.key === `entry:${id}`).row_version });
      drawSelection();
    }));
    list.querySelector('[data-pick-all]').addEventListener('change', (e) => {
      for (const i of items.filter((x) => x.key.startsWith('entry:'))) {
        if (!e.target.checked) selected.delete(i.id);
        else if (selected.size < MAX_SELECTED) selected.set(i.id, { id: i.id, expected_version: i.row_version });
      }
      list.querySelectorAll('[data-pick]').forEach((box) => { box.checked = selected.has(Number(box.dataset.pick)); });
      drawSelection();
    });
    list.querySelectorAll('[data-open]').forEach((a) => a.addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || !window.matchMedia('(min-width: 1024px)').matches) return;
      e.preventDefault();
      e.stopPropagation();
      openPanel(a.dataset.open);
    }));
    list.querySelectorAll('[data-run]').forEach((btn) => btn.addEventListener('click', async () => {
      btn.closest('details').open = false;
      const [type, id] = btn.dataset.key.split(':');
      try {
        recordActions(await fetchRecord(type, id), refresh)[btn.dataset.run]();
      } catch (err) {
        await showProblem({ title: 'Could Not Open', message: err.message });
      }
    }));
    drawSelection();
  }

  // ---------- The record beside the list, on a wide screen ----------

  async function openPanel(key) {
    const [type, id] = key.split(':');
    panel = { key };
    list.querySelectorAll('tr.is-open').forEach((tr) => tr.classList.remove('is-open'));
    list.querySelector(`[data-open="${key}"]`)?.closest('tr').classList.add('is-open');
    aside.hidden = false;
    root.querySelector('.ledger-layout').classList.add('has-panel');
    if (!aside.innerHTML) aside.innerHTML = '<p class="muted">Loading...</p>';
    let record;
    try {
      record = await fetchRecord(type, id);
    } catch (err) {
      aside.innerHTML = `<p class="notice notice-error" role="alert">${esc(err.message)}</p>`;
      return;
    }
    if (panel?.key !== key || isStale()) return;
    const url = recordUrl({ kind: type === 'move' ? record.data.kind : record.data.tx_type, id });
    redraw(aside, `
      <header class="record-head"><h2 tabindex="-1">${esc(recordTitle(record))}</h2>
        <a class="btn btn-quiet btn-sm" href="${url}" data-link="${url}">Full Page</a>
        <button type="button" class="icon-btn" data-close-panel aria-label="Close this record">${icon('close')}</button></header>
      ${renderRecord(record)}`);
    aside.querySelector('[data-close-panel]').addEventListener('click', closePanel);
    bindRecord(aside, record, refresh);
    aside.querySelector('h2').focus({ preventScroll: true });
  }
  function closePanel() {
    const key = panel?.key;
    panel = null;
    aside.hidden = true;
    aside.innerHTML = '';
    root.querySelector('.ledger-layout').classList.remove('has-panel');
    list.querySelectorAll('tr.is-open').forEach((tr) => tr.classList.remove('is-open'));
    list.querySelector(`[data-open="${key}"]`)?.focus();
  }
  async function refresh() {
    await load({ keepSelection: true });
    if (panel) await openPanel(panel.key);
  }

  // ---------- Working on several entries ----------

  function drawSelection() {
    const bar = list.querySelector('.selection-bar');
    if (!bar) return;
    bar.hidden = selected.size === 0;
    const entries = items.filter((i) => i.key.startsWith('entry:'));
    const all = list.querySelector('[data-pick-all]');
    all.checked = entries.length > 0 && entries.every((i) => selected.has(i.id));
    all.indeterminate = !all.checked && selected.size > 0;
    bar.innerHTML = `
      <strong role="status">${plural(selected.size, 'entry', 'entries')} selected</strong>
      <button type="button" class="btn btn-outline btn-sm" data-bulk-label>Change Labels</button>
      <button type="button" class="btn btn-outline btn-sm" data-bulk-export>Export Selected</button>
      <button type="button" class="btn btn-danger btn-sm" data-bulk-void>Void Selected</button>
      <button type="button" class="btn btn-quiet btn-sm" data-bulk-clear>Clear Selection</button>`;
    bar.querySelector('[data-bulk-label]').addEventListener('click', () => bulk('label'));
    bar.querySelector('[data-bulk-void]').addEventListener('click', () => bulk('void'));
    bar.querySelector('[data-bulk-export]').addEventListener('click', () => save(`${FINANCES}/export/entries?history=1&status=all&ids=${[...selected.keys()].join(',')}`));
    bar.querySelector('[data-bulk-clear]').addEventListener('click', () => {
      selected.clear();
      list.querySelectorAll('[data-pick]').forEach((box) => { box.checked = false; });
      drawSelection();
    });
  }

  /** Shows what will and will not change before anything does. The confirmed part is saved as a whole. */
  async function bulk(action) {
    let preview;
    try {
      preview = await apiFetch(`${FINANCES}/transactions/bulk/preview`, { method: 'POST', body: { action, items: [...selected.values()] } });
    } catch (err) {
      await showProblem({ title: 'Nothing Was Changed', message: err.message });
      if (err.status === 409) refresh();
      return;
    }
    const { eligible, skipped } = preview;
    const describe = (e) => `${esc(categoryName(e.category))}, ${formatDate(e.tx_date)}, ${esc(formatPhp(e.amount_php))}`;
    const skippedList = skipped.length === 0 ? '' : `
      <h3>Left Out: ${skipped.length}</h3>
      <ul class="plain-list small">${skipped.map((e) => `<li>${describe(e)}<br /><span class="muted">${esc(e.reason)}</span></li>`).join('')}</ul>`;
    if (eligible.length === 0) {
      openForm({ title: 'Nothing to Change', submitLabel: 'Close', fields: `<p>None of the selected entries can be ${action === 'void' ? 'voided here' : 'relabelled'}.</p>${skippedList}`, onSubmit: async () => '' });
      return;
    }
    const active = labels.filter((l) => !l.is_archived);
    const chips = (list2) => list2.map((l) => ({ value: String(l.id), label: l.name }));
    openForm({
      title: action === 'void' ? 'Void Selected Entries' : 'Change Labels',
      submitLabel: `${action === 'void' ? 'Void' : 'Change'} ${plural(eligible.length, 'Entry', 'Entries')}`,
      fields: `
        <p>${plural(eligible.length, 'entry', 'entries')} will change${action === 'void' ? '. Void entries stop counting, but stay in the ledger and can be restored' : '. Nothing but the labels is changed'}.</p>
        <details><summary>Show ${eligible.length === 1 ? 'it' : 'them'}</summary><ul class="plain-list small">${eligible.map((e) => `<li>${describe(e)}</li>`).join('')}</ul></details>
        ${action === 'void' ? field('reason', 'Reason', 'type="text" required maxlength="200"')
          : `${chipField('add_label_ids', 'Add', chips(active), [], active.length === 0 ? 'You have no labels yet.' : '')}${chipField('remove_label_ids', 'Remove', chips(labels), [])}`}
        ${skippedList}`,
      onReady: (form) => ['add_label_ids', 'remove_label_ids'].forEach((name) => bindChips(form, name, { multiple: true })),
      onSubmit: async (data, { save: send, form }) => {
        const picked = eligible.map((e) => ({ id: e.id, expected_version: e.row_version }));
        const { changed } = await send(`${FINANCES}/transactions/bulk/${action}`, {
          body: action === 'void' ? { items: picked, reason: data.get('reason').trim() }
            : { items: picked, add_label_ids: readChips(form, 'add_label_ids').map(Number), remove_label_ids: readChips(form, 'remove_label_ids').map(Number) }
        });
        selected.clear();
        refresh();
        return `${plural(changed, 'entry', 'entries')} ${action === 'void' ? 'voided' : 'updated'}.`;
      }
    });
  }

  // ---------- Export ----------

  async function save(url) {
    try {
      await download(url);
    } catch (err) {
      await showProblem({ title: 'Not Exported', message: err.message });
    }
  }

  function openExport() {
    const one = filters.account && !filters.account.includes(',') ? filters.account : '';
    openForm({
      title: 'Export to a File',
      submitLabel: 'Export',
      fields: `
        ${radioField('what', 'What to Export', [
          ['active', 'Income and expenses', 'Active entries that match the current filters. Can be imported again.'],
          ['history', 'Income and expenses, with voided history', 'Adds status, void reason, source and links for every row.'],
          ['statement', 'Cash statement of one account', 'Every movement, with transfers, loans, opening and closing balance. Cannot be imported.']
        ], 'active')}
        <div data-statement hidden>${selectField('account', 'Account', accounts.map((a) => [a.id, a.name]), one || accounts[0]?.id)}</div>
        <p class="muted small">The file shows real amounts, also when amounts are hidden on screen. It is not a full backup: receipts, cat shares and care records are not in it.</p>`,
      onReady: (form) => form.addEventListener('change', () => { form.querySelector('[data-statement]').hidden = form.elements.what.value !== 'statement'; }),
      onSubmit: async (data) => {
        const params = new URLSearchParams(filters);
        const what = data.get('what');
        if (what === 'statement') {
          const range = new URLSearchParams({ account: data.get('account') });
          for (const key of ['preset', 'from', 'to']) if (filters[key]) range.set(key, filters[key]);
          await download(`${FINANCES}/export/statement?${range}`);
        } else {
          if (kept.q) params.set('q', kept.q);
          if (what === 'history') {
            params.set('history', '1');
            if (!filters.status) params.set('status', 'all');
          }
          await download(`${FINANCES}/export/entries?${params}`);
        }
        return 'File exported.';
      }
    });
  }

  // ---------- Wiring ----------

  const saved = (message) => {
    if (message) toast(message);
    refresh();
  };
  const record = () => openEntryPopup({ onSaved: saved });
  $('[data-new]').addEventListener('click', record);
  $('[data-export]').addEventListener('click', openExport);
  $('[data-log]').addEventListener('click', openChangeLog);
  $('[data-labels]').addEventListener('click', () => openLabels({
    onChanged: async () => {
      lookups.labels = (await apiFetch(`${FINANCES}/labels`)).labels;
      labels.splice(0, labels.length, ...lookups.labels);
      spec = ledgerSpec(lookups);
      load();
    }
  }));
  $('[data-filters]').addEventListener('click', () => openFilters({ title: 'Ledger Filters', spec, filters, onApply: (next) => apply({ filters: next }) }));
  $('[data-views]').addEventListener('click', () => openSavedViews({ screen: 'ledger', filters, sort, onOpen: apply }));
  $('[data-sort]').addEventListener('change', (e) => {
    const [by, dir] = e.target.value.split(':');
    apply({ sort: { by, dir } });
  });
  let timer = null;
  $('[data-search]').addEventListener('input', (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      kept.q = e.target.value.trim();
      apply();
    }, 250);
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && panel && !document.querySelector('.layer')) closePanel();
  });
  // A menu closes when something else is chosen
  root.addEventListener('click', (e) => root.querySelectorAll('.row-menu[open]').forEach((m) => { if (!m.contains(e.target)) m.open = false; }));

  await load();

}
