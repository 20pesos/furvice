import { apiFetch, esc, formatPhp } from './api.js';
import { act } from './forms.js';
import { icon } from './icons.js';
import { openLayer, showLayerError } from './layers.js';
import { FINANCES, categoryIcon, categoryName } from './money.js';

/** The owner's templates: use one, or edit, copy, reorder and delete them. */
export async function openTemplates({ onUse, onEdit }) {
  const layer = openLayer({ title: 'Templates', body: '<p class="muted">Loading...</p>' });
  let templates = [];

  async function load() {
    try {
      ({ templates } = await apiFetch(`${FINANCES}/templates`));
    } catch (err) {
      showLayerError(layer, err.message);
      return;
    }
    if (!layer.isOpen) return;
    layer.body.innerHTML = templates.length === 0
      ? '<p class="muted">No templates yet. Fill in an entry you record often, then choose Save as Template under its details.</p>'
      : `<ul class="ruled-list">${templates.map((t, i) => `
          <li class="template-row">
            <button type="button" class="pick-row" data-use="${i}">${categoryIcon(t.entry.category)}
              <span class="pick-name">${esc(t.name)}
                <small class="tabular">${esc(categoryName(t.entry.category))}${t.entry.amount_php ? `, ${esc(formatPhp(t.entry.amount_php))}` : ', amount asked each time'}</small>
                ${t.problem ? `<small class="negative">Needs a correction: ${esc(t.problem.message)}</small>` : ''}</span></button>
            <details class="row-menu"><summary aria-label="More for ${esc(t.name)}">Manage</summary>
              <span class="tx-actions">
                <button type="button" class="btn btn-quiet btn-sm" data-edit="${i}">Edit</button>
                <button type="button" class="btn btn-quiet btn-sm" data-copy="${i}">Duplicate</button>
                <button type="button" class="icon-btn" data-up="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Move ${esc(t.name)} up">${icon('up')}</button>
                <button type="button" class="icon-btn" data-down="${i}" ${i === templates.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(t.name)} down">${icon('down')}</button>
                <button type="button" class="btn btn-danger btn-sm" data-delete="${i}">Delete</button>
              </span></details>
          </li>`).join('')}</ul>`;
    const on = (name, handler) => layer.body.querySelectorAll(`[data-${name}]`).forEach((btn) => btn.addEventListener('click', () => handler(Number(btn.getAttribute(`data-${name}`)))));
    const move = (i, by) => {
      const ids = templates.map((t) => t.id);
      ids.splice(i + by, 0, ...ids.splice(i, 1));
      act({ url: `${FINANCES}/templates/order`, body: { ids }, done: load });
    };
    on('use', (i) => {
      layer.close();
      onUse(templates[i]);
    });
    on('edit', (i) => {
      layer.close();
      onEdit(templates[i]);
    });
    on('copy', (i) => act({ url: `${FINANCES}/templates/${templates[i].id}/duplicate`, message: (r) => `Copied as "${r.name}".`, done: load }));
    on('up', (i) => move(i, -1));
    on('down', (i) => move(i, 1));
    on('delete', (i) => act({
      url: `${FINANCES}/templates/${templates[i].id}`, method: 'DELETE', record: templates[i], message: 'Template deleted.', done: load,
      confirm: { title: `Delete "${templates[i].name}"?`, message: 'Entries made from it stay as they are.', confirmLabel: 'Delete Template', danger: true }
    }));
  }
  await load();
}
