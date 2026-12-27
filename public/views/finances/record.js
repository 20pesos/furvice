import { apiFetch, esc, formatDate, formatPhp, plural } from '../../api.js';
import { openEntryPopup } from '../../entryPopup.js';
import { act } from '../../forms.js';
import { bindChanges, changeSection } from '../../history.js';
import { renderLabel } from '../../labels.js';
import { redraw, toast } from '../../layers.js';
import { FINANCES, categoryIcon, categoryName, renderFinanceTabs, showCurrentTab } from '../../money.js';
import { attachButton, bindReceipts, readFiles, renderReceipts, uploadReceipts } from '../../receipts.js';
import { icon } from '../../icons.js';
import { backLink } from './page.js';
import { openSplit } from './split.js';

const LEDGER = '/owner/finances/ledger';
export const recordUrl = (item) => `${LEDGER}/${item.kind === 'Transfer' || item.kind === 'Loan' ? 'move' : 'entry'}/${item.id}`;
const link = (href, text) => `<a href="${href}" data-link="${href}">${text}</a>`;
const row = (name, value) => (value ? `<div><dt>${name}</dt><dd>${value}</dd></div>` : '');
const button = (name, label, look = 'btn-outline') => `<button type="button" class="btn ${look} btn-sm" data-do="${name}">${label}</button>`;

/** Gets one ledger record: { type: 'entry' | 'move', data } */
export async function fetchRecord(type, id) {
  if (type === 'move') return { type, data: (await apiFetch(`${FINANCES}/moves/${id}`)).move };
  return { type, data: (await apiFetch(`${FINANCES}/transactions/${id}`)).transaction };
}

export const recordTitle = ({ type, data }) => (type === 'move' ? data.movement : categoryName(data.category));

/** Everything about one record, for the page and for the panel beside the ledger. */
export function renderRecord({ type, data }, heading = 'h3') {
  return type === 'move' ? renderMove(data) : renderEntry(data, heading);
}

const voidNotice = (r, isVoid, reason) => (isVoid ? `<p class="notice notice-info"><strong>Void.</strong> It counts toward nothing.${reason ? ` Reason: ${esc(reason)}` : ''}</p>` : '');

