import { currentAccount, apiFetch, download, esc, formatDate, formatPhp, plural } from '../../api.js';
import { dateTile } from '../../calendar.js';
import { openEntryPopup } from '../../entryPopup.js';
import { filterQuery, openFilters, openSavedViews, renderActiveFilters, withoutFilter } from '../../filters.js';
import { bindChips, chipField, field, openForm, radioField, readChips, selectField } from '../../forms.js';
import { openChangeLog } from '../../history.js';
import { icon } from '../../icons.js';
import { openLabels, renderLabel } from '../../labels.js';
import { CHANGED, announceChange, openLayer, redraw, showProblem, toast } from '../../layers.js';
import { EXPENSE_CATEGORIES, FINANCES, GROUPING_MODES, INCOME_CATEGORIES, categoryName, categoryOptions, signedMoney } from '../../money.js';
import { recordIcon, recordUrl } from './record.js';

const SOURCES = ['Manual', 'Imported', 'Planned', 'Reservation Payment', 'Reservation Refund', 'Transfer', 'Loan'];
const same = (list) => list.map((v) => [v, v]);
const SORTS = [['date:asc', 'Oldest First'], ['amount:desc', 'Largest Amount'], ['amount:asc', 'Smallest Amount']];
const MAX_SELECTED = 200;
const PAGE = 50;

const filterSpec = ({ accounts, labels, cats, groups }) => [
  { key: 'preset', label: 'Dates', dates: true },
  { key: 'kind', label: 'Type', many: true, options: same(['Income', 'Expense', 'Transfer', 'Loan']) },
  { key: 'account', label: 'Account', many: true, options: accounts.map((a) => [a.id, a.is_archived ? `${a.name} (archived)` : a.name]) },
  { key: 'category', label: 'Category', many: true, options: categoryOptions([...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES]) },
  ...(labels.length > 0 ? [{ key: 'label', label: 'Label', many: true, options: labels.map((l) => [l.id, l.is_archived ? `${l.name} (archived)` : l.name]) }] : []),
  { key: 'cat', label: 'Cat', many: true, options: [['none', 'Unassigned'], ...cats.map((c) => [c.id, c.is_archived ? `${c.name} (archived)` : c.name])] },
  { key: 'grouping', label: 'Shared Between', many: true, options: same(GROUPING_MODES) },
  ...(groups.length > 0 ? [{ key: 'group', label: 'Group', many: true, options: groups.map((g) => [g.id, g.group_name]) }] : []),
  { key: 'source', label: 'Source', many: true, options: same(SOURCES) },
  { key: 'status', label: 'Status', any: 'Active Only', options: [['voided', 'Voided Only'], ['all', 'Active and Voided']] },
  { key: 'has_receipt', label: 'Receipt', options: [['1', 'With a Receipt'], ['0', 'Without a Receipt']] },
  { key: 'order', label: 'Order', any: 'Newest First', options: SORTS }
];
const KEYS = ['preset', 'from', 'to', 'kind', 'account', 'category', 'label', 'cat', 'grouping', 'group', 'source', 'status', 'has_receipt'];

/**
 * Every entry, transfer and loan movement, grouped by day, in a pop-up over the page.
 * `query` holds the filters to begin with. Without any, it shows the account the owner is looking at.
 */
