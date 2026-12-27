import { apiFetch, esc, exactPhp, formatDate, formatInstant, formatPhp } from './api.js';
import { openLayer, showLayerError } from './layers.js';
import { FINANCES } from './money.js';

const ACTIONS = {
  CREATE: 'Added', UPDATE: 'Changed', VOID: 'Voided', RESTORE: 'Restored', DELETE: 'Deleted', ARCHIVE: 'Archived', UNARCHIVE: 'Used again',
  SPLIT: 'Split', UNDO_SPLIT: 'Split undone', ADJUST: 'Balance corrected', PAUSE: 'Paused', RESUME: 'Resumed', RETIRE: 'Removed',
  VERIFY: 'Verified', MATCH: 'Matched', COMPLETE: 'Completed', REOPEN: 'Reopened', CANCEL: 'Cancelled', COMMIT: 'Recorded', UNDO: 'Undone'
};
const words = (text) => text.toLowerCase().replaceAll('_', ' ');
const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const FIELDS = {
  tx_date: 'date', tx_time: 'time', tx_type: 'type', amount_php: 'amount', opening_php: 'opening balance', balance_php: 'balance',
  low_balance_php: 'low balance warning', payment_method: 'method', grouping_mode: 'shared between', group_name: 'group name'
};
// Internal numbers mean nothing to the owner
const SKIP = /(^|_)(id|ids|key|code|version|fields)$|^(updated_at|created_at|row_version|photo_path|normalized_name|entry|filters|lines)$/;

function show(key, value) {
  if (value === null || value === undefined || value === '') return 'empty';
  if (key.endsWith('_php')) return formatPhp(value);
  if (/_date$/.test(key)) return formatDate(value);
  if (/^is_/.test(key) || typeof value === 'boolean') return value ? 'yes' : 'no';
  return Array.isArray(value) ? value.filter((v) => typeof v !== 'object').join(', ') || 'none' : String(value);
}

/** "amount from ₱100.00 to ₱120.00" for each field that differs. */
function differences({ before, after }) {
  if (!before || !after) return [];
  return Object.keys(after).filter((k) => !SKIP.test(k) && typeof after[k] !== 'object' && k in before && JSON.stringify(before[k] ?? '') !== JSON.stringify(after[k] ?? ''))
    .map((k) => `${FIELDS[k] || words(k.replace(/_php$/, ''))} from ${show(k, before[k])} to ${show(k, after[k])}`);
}

const renderLog = (log, withSubject) => {
  const changes = differences(log);
  return `
    <li><span class="muted small tabular">${esc(formatInstant(log.created_at))}</span>
      <strong>${esc(ACTIONS[log.action] || sentence(words(log.action)))}${withSubject ? ` <span class="muted">${esc(words(log.entity_type))}</span>` : ''}</strong>
      ${log.note ? `<span>${esc(formatNote(log.note))}</span>` : ''}
      ${changes.length > 0 ? `<span class="muted small">${esc(sentence(changes.join('; ')))}</span>` : ''}</li>`;
};
const formatNote = (note) => (formatPhp(1) === exactPhp(1) ? note : note.replace(/₱[\d,.]+/g, formatPhp(0)));

/** A closed section that loads what was changed on one record once it is opened. */
export const changeSection = (type, id) => `
  <details class="changes" data-changes="${esc(type)}" data-changes-id="${id}"><summary>Changes</summary><p class="muted small">Loading...</p></details>`;

export function bindChanges(root) {
  root.querySelectorAll('[data-changes]').forEach((box) => box.addEventListener('toggle', async () => {
    if (!box.open || box.dataset.loaded) return;
    box.dataset.loaded = '1';
    const { changes: type, changesId: id } = box.dataset;
    try {
      const { audit_logs: logs } = await apiFetch(`${FINANCES}/audit?entity_type=${encodeURIComponent(type)}&entity_id=${id}`);
      box.innerHTML = `<summary>Changes</summary>${logs.length === 0 ? '<p class="muted small">No changes were recorded for this.</p>' : `<ul class="audit-list">${logs.map((l) => renderLog(l, false)).join('')}</ul>`}`;
    } catch (err) {
      delete box.dataset.loaded;
      box.innerHTML = `<summary>Changes</summary><p class="negative small">${esc(err.message)}</p>`;
    }
  }));
}

/** Everything that was changed, newest first. */
export function openChangeLog() {
  const layer = openLayer({ title: 'Change Log', className: 'layer-wide', body: '<ul class="audit-list"></ul><div class="layer-buttons"><button type="button" class="btn btn-outline" data-more>Show Older</button></div>' });
  const more = layer.body.querySelector('[data-more]');
  let before = '';
  const load = async () => {
    more.disabled = true;
    try {
      const { audit_logs: logs } = await apiFetch(`${FINANCES}/audit${before ? `?before=${before}` : ''}`);
      layer.body.querySelector('ul').insertAdjacentHTML('beforeend', logs.map((l) => renderLog(l, true)).join(''));
      if (!before && logs.length === 0) layer.body.querySelector('ul').innerHTML = '<li class="muted">Nothing was changed yet.</li>';
      before = logs.at(-1)?.id;
      more.hidden = logs.length < 100;
    } catch (err) {
      showLayerError(layer, err.message);
    }
    more.disabled = false;
  };
  more.addEventListener('click', load);
  load();
}
