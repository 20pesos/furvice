import { apiFetch, esc, plural } from './api.js';
import { act, field, openForm } from './forms.js';
import { openLayer, showLayerError } from './layers.js';
import { FINANCES } from './money.js';

export function renderLabel(label) {
  return `<span class="label-tag"><span class="color-key" style="background:${esc(label.color)}"></span>${esc(label.name)}</span>`;
}

const COLOR_NAMES = ['Terracotta', 'Teal', 'Ochre', 'Blue', 'Olive', 'Berry'];
export const colorField = (colors, chosen, { none = false } = {}) => `
  <fieldset class="field"><legend>Color</legend>
    <div class="color-choices">
      ${none ? `<label class="color-none"><input type="radio" name="color" value="" ${chosen ? '' : 'checked'} /> <span class="color-default">Default</span></label>` : ''}
      ${colors.map((c, i) => `
        <label><input type="radio" name="color" value="${c}" ${c === chosen ? 'checked' : ''} />
          <span style="background:${c}"></span><span class="visually-hidden">${COLOR_NAMES[i] || `Color ${i + 1}`}</span></label>`).join('')}
    </div>
  </fieldset>`;

/** Adds a label, or renames and recolors one. `onSaved` gets the saved label. */
export function openLabelForm({ label = null, colors, onSaved }) {
  openForm({
    title: label ? 'Edit Label' : 'New Label',
    submitLabel: label ? 'Save Label' : 'Add Label',
    record: label,
    fields: `${field('name', 'Name', 'type="text" required maxlength="80"', label?.name)}${colorField(colors, label?.color || colors[0])}`,
    onSubmit: async (data, { save }) => {
      const body = { name: data.get('name').trim(), color: data.get('color') };
      const res = await save(`${FINANCES}/labels${label ? `/${label.id}` : ''}`, { method: label ? 'PATCH' : 'POST', body });
      onSaved(res.label);
      return label ? 'Label saved.' : 'Label added.';
    }
  });
}

const used = (u) => [
  u.entries > 0 ? plural(u.entries, 'entry', 'entries') : '',
  ...[['budgets', 'budget'], ['plans', 'planned payment'], ['templates', 'template']].filter(([k]) => u[k].length > 0).map(([k, word]) => `${plural(u[k].length, word)} (${u[k].join(', ')})`)
].filter(Boolean).join(', ');

/** Add, rename, recolor, archive and delete labels. `onChanged` runs after every change. */
export function openLabels({ onChanged }) {
  const layer = openLayer({ title: 'Labels' });
  const changed = () => {
    load();
    onChanged();
  };

  async function load() {
    let data;
    try {
      data = await apiFetch(`${FINANCES}/labels`);
    } catch (err) {
      showLayerError(layer, err.message);
      return;
    }
    if (!layer.isOpen) return;
    const { labels, colors } = data;
    const sorted = [...labels].sort((a, b) => a.is_archived - b.is_archived || a.name.localeCompare(b.name));
    layer.body.innerHTML = `
      ${labels.length === 0 ? '<p class="muted">Labels sort entries in your own way, across categories. An event or a supplier works well.</p>' : `
        <ul class="ruled-list">${sorted.map((l) => `
          <li class="ruled-row ${l.is_archived ? 'is-quiet' : ''}">
            <span class="ruled-main">${renderLabel(l)}${l.is_archived ? '<span class="ruled-note">Archived. Stays on the entries that have it.</span>' : ''}</span>
            <span class="tx-actions">
              <button type="button" class="btn btn-quiet btn-sm" data-edit="${l.id}" aria-label="Edit ${esc(l.name)}">Edit</button>
              <button type="button" class="btn btn-quiet btn-sm" data-archive="${l.id}" aria-label="${l.is_archived ? 'Use again' : 'Archive'} ${esc(l.name)}">${l.is_archived ? 'Use Again' : 'Archive'}</button>
              <button type="button" class="btn btn-quiet btn-sm" data-delete="${l.id}" aria-label="Delete ${esc(l.name)}">Delete</button>
            </span>
          </li>`).join('')}</ul>`}
      <div class="layer-buttons"><button type="button" class="btn btn-outline" data-new>New Label</button></div>`;
    const on = (name, handler) => layer.body.querySelectorAll(`[data-${name}]`).forEach((b) => b.addEventListener('click', () => handler(labels.find((l) => l.id === Number(b.getAttribute(`data-${name}`))))));
    on('new', () => openLabelForm({ colors, onSaved: changed }));
    on('edit', (label) => openLabelForm({ label, colors, onSaved: changed }));
    on('archive', (label) => act({
      url: `${FINANCES}/labels/${label.id}`, method: 'PATCH', record: label, body: { is_archived: !label.is_archived }, done: changed,
      message: label.is_archived ? 'Label is in use again.' : 'Label archived.'
    }));
    on('delete', async (label) => {
      const uses = await apiFetch(`${FINANCES}/labels/${label.id}/uses`).catch(() => null);
      const text = uses && used(uses);
      if (text) {
        act({
          url: `${FINANCES}/labels/${label.id}`, method: 'PATCH', record: label, body: { is_archived: true }, message: 'Label archived.', done: changed,
          confirm: { title: `"${label.name}" is in use`, message: `It is used by ${text}, so it cannot be deleted. Archive it instead: they keep it, and it is not offered for new entries.`, confirmLabel: 'Archive Label' }
        });
        return;
      }
      act({
        url: `${FINANCES}/labels/${label.id}`, method: 'DELETE', record: label, message: 'Label deleted.', done: changed,
        confirm: { title: `Delete "${label.name}"?`, message: 'Nothing uses it.', confirmLabel: 'Delete Label', danger: true }
      });
    });
  }
  load();
}