export async function openTransactions({ query = '', onOpen = () => {}, onClose = null } = {}) {
  const asked = new URLSearchParams(query);
  let filters = Object.fromEntries(KEYS.filter((k) => asked.get(k)).map((k) => [k, asked.get(k)]));
  if (Object.keys(filters).length === 0 && currentAccount()) filters.account = String(currentAccount());
  let sort = { by: asked.get('sort') || 'date', dir: asked.get('dir') === 'asc' ? 'asc' : 'desc' };
  let search = '';
  let items = [];
  let result = null;
  let ticket = 0;
  let shown = PAGE;
  let picking = false;
  const selected = new Map(); // id -> { id, expected_version }

  const reload = () => load({ keepSelection: true });
  const layer = openLayer({
    title: 'Transaction History',
    className: 'layer-history',
    action: '<button type="button" class="btn btn-primary btn-sm" data-new>New Entry</button>',
    body: '<p class="muted" role="status">Loading...</p>',
    onClose: () => {
      document.removeEventListener(CHANGED, reload);
      if (onClose) onClose();
    }
  });
  onOpen(layer);
  document.addEventListener(CHANGED, reload);

  let accounts;
  let labels;
  let cats;
  let groups;
  try {
    [{ accounts }, { labels }, { cats }, { groups }] = await Promise.all([
      apiFetch(`${FINANCES}/accounts`), apiFetch(`${FINANCES}/labels`), apiFetch('/api/owner/cats'), apiFetch('/api/owner/groups')
    ]);
  } catch (err) {
    layer.body.innerHTML = `<p class="notice notice-error" role="alert">${esc(err.message)}</p>`;
    return;
  }
  if (!layer.isOpen) return;
  let spec = filterSpec({ accounts, labels, cats, groups });

  layer.body.innerHTML = `
    <div class="history-tools">
      <label class="search-box">${icon('search')}<input type="search" aria-label="Search description, payee, place or category" placeholder="Search" data-search /></label>
      <button type="button" class="btn btn-outline" data-filters>${icon('filter')} Filters</button>
      <details class="row-menu"><summary aria-label="More">${icon('more')}</summary>
        <span class="menu-list">
          <button type="button" class="btn btn-quiet btn-sm" data-select>Select Entries</button>
          <button type="button" class="btn btn-quiet btn-sm" data-views>Saved Views</button>
          <button type="button" class="btn btn-quiet btn-sm" data-labels>Labels</button>
          <button type="button" class="btn btn-quiet btn-sm" data-export>Export</button>
          <a class="btn btn-quiet btn-sm" href="/owner/finances/import" data-link="/owner/finances/import">Import</a>
          <button type="button" class="btn btn-quiet btn-sm" data-log>Change Log</button>
        </span></details>
    </div>
    <div data-active></div>
    <div data-list><p class="muted" role="status">Loading...</p></div>`;
  const $ = (selector) => layer.root.querySelector(selector);
  const list = $('[data-list]');

  const request = (extra) => {
    const params = new URLSearchParams(filterQuery(filters, sort, 'date'));
    if (search) params.set('q', search);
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
      const next = await request({ limit: Math.min(200, Math.max(PAGE, shown)) });
      if (!layer.isOpen || mine !== ticket) return;
      result = next;
      items = next.items;
      for (const [id] of selected) {
        const now = items.find((i) => i.key === `entry:${id}`);
        if (now) selected.set(id, { id, expected_version: now.row_version });
      }
      draw();
    } catch (err) {
      if (!layer.isOpen || mine !== ticket) return;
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
      if (!layer.isOpen || mine !== ticket) return;
      items = [...items, ...next.items];
      result = { ...next, items };
      shown = items.length;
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
    shown = PAGE;
    load();
  }

  // ---------- Drawing ----------

  const orderKey = () => (sort.by === 'date' && sort.dir === 'desc' ? '' : `${sort.by}:${sort.dir}`);
  const withOrder = () => (orderKey() ? { ...filters, order: orderKey() } : filters);
  const applyWithOrder = ({ order, ...next }) => {
    const [by, dir] = (order || 'date:desc').split(':');
    apply({ filters: next, sort: { by, dir } });
  };

  function drawActive() {
    const chip = search ? `<button type="button" class="filter-chip" data-remove-filter="q" aria-label="Remove search"><span>Search: ${esc(search)}</span>${icon('close')}</button>` : '';
    $('[data-active]').innerHTML = renderActiveFilters(spec, withOrder(), chip);
    const count = spec.filter((s) => withOrder()[s.key] || (s.dates && (filters.from || filters.to))).length;
    $('[data-filters]').innerHTML = `${icon('filter')} Filters${count > 0 ? ` (${count})` : ''}`;
    layer.body.querySelectorAll('[data-remove-filter]').forEach((btn) => btn.addEventListener('click', () => {
      if (btn.dataset.removeFilter === 'q') {
        search = '';
        $('[data-search]').value = '';
      }
      applyWithOrder(withoutFilter(withOrder(), btn.dataset.removeFilter));
      $('[data-filters]').focus();
    }));
    layer.body.querySelectorAll('[data-reset-filters]').forEach((btn) => btn.addEventListener('click', reset));
  }
  function reset() {
    search = '';
    $('[data-search]').value = '';
    apply({ filters: {}, sort: { by: 'date', dir: 'desc' } });
    $('[data-filters]').focus();
  }

  const oneAccount = () => Boolean(filters.account) && !filters.account.includes(',');
  const accountText = (i) => (i.kind === 'Transfer' ? i.accounts.map((a) => a.name).join(' to ') : i.accounts.map((a) => a.name).join(', '));
  const catText = (i) => {
    if (i.cats.length === 0) return '';
    if (i.grouping_mode === 'Group of Cats') return i.group_name || 'Deleted group';
    return i.grouping_mode === 'All Cats' ? 'All cats' : i.cats.map((c) => c.name).join(', ');
  };
  const amount = (i) => {
    if (i.no_cash_impact || (i.kind === 'Transfer' && !i.filtered_to_account)) return esc(formatPhp(i.amount_php));
    const out = i.impact_php < 0;
    return `<span class="${out ? '' : 'positive'}">${out ? '-' : '+'}${esc(formatPhp(i.amount_php))}</span>`;
  };
  const statusText = (i) => (i.is_split ? 'Split' : i.is_void ? 'Void' : '');
  const nameOf = (i) => i.movement || categoryName(i.category);

  /** One line under the name: what it was, for whom, and in which account when more than one is shown. */
  const lineOf = (i) => [
    esc(i.description || i.payee), esc(catText(i)), oneAccount() && i.kind !== 'Transfer' ? '' : esc(accountText(i)), i.no_cash_impact ? 'No account cash impact' : ''
  ].filter(Boolean).join('<i aria-hidden="true"></i>');

  const row = (i) => {
    const url = recordUrl(i);
    const status = statusText(i);
    const isEntry = i.key.startsWith('entry:');
    const inside = `
      ${recordIcon(i)}
      <span class="tx-text"><strong>${esc(nameOf(i))}${status ? ` <b class="status-word negative">${status}</b>` : ''}</strong><small>${lineOf(i)}</small></span>
      ${i.labels.length > 0 || i.receipt_count > 0 ? `<span class="tx-marks">${i.labels.map(renderLabel).join('')}${i.receipt_count > 0 ? `<span title="${plural(i.receipt_count, 'receipt')}">${icon('clip')}<span class="visually-hidden">${plural(i.receipt_count, 'receipt')}</span></span>` : ''}</span>` : ''}
      <span class="tx-amount tabular">${amount(i)}</span>`;
    return `<li class="tx-row ${i.is_void ? 'is-void' : ''}">${picking
      ? `<label class="tx-line"><input type="checkbox" data-pick="${i.id}" ${isEntry ? '' : 'disabled'} ${isEntry && selected.has(i.id) ? 'checked' : ''} />${inside}</label>`
      : `<a class="tx-line" href="${url}" data-link="${url}">${inside}</a>`}</li>`;
  };

  /** Entries of the same day share one calendar leaf. */
  function days() {
    const groupsByDay = [];
    for (const i of items) {
      const last = groupsByDay[groupsByDay.length - 1];
      if (last && last.date === i.tx_date) last.items.push(i);
      else groupsByDay.push({ date: i.tx_date, items: [i] });
    }
    const balanceOf = (day) => (sort.dir === 'desc' ? day.items[0] : day.items[day.items.length - 1]).running_balance_php;
    return groupsByDay.map((day) => {
      const balance = sort.by === 'date' ? balanceOf(day) : undefined;
      return `
        <section class="tx-day">${dateTile(day.date)}
          <ul>${day.items.map(row).join('')}
            ${balance === undefined || balance === null ? '' : `<li class="tx-balance tabular">Balance ${signedMoney(balance)}</li>`}</ul></section>`;
    }).join('');
  }

  function totals() {
    const t = result.full_filter_totals;
    const figure = (name, value, plain = true) => `<div><dt>${name}</dt><dd class="tabular">${plain ? esc(formatPhp(value)) : signedMoney(value)}</dd></div>`;
    const more = [
      t.transferred_php > 0 ? figure('Transferred', t.transferred_php) : '', t.loans_in_php > 0 ? figure('Loans In', t.loans_in_php) : '', t.loans_out_php > 0 ? figure('Loans Out', t.loans_out_php) : '',
      result.cat_share ? `${figure("These Cats' Income", result.cat_share.income_php)}${figure("These Cats' Expenses", result.cat_share.expense_php)}` : ''
    ].join('');
    return `
      <div class="history-totals">
        <dl>${figure('Income', t.income_php)}${figure('Expenses', t.expense_php)}${figure('Cash Margin', t.cash_margin_php, false)}</dl>
        ${more ? `<dl class="is-small">${more}</dl>` : ''}
      </div>`;
  }

  function draw() {
    drawActive();
    if (items.length === 0) {
      const filtered = Boolean(search) || Object.keys(filters).length > 0;
      redraw(list, `<div class="empty-note"><p>${filtered ? 'Nothing matches.' : 'Nothing is recorded yet.'}</p>
        ${filtered ? '<button type="button" class="btn btn-outline" data-reset-filters>Reset Filters</button>' : '<button type="button" class="btn btn-primary" data-first>Record the First Entry</button>'}</div>`);
      list.querySelector('[data-reset-filters]')?.addEventListener('click', reset);
      list.querySelector('[data-first]')?.addEventListener('click', record);
      return;
    }
    redraw(list, `
      ${totals()}
      ${picking ? '<div class="selection-bar" role="region" aria-label="Selected entries"></div>' : ''}
      ${days()}
      <div class="more-row">${result.next_cursor ? '<button type="button" class="btn btn-outline" data-more>Show More</button>' : ''}<span class="muted small">${items.length === result.count ? plural(result.count, 'record') : `${items.length} of ${result.count}`}${result.voided_count > 0 ? `, ${result.voided_count} void` : ''}</span></div>`);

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
    drawSelection();
  }

  // ---------- Working on several entries ----------

  function pick(on) {
    picking = on;
    selected.clear();
    draw();
    list.querySelector(on ? '[data-pick]:not(:disabled)' : '.tx-line')?.focus({ preventScroll: true });
  }

  function drawSelection() {
    const bar = list.querySelector('.selection-bar');
    if (!bar) return;
    const none = selected.size === 0 ? 'disabled' : '';
    bar.innerHTML = `
      <label class="check-label"><input type="checkbox" data-pick-all /> <strong role="status">${selected.size} selected</strong></label>
      <button type="button" class="btn btn-outline btn-sm" data-bulk-label ${none}>Labels</button>
      <button type="button" class="btn btn-outline btn-sm" data-bulk-export ${none}>Export</button>
      <button type="button" class="btn btn-danger btn-sm" data-bulk-void ${none}>Void</button>
      <button type="button" class="btn btn-quiet btn-sm" data-bulk-done>Done</button>`;
    const entries = items.filter((i) => i.key.startsWith('entry:'));
    const all = bar.querySelector('[data-pick-all]');
    all.checked = entries.length > 0 && entries.every((i) => selected.has(i.id));
    all.indeterminate = !all.checked && selected.size > 0;
    all.setAttribute('aria-label', 'Select every entry shown');
    all.addEventListener('change', () => {
      for (const i of entries) {
        if (!all.checked) selected.delete(i.id);
        else if (selected.size < MAX_SELECTED) selected.set(i.id, { id: i.id, expected_version: i.row_version });
      }
      list.querySelectorAll('[data-pick]').forEach((box) => { box.checked = selected.has(Number(box.dataset.pick)) && !box.disabled; });
      drawSelection();
      list.querySelector('[data-pick-all]').focus();
    });
    bar.querySelector('[data-bulk-label]').addEventListener('click', () => bulk('label'));
    bar.querySelector('[data-bulk-void]').addEventListener('click', () => bulk('void'));
    bar.querySelector('[data-bulk-export]').addEventListener('click', () => save(`${FINANCES}/export/entries?history=1&status=all&ids=${[...selected.keys()].join(',')}`));
    bar.querySelector('[data-bulk-done]').addEventListener('click', () => pick(false));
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
        <p>${plural(eligible.length, 'entry', 'entries')} will change${action === 'void' ? '. Void entries stop counting, but stay in the history and can be restored' : '. Nothing but the labels is changed'}.</p>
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
        <p class="muted small">Real amounts are written, also when they are hidden on screen. Receipts, cat shares and care records are not included.</p>`,
      onReady: (form) => form.addEventListener('change', () => { form.querySelector('[data-statement]').hidden = form.elements.what.value !== 'statement'; }),
      onSubmit: async (data) => {
        const params = new URLSearchParams(filters);
        const what = data.get('what');
        if (what === 'statement') {
          const range = new URLSearchParams({ account: data.get('account') });
          for (const key of ['preset', 'from', 'to']) if (filters[key]) range.set(key, filters[key]);
          await download(`${FINANCES}/export/statement?${range}`);
        } else {
          if (search) params.set('q', search);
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

  const refresh = () => announceChange();
  const record = () => openEntryPopup({
    onSaved: (message) => {
      if (message) toast(message);
      refresh();
    }
  });
  $('[data-new]').addEventListener('click', record);
  const menu = $('.history-tools .row-menu');
  const choose = (name, run) => $(`[data-${name}]`).addEventListener('click', () => {
    menu.open = false;
    run();
  });
  choose('select', () => pick(true));
  choose('export', openExport);
  choose('log', openChangeLog);
  choose('views', () => openSavedViews({ screen: 'ledger', filters, sort, onOpen: apply }));
  choose('labels', () => openLabels({
    onChanged: async () => {
      ({ labels } = await apiFetch(`${FINANCES}/labels`));
      spec = filterSpec({ accounts, labels, cats, groups });
      refresh();
    }
  }));
  $('[data-filters]').addEventListener('click', () => openFilters({ title: 'Filters', spec, filters: withOrder(), onApply: applyWithOrder }));
  let timer = null;
  $('[data-search]').addEventListener('input', (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      search = e.target.value.trim();
      apply();
    }, 220);
  });
  await load();
}
