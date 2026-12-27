import { apiFetch, esc, formatDate, formatPhp, todayLocal } from './api.js';
import { fromCsv, toCsv } from './csv.js';
import { openEntryPopup } from './entryPopup.js';
import { icon } from './icons.js';
import { renderLabel } from './labels.js';
import { askConfirm, openLayer, toast } from './layers.js';
import { EXPENSE_CATEGORIES, FINANCES, INCOME_CATEGORIES, openForm } from './money.js';

const ACTIONS = { CREATE: 'Added', UPDATE: 'Edited', VOID: 'Voided', DELETE: 'Deleted' };
const SORTS = {
  newest: ['Newest First', null],
  oldest: ['Oldest First', (a, b) => a.tx_date.localeCompare(b.tx_date) || a.tx_time.localeCompare(b.tx_time) || a.id - b.id],
  highest: ['Largest Amount', (a, b) => b.amount_php - a.amount_php],
  lowest: ['Smallest Amount', (a, b) => a.amount_php - b.amount_php]
};
const HIDDEN_FIELDS = new Set(['id', 'owner_id', 'created_at', 'updated_at', 'is_void']);

function describeCats(t) {
  if (t.tx_type === 'Income') return '';
  if (t.grouping_mode === 'One Cat') return t.allocations[0]?.cat_name || 'One cat';
  if (t.grouping_mode === 'Unassigned') return 'Unassigned';
  const name = t.grouping_mode === 'All Cats' ? 'All Cats' : t.group_name || 'Deleted group';
  return `${name}: ${t.allocations.map((a) => a.cat_name).join(', ')}`;
}

function fieldName(key) {
  const words = key.replace(/^tx_/, '').replace(/_php$/, '').replaceAll('_', ' ');
  return words[0].toUpperCase() + words.slice(1);
}

function fieldValue(key, value) {
  if (value === null || value === undefined || value === '') return 'blank';
  return key.endsWith('_php') ? formatPhp(value) : String(value);
}

// Turns the stored before and after records into short lines such as "Amount: ₱100.00 to ₱150.00"
function describeChange({ before, after, note }) {
  const keys = [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])]
    .filter((k) => !HIDDEN_FIELDS.has(k) && !k.endsWith('_id'));
  const lines = before && after
    ? keys.filter((k) => k in after && String(before[k] ?? '') !== String(after[k] ?? ''))
      .map((k) => `${fieldName(k)}: ${fieldValue(k, before[k])} to ${fieldValue(k, after[k])}`)
    : [keys.map((k) => [k, (after || before)[k]])
      .filter(([, v]) => v !== '' && v !== null && typeof v !== 'object')
      .map(([k, v]) => `${fieldName(k)}: ${fieldValue(k, v)}`).join(', ')].filter(Boolean);
  if (note && !lines.some((l) => l.includes(note))) lines.push(note);
  return lines;
}

/** Keeps the entries that match every filter in use, in the chosen order. */
export function filterEntries(entries, f) {
  const words = f.search.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = entries.filter((t) => {
    const text = [t.description, t.payee, t.place, t.category, t.account_name, t.amount_php, ...t.labels.map((l) => l.name), ...t.allocations.map((a) => a.cat_name)]
      .join(' ').toLowerCase();
    return words.every((w) => text.includes(w))
      && (!f.type || t.tx_type === f.type)
      && (!f.category || t.category === f.category)
      && (!f.account || String(t.account_id) === f.account)
      && (!f.label || t.labels.some((l) => String(l.id) === f.label))
      && (!f.from || t.tx_date >= f.from)
      && (!f.to || t.tx_date <= f.to);
  });
  const [, order] = SORTS[f.sort];
  return order ? shown.sort(order) : shown;
}

function download(filename, text) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(['\uFEFF', text], { type: 'text/csv;charset=utf-8' }));
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

function openImport({ onImported }) {
  openForm({
    title: 'Import Entries',
    submitLabel: 'Import',
    fields: `
      <p>Choose a CSV file with the same columns as an export: Date (2026-05-31), Type, Category, Amount and Account. Time, Payee, Place and Description are optional.</p>
      <p>Entries you already have are skipped. Cats and labels are not imported.</p>
      <div class="field">
        <label for="import-file">File</label>
        <input type="file" id="import-file" accept=".csv,text/csv" required />
      </div>`,
    onSubmit: async (_data, layer) => {
      const rows = fromCsv(await layer.body.querySelector('#import-file').files[0].text());
      const { imported, skipped } = await apiFetch(`${FINANCES}/import`, { method: 'POST', body: { rows } });
      onImported();
      return `${imported} ${imported === 1 ? 'entry' : 'entries'} imported${skipped > 0 ? `, ${skipped} already here` : ''}.`;
    }
  });
}