function renderEntry(t, heading) {
  const isSplit = t.void_kind === 'Split';
  const can = t.capabilities;
  const sign = t.tx_type === 'Income' ? '+' : '-';
  return `
    <p class="record-amount tabular ${t.is_void ? 'is-void' : t.tx_type === 'Income' ? 'positive' : ''}">${esc(`${sign}${formatPhp(t.amount_php)}`)}</p>
    ${isSplit ? `<p class="notice notice-info"><strong>Original receipt.</strong> It was split into the lines below, and only those count.</p>` : voidNotice(t, t.is_void === 1, t.void_reason)}
    <dl class="info-list">
      ${row('Type', t.tx_type)}
      ${row('Date', `${formatDate(t.tx_date)}${t.tx_time ? ` at ${esc(t.tx_time)}` : ''}`)}
      ${row('Account', `${link(`/owner/finances/accounts/${t.account_id}`, esc(t.account_name))}${t.account_archived ? ' (archived)' : ''}`)}
      ${row('Description', esc(t.description))}
      ${row(t.tx_type === 'Income' ? 'Paid By' : 'Paid To', esc(t.payee))}
      ${row('Place', esc(t.place))}
      ${row('Labels', t.labels.map(renderLabel).join(' '))}
      ${row('Source', `${esc(t.source)}${t.was_imported && t.source !== 'Imported' ? ', first imported' : ''}`)}
      ${row('Reservation', t.reservation_id && link(`/owner/reservations/${t.reservation_id}`, 'View payment and reservation'))}
      ${row('Planned Payment', t.plan_id && link(`/owner/finances/planned?plan=${t.plan_id}`, 'View the plan'))}
      ${row('Split', t.split_parent_id && link(`${LEDGER}/entry/${t.split_parent_id}`, 'View original receipt'))}
    </dl>
    ${isSplit ? `
      <${heading} class="record-part">Lines</${heading}>
      <ul class="ruled-list">${(t.split_lines || []).map((l) => `
        <li class="ruled-row"><span class="ruled-main">${link(`${LEDGER}/entry/${l.id}`, esc(categoryName(l.category)))}<span class="ruled-note">${esc([l.description, l.grouping_mode].filter(Boolean).join(', '))}</span></span><span class="tabular">${esc(formatPhp(l.amount_php))}</span></li>`).join('')}
        <li class="ruled-row"><strong class="ruled-main">Total</strong><strong class="tabular">${esc(formatPhp(t.split_total_php))}</strong></li></ul>` : ''}
    ${t.tx_type === 'Expense' && !isSplit || t.allocations.length > 0 ? `
      <${heading} class="record-part">Cats</${heading}>
      ${t.allocations.length === 0 ? '<p class="muted">Unassigned. Not related to any cat.</p>' : `
        <p class="muted small">${t.grouping_mode === 'Group of Cats' ? `Group: ${esc(t.group_name || 'deleted')}. ` : t.grouping_mode === 'All Cats' ? 'All cats at home at the time. ' : ''}Shares as saved.</p>
        <ul class="ruled-list">${t.allocations.map((a) => `
          <li class="ruled-row"><span class="ruled-main">${link(`/owner/cats/${a.cat_id}`, esc(a.cat_name))}</span><span class="tabular">${esc(formatPhp(a.allocated_amount_php))}</span></li>`).join('')}</ul>`}` : ''}
    <${heading} class="record-part">Receipts</${heading}>
    ${t.attachments.length === 0 ? '<p class="muted">None attached.</p>' : renderReceipts(t.attachments, { removable: !t.split_parent_id })}
    ${t.split_parent_id || t.is_void ? '' : attachButton()}
    ${t.is_reservation_linked ? '<p class="muted small">This belongs to a reservation. Change or void the payment there.</p>' : ''}
    <div class="record-actions">
      ${can.edit ? button('edit', 'Edit Entry', 'btn-primary') : ''}
      ${can.clone ? button('clone', 'Record Again') : ''}
      ${can.split ? button('split', 'Split Into Categories') : ''}
      ${can.undo_split ? button('undo-split', 'Undo Split') : ''}
      ${can.restore ? button('restore', 'Restore Entry', 'btn-primary') : ''}
      ${can.void ? button('void', 'Void Entry', 'btn-danger') : ''}
    </div>
    ${changeSection('transaction', t.id)}`;
}

function renderMove(m) {
  const [from, to] = ['from', 'to'].map((side) => m.accounts.find((a) => a.side === side));
  const account = (a) => a && link(`/owner/finances/accounts/${a.id}`, esc(a.name));
  return `
    <p class="record-amount tabular ${m.is_void ? 'is-void' : ''}">${esc(formatPhp(m.amount_php))}</p>
    ${voidNotice(m, m.is_void, m.void_reason)}
    ${m.no_cash_impact ? '<p class="notice notice-info">No account cash impact. This only changes the loan.</p>' : ''}
    <dl class="info-list">
      ${row('Movement', esc(m.movement))}
      ${row('Date', `${formatDate(m.tx_date)}${m.tx_time ? ` at ${esc(m.tx_time)}` : ''}`)}
      ${row('From', account(from))}
      ${row('To', account(to))}
      ${row('With', esc(m.payee))}
      ${row('Note', esc(m.description))}
      ${row('Loan', m.debt_id && link('/owner/finances/debts', 'View the loan'))}
    </dl>
    <p class="muted small">${m.kind === 'Transfer' ? 'A transfer moves money between your own accounts. It is not income or an expense.' : 'A loan changes your balance, but is not income or an expense.'}</p>
    <div class="record-actions">
      ${m.capabilities.restore ? button('restore', 'Restore', 'btn-primary') : ''}
      ${m.capabilities.void ? button('void', m.kind === 'Transfer' ? 'Void Transfer' : 'Void Movement', 'btn-danger') : ''}
    </div>
    ${changeSection(m.kind === 'Transfer' ? 'transfer' : 'loan movement', m.id)}`;
}

