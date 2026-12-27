import { apiFetch, esc, formatDate, formatPhp, plural } from '../../api.js';
import { openEntryPopup } from '../../entryPopup.js';
import { act } from '../../forms.js';
import { bindChanges, changeSection } from '../../history.js';
import { renderLabel } from '../../labels.js';
import { CHANGED, announceChange, openLayer, redraw, toast } from '../../layers.js';
import { FINANCES, categoryIcon, categoryName } from '../../money.js';
import { attachButton, bindReceipts, readFiles, renderReceipts, uploadReceipts } from '../../receipts.js';
import { icon } from '../../icons.js';
import { openSplit } from './split.js';

const LEDGER = '/owner/finances/ledger';
export const recordUrl = (item) => `${LEDGER}/${item.kind === 'Transfer' || item.kind === 'Loan' ? 'move' : 'entry'}/${item.id}`;
const link = (href, text) => `<a href="${href}" data-link="${href}">${text}</a>`;
const row = (name, value) => (value ? `<div><dt>${name}</dt><dd>${value}</dd></div>` : '');
const button = (name, label, look = 'btn-outline') => `<button type="button" class="btn ${look} btn-sm" data-do="${name}">${label}</button>`;

/** Gets one ledger record: { type: 'entry' | 'move', data } */
async function fetchRecord(type, id) {
  if (type === 'move') return { type, data: (await apiFetch(`${FINANCES}/moves/${id}`)).move };
  return { type, data: (await apiFetch(`${FINANCES}/transactions/${id}`)).transaction };
}

const recordTitle = ({ type, data }) => (type === 'move' ? data.movement : categoryName(data.category));

/** Everything about one record. */
const renderRecord = ({ type, data }) => (type === 'move' ? renderMove(data) : renderEntry(data));

const voidNotice = (r, isVoid, reason) => (isVoid ? `<p class="notice notice-info"><strong>Void.</strong> It counts toward nothing.${reason ? ` Reason: ${esc(reason)}` : ''}</p>` : '');

/** The saved share of each cat. A longer list is folded behind its summary. */
function renderShares(t) {
  const shares = t.allocations.map((a) => a.allocated_amount_php);
  const who = t.grouping_mode === 'Group of Cats' ? t.group_name || 'Deleted group' : t.grouping_mode === 'All Cats' ? 'All cats at home' : '';
  const list = `<ul class="ruled-list">${t.allocations.map((a) => `
    <li class="ruled-row"><span class="ruled-main">${link(`/owner/cats/${a.cat_id}`, esc(a.cat_name))}</span><span class="tabular">${esc(formatPhp(a.allocated_amount_php))}</span></li>`).join('')}</ul>`;
  if (shares.length <= 3) return list;
  const about = Math.max(...shares) - Math.min(...shares) < 0.015 ? `, ${formatPhp(Math.min(...shares))} each` : '';
  return `<details class="changes"><summary>${esc(who ? `${who}: ` : '')}${plural(shares.length, 'cat')}${esc(about)}</summary>${list}</details>`;
}

function renderEntry(t) {
  const isSplit = t.void_kind === 'Split';
  const can = t.capabilities;
  const sign = t.tx_type === 'Income' ? '+' : '-';
  return `
    <p class="record-amount tabular ${t.is_void ? 'is-void' : t.tx_type === 'Income' ? 'positive' : ''}">${esc(`${sign}${formatPhp(t.amount_php)}`)}</p>
    ${isSplit ? '<p class="notice notice-info"><strong>Original receipt.</strong> Only the lines below count.</p>' : voidNotice(t, t.is_void === 1, t.void_reason)}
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
      <h3 class="record-part">Lines</h3>
      <ul class="ruled-list">${(t.split_lines || []).map((l) => `
        <li class="ruled-row"><span class="ruled-main">${link(`${LEDGER}/entry/${l.id}`, esc(categoryName(l.category)))}<span class="ruled-note">${esc([l.description, l.grouping_mode].filter(Boolean).join(', '))}</span></span><span class="tabular">${esc(formatPhp(l.amount_php))}</span></li>`).join('')}
        <li class="ruled-row"><strong class="ruled-main">Total</strong><strong class="tabular">${esc(formatPhp(t.split_total_php))}</strong></li></ul>` : ''}
    ${t.tx_type === 'Expense' && !isSplit || t.allocations.length > 0 ? `
      <h3 class="record-part">Cats</h3>
      ${t.allocations.length === 0 ? '<p class="muted">Unassigned</p>' : `
        ${renderShares(t)}`}` : ''}
    <h3 class="record-part">Receipts</h3>
    ${t.attachments.length === 0 ? '' : renderReceipts(t.attachments, { removable: !t.split_parent_id })}
    ${t.split_parent_id || t.is_void ? '' : attachButton()}
    ${t.is_reservation_linked ? '<p class="muted">Change or void this payment in its reservation.</p>' : ''}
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
    <div class="record-actions">
      ${m.capabilities.restore ? button('restore', 'Restore', 'btn-primary') : ''}
      ${m.capabilities.void ? button('void', m.kind === 'Transfer' ? 'Void Transfer' : 'Void Movement', 'btn-danger') : ''}
    </div>
    ${changeSection(m.kind === 'Transfer' ? 'transfer' : 'loan movement', m.id)}`;
}

/** What each button of a record does. `onChanged` runs after every change. */
function recordActions({ type, data }, onChanged) {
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
        title: 'Void this entry?', message: `It stops counting toward balances, reports and budgets, but stays in the history. You can restore it later.${data.plan_id ? ' The planned payment does not become due again by itself.' : ''}`,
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

function bindRecord(root, record, onChanged) {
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

/** One record in a pop-up over whatever is open. */
export async function openRecord(type, id, { onOpen = () => {}, onClose = null } = {}) {
  const load = async () => {
    let record;
    try {
      record = await fetchRecord(type, id);
    } catch (err) {
      if (layer.isOpen) layer.body.innerHTML = `<p class="notice notice-error" role="alert">${esc(err.status === 404 ? 'This record does not exist.' : err.message)}</p>`;
      return;
    }
    if (!layer.isOpen) return;
    layer.setTitle(recordTitle(record));
    redraw(layer.body, renderRecord(record));
    bindRecord(layer.body, record, announceChange);
  };
  const layer = openLayer({
    title: 'Loading...',
    className: 'layer-record',
    body: '<p class="muted" role="status">Loading...</p>',
    onClose: () => {
      document.removeEventListener(CHANGED, load);
      if (onClose) onClose();
    }
  });
  onOpen(layer);
  document.addEventListener(CHANGED, load);
  await load();
}

export const recordIcon = (item) => (item.kind === 'Transfer' ? icon('transfer') : item.kind === 'Loan' ? icon('loan') : categoryIcon(item.category));