export async function openHistoryPopup({ onChanged }) {
  let showVoid = false;
  let showAudit = false;
  let showFilters = false;
  let transactions = [];
  let audit = { audit_logs: [] };
  const filter = { search: '', type: '', category: '', account: '', label: '', from: '', to: '', sort: 'newest' };
  const layer = openLayer({
    title: 'Transaction History',
    kind: 'screen',
    className: 'layer-history',
    body: '<div class="history"><p class="muted">Loading...</p></div>'
  });
  const root = layer.body.querySelector('.history');

  function rowActions(t) {
    if (t.is_reservation_linked) return '<span class="muted small">Managed in Reservations</span>';
    if (t.is_void) return `<button type="button" class="btn btn-quiet btn-sm" data-restore="${t.id}">Undo Void</button>`;
    return `
      <div class="tx-actions">
        <button type="button" class="icon-btn" data-edit="${t.id}" aria-label="Edit this entry" title="Edit">${icon('pencil')}</button>
        <button type="button" class="icon-btn icon-btn-danger" data-void="${t.id}" aria-label="Void this entry" title="Void">${icon('void')}</button>
      </div>`;
  }

  const select = (key, label, options) => `
    <div class="field">
      <label for="history-${key}">${label}</label>
      <select id="history-${key}" data-filter-by="${key}">
        ${options.map(([value, text]) => `<option value="${esc(value)}" ${filter[key] === String(value) ? 'selected' : ''}>${esc(text)}</option>`).join('')}
      </select>
    </div>`;

  async function load() {
    const [list, log, { accounts }, { labels }] = await Promise.all([
      apiFetch(`${FINANCES}/transactions?include_void=${showVoid ? '1' : '0'}`),
      showAudit ? apiFetch(`${FINANCES}/audit`) : { audit_logs: [] },
      apiFetch(`${FINANCES}/accounts`),
      apiFetch(`${FINANCES}/labels`)
    ]);
    if (!layer.isOpen) return;
    ({ transactions } = list);
    audit = log;

    root.innerHTML = `
      <div class="history-tools">
        <input type="search" data-filter-by="search" aria-label="Search entries" placeholder="Search description, payee, cat or amount" value="${esc(filter.search)}" />
        <button type="button" class="btn btn-outline btn-sm" data-toggle-filters aria-expanded="${showFilters}">${icon('filter')} Filter</button>
      </div>
      <div class="history-filters" ${showFilters ? '' : 'hidden'}>
        ${select('type', 'Type', [['', 'All'], ['Income', 'Income'], ['Expense', 'Expense']])}
        ${select('category', 'Category', [['', 'All'], ...[...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES].map((c) => [c, c])])}
        ${select('account', 'Account', [['', 'All'], ...accounts.map((a) => [a.id, a.name])])}
        ${select('label', 'Label', [['', 'All'], ...labels.map((l) => [l.id, l.name])])}
        <div class="field"><label for="history-from">From</label><input type="date" id="history-from" data-filter-by="from" value="${filter.from}" /></div>
        <div class="field"><label for="history-to">To</label><input type="date" id="history-to" data-filter-by="to" value="${filter.to}" /></div>
        ${select('sort', 'Order', Object.entries(SORTS).map(([key, [label]]) => [key, label]))}
        <button type="button" class="text-link" data-clear>Clear Filters</button>
      </div>
      <div data-results></div>
    `;
    root.querySelectorAll('[data-filter-by]').forEach((input) => input.addEventListener('input', () => {
      filter[input.dataset.filterBy] = input.value;
      renderResults();
    }));
    root.querySelector('[data-toggle-filters]').addEventListener('click', (e) => {
      showFilters = !showFilters;
      root.querySelector('.history-filters').hidden = !showFilters;
      e.currentTarget.setAttribute('aria-expanded', String(showFilters));
    });
    root.querySelector('[data-clear]').addEventListener('click', () => {
      Object.assign(filter, { search: '', type: '', category: '', account: '', label: '', from: '', to: '', sort: 'newest' });
      load();
    });
    renderResults();
  }

  function renderResults() {
    const shown = filterEntries(transactions, filter);
    const counted = shown.filter((t) => !t.is_void);
    const sum = (type) => formatPhp(counted.filter((t) => t.tx_type === type).reduce((acc, t) => acc + t.amount_php, 0));
    const box = root.querySelector('[data-results]');

    box.innerHTML = `
      <div class="history-bar">
        <span class="muted tabular">${shown.length === 1 ? '1 entry' : `${shown.length} entries`}, ${esc(sum('Income'))} in, ${esc(sum('Expense'))} out</span>
        <span class="tx-actions">
          <button type="button" class="btn btn-quiet btn-sm" data-export ${shown.length === 0 ? 'disabled' : ''}>Export CSV</button>
          <button type="button" class="btn btn-quiet btn-sm" data-import>Import CSV</button>
          <button type="button" class="btn btn-quiet btn-sm" data-toggle-void>${showVoid ? 'Hide Voided' : 'Show Voided'}</button>
          <button type="button" class="btn btn-quiet btn-sm" data-toggle-audit>${showAudit ? 'Hide Change Log' : 'Show Change Log'}</button>
        </span>
      </div>
      ${showAudit ? `
        <section class="audit">
          <h3>Change Log</h3>
          <ul class="audit-list">
            ${audit.audit_logs.map((a) => `
              <li>
                <span class="muted tabular">${esc(formatDate(a.created_at.slice(0, 10)))}</span>
                <div>
                  <strong>${ACTIONS[a.action] || esc(fieldName(a.action.toLowerCase()))} ${esc(a.entity_type.replaceAll('_', ' '))}</strong>
                  ${describeChange(a).map((line) => `<div class="muted">${esc(line)}</div>`).join('')}
                </div>
              </li>
            `).join('') || '<li class="muted">Nothing has been changed yet.</li>'}
          </ul>
        </section>
      ` : ''}
      ${shown.length === 0 ? `<p class="muted">${transactions.length === 0 ? 'Nothing recorded yet.' : 'No entries match.'}</p>` : `
        <div class="table-wrap">
          <table class="history-table">
            <thead>
              <tr><th>Date</th><th>Category</th><th>Details</th><th>Account</th><th class="num-col">Amount</th><th><span class="visually-hidden">Actions</span></th></tr>
            </thead>
            <tbody>
              ${shown.map((t) => `
                <tr class="${t.is_void ? 'is-void' : ''}">
                  <td class="tabular nowrap">${esc(formatDate(t.tx_date))}${t.tx_time ? `<div class="muted small">${esc(t.tx_time)}</div>` : ''}</td>
                  <td><strong>${esc(t.category)}</strong><div class="muted small">${esc(t.tx_type)}</div></td>
                  <td>
                    ${[t.payee, t.description, t.place].filter(Boolean).map((v) => `<div>${esc(v)}</div>`).join('')}
                    <div class="muted small">${esc(describeCats(t))}</div>
                    ${t.labels.length > 0 ? `<div class="label-tags">${t.labels.map(renderLabel).join('')}</div>` : ''}
                    ${t.attachments.length > 0 ? `
                      <div class="attachment-links small">${icon('clip')}
                        ${t.attachments.map((a, i) => `<a href="/api/owner/finances/attachments/${a.id}" target="_blank" rel="noopener">Image ${i + 1}</a>`).join('')}
                      </div>` : ''}
                    ${t.is_void ? `<div class="negative small">Voided: ${esc(t.void_reason)}</div>` : ''}
                  </td>
                  <td>${esc(t.account_name || t.payment_method)}</td>
                  <td class="num-col ${t.tx_type === 'Income' ? 'positive' : 'negative'}">${t.tx_type === 'Income' ? '+' : '−'}${esc(formatPhp(t.amount_php))}</td>
                  <td>${rowActions(t)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `}
    `;

    box.querySelector('[data-toggle-void]').addEventListener('click', () => {
      showVoid = !showVoid;
      load();
    });
    box.querySelector('[data-toggle-audit]').addEventListener('click', () => {
      showAudit = !showAudit;
      load();
    });

    const changed = (message) => {
      if (message) toast(message);
      load();
      onChanged();
    };
    box.querySelector('[data-import]').addEventListener('click', () => openImport({ onImported: () => changed() }));
    box.querySelector('[data-export]').addEventListener('click', () => {
      download(`furvice-entries-${todayLocal()}.csv`, toCsv(shown.map((e) => ({
        ...e,
        account: e.account_name,
        labels: e.labels.map((l) => l.name).join('; '),
        cats: e.allocations.map((a) => a.cat_name).join('; ')
      }))));
    });
    box.querySelectorAll('[data-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openEntryPopup({ tx: transactions.find((t) => t.id === Number(btn.dataset.edit)), onSaved: changed });
      });
    });
    box.querySelectorAll('[data-void]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const reason = await askConfirm({
          title: 'Void this entry?',
          message: 'It stops counting toward your balance. You can undo this later.',
          confirmLabel: 'Void Entry',
          danger: true,
          input: { label: 'Reason', value: 'Entered in error' }
        });
        if (reason === false) return;
        try {
          await apiFetch(`/api/owner/finances/transactions/${btn.dataset.void}`, { method: 'DELETE', body: { reason } });
          changed('Entry voided.');
        } catch (err) {
          toast(err.message, true);
        }
      });
    });
    box.querySelectorAll('[data-restore]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiFetch(`/api/owner/finances/transactions/${btn.dataset.restore}/restore`, { method: 'POST', body: {} });
          changed('Entry restored.');
        } catch (err) {
          toast(err.message, true);
        }
      });
    });
  }

  await load();
}
