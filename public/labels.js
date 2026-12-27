import { apiFetch, esc } from './api.js';
import { icon } from './icons.js';
import { openLayer, showLayerError } from './layers.js';
import { FINANCES, act, openForm } from './money.js';

export function renderLabel(label) {
  return `<span class="label-tag"><span class="color-key" style="background:${esc(label.color)}"></span>${esc(label.name)}</span>`;
}

/** Add, rename, recolor and delete labels. `onChanged` runs after every change. */
export function openLabels({ onChanged }) {
  const layer = openLayer({ title: 'Labels' });

  function edit(label, colors) {
    openForm({
      title: label ? 'Edit Label' : 'New Label',
      fields: `
        <div class="field">
          <label for="label-name">Name</label>
          <input type="text" id="label-name" name="name" required maxlength="80" value="${esc(label?.name)}" />
        </div>
        <fieldset class="field">
          <legend>Color</legend>
          <div class="color-choices">
            ${colors.map((c, i) => `
              <label><input type="radio" name="color" value="${c}" ${c === (label?.color || colors[0]) ? 'checked' : ''} />
                <span style="background:${c}"></span><span class="visually-hidden">Color ${i + 1}</span></label>`).join('')}
          </div>
        </fieldset>`,
      onSubmit: async (data) => {
        await apiFetch(`${FINANCES}/labels${label ? `/${label.id}` : ''}`, {
          method: label ? 'PATCH' : 'POST',
          body: { name: data.get('name'), color: data.get('color') }
        });
        changed();
      }
    });
  }
  const changed = () => {
    load();
    onChanged();
  };

  async function load() {
    try {
      const { labels, colors } = await apiFetch(`${FINANCES}/labels`);
      layer.body.innerHTML = `
        ${labels.length === 0 ? '<p class="muted">Labels sort entries in your own way, across categories. An event or a supplier works well.</p>' : `
          <ul class="ruled-list">
            ${labels.map((l) => `
              <li class="ruled-row">
                ${renderLabel(l)}
                <span class="tx-actions">
                  <button type="button" class="btn btn-quiet btn-sm" data-edit="${l.id}">Edit</button>
                  <button type="button" class="icon-btn icon-btn-danger" data-delete="${l.id}" aria-label="Delete ${esc(l.name)}">${icon('close')}</button>
                </span>
              </li>`).join('')}
          </ul>`}
        <div class="layer-buttons"><button type="button" class="btn btn-outline" data-new>New Label</button></div>`;
      const of = (id) => labels.find((l) => l.id === Number(id));
      layer.body.querySelector('[data-new]').addEventListener('click', () => edit(null, colors));
      layer.body.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => edit(of(b.dataset.edit), colors)));
      layer.body.querySelectorAll('[data-delete]').forEach((b) => b.addEventListener('click', () => act({
        url: `/labels/${b.dataset.delete}`,
        method: 'DELETE',
        confirm: { title: `Delete "${of(b.dataset.delete).name}"?`, message: 'It is removed from every entry that has it. The entries stay.', confirmLabel: 'Delete Label', danger: true },
        done: changed
      })));
    } catch (err) {
      showLayerError(layer, err.message);
    }
  }
  load();
}