/** What each button of a record does. `onChanged` runs after every change. */
export function recordActions({ type, data }, onChanged) {
  const saved = (message) => {
    if (message) toast(message);
    onChanged();
  };
  const reason = { label: 'Reason', required: true };
  if (type === 'move') {
    const what = data.kind === 'Transfer' ? 'transfer' : 'loan movement';
    const url = `${FINANCES}/moves/${data.id}`;
    return {
      void: () => act({
        url: `${url}/void`, record: data, message: `The ${what} is void.`, done: onChanged,
        confirm: { title: `Void this ${what}?`, message: data.kind === 'Transfer' ? 'Both account balances go back to what they were. You can restore it later.' : 'The loan and any account balance go back to what they were. You can restore it later.', confirmLabel: 'Void', danger: true, input: reason }
      }),
      restore: () => act({ url: `${url}/restore`, record: data, message: `The ${what} counts again.`, done: onChanged })
    };
  }
  const url = `${FINANCES}/transactions/${data.id}`;
  return {
    edit: () => openEntryPopup({ tx: data, onSaved: saved }),
    clone: () => openEntryPopup({ copy: data, onSaved: saved }),
    split: () => openSplit(data, onChanged),
    void: () => act({
      url, method: 'DELETE', record: data, message: 'Entry voided.', done: onChanged,
      confirm: {
        title: 'Void this entry?', message: `It stops counting toward balances, reports and budgets, but stays in the ledger. You can restore it later.${data.plan_id ? ' The planned payment does not become due again by itself.' : ''}`,
        confirmLabel: 'Void Entry', danger: true, input: reason
      }
    }),
    restore: () => act({ url: `${url}/restore`, record: data, message: 'Entry restored.', done: onChanged }),
    'undo-split': () => act({
      url: `${url}/undo-split`, record: data, message: 'Split undone. The original counts again.', done: onChanged,
      confirm: { title: 'Undo this split?', message: `The ${plural(data.split_lines?.length || 0, 'line')} become void and the original entry counts again, in one step.`, confirmLabel: 'Undo Split', danger: true }
    })
  };
}

export function bindRecord(root, record, onChanged) {
  const { type, data } = record;
  bindChanges(root);
  const actions = recordActions(record, onChanged);
  root.querySelectorAll('[data-do]').forEach((btn) => btn.addEventListener('click', () => actions[btn.dataset.do]()));
  if (type === 'move') return;
  if (!data.split_parent_id) bindReceipts(root, data.attachments, onChanged);
  root.querySelector('[data-files]')?.addEventListener('change', async (e) => {
    const { files, problems } = readFiles(e.target.files, data.attachments.length);
    if (problems.length > 0) toast(problems.join(' '), true);
    if (files.length > 0) await uploadReceipts(data.id, files, onChanged);
  });
}

/** The full page of one record. */
export const renderRecordPage = (type) => async ({ root, isStale }, id) => {
  async function load() {
    const record = await fetchRecord(type, id);
    if (isStale()) return;
    redraw(root, `
      <div class="container finances money-page">
        ${renderFinanceTabs()}
        ${backLink(LEDGER, 'Ledger')}
        <article class="record record-page"><h1>${recordIcon(record.type === 'move' ? record.data : { kind: record.data.tx_type, category: record.data.category })} ${esc(recordTitle(record))}</h1>${renderRecord(record, 'h2')}</article>
      </div>`);
    showCurrentTab(root);
    bindRecord(root, record, load);
  }
  await load();
};

export const recordIcon = (item) => (item.kind === 'Transfer' ? icon('transfer') : item.kind === 'Loan' ? icon('loan') : categoryIcon(item.category));
