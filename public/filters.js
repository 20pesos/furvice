import { apiFetch, esc, formatDate } from './api.js';
import { act, bindChips, chipField, field, openForm, readChips, selectField } from './forms.js';
import { icon } from './icons.js';
import { openLayer, showLayerError, toast } from './layers.js';

// Filters for the Transaction History, Cats and Reservations. They live in the address, so Back, a reload and a
// bookmark all show the same list. Search text stays out of it: it may hold a buyer's name.
//
// A screen describes its filters as { key, label, options: [[value, text]], many, dates, plain }.

export const PRESETS = [
  ['all', 'All Dates'], ['today', 'Today'], ['last7', 'Last 7 Days'], ['last30', 'Last 30 Days'], ['week', 'This Week'],
  ['month', 'This Month'], ['year', 'This Year'], ['custom', 'Choose Dates']
];

const SORT_KEYS = ['sort', 'dir'];

/** What the address asks for: { filters: { key: 'a,b' }, sort: { by, dir } } */
export function readAddress(keys, defaultSort) {
  const query = new URLSearchParams(window.location.search);
  const filters = {};
  for (const key of keys) if (query.get(key)) filters[key] = query.get(key);
  return { filters, sort: { by: query.get('sort') || defaultSort, dir: query.get('dir') === 'asc' ? 'asc' : 'desc' } };
}

export function filterQuery(filters, sort = null, defaultSort = '') {
  const query = new URLSearchParams(filters);
  if (sort && (sort.by !== defaultSort || sort.dir !== 'desc')) {
    query.set('sort', sort.by);
    query.set('dir', sort.dir);
  }
  return query.toString().replaceAll('%2C', ',');
}
export const withQuery = (path, query) => (query ? `${path}?${query}` : path);

/** Shows other filters without adding a step to the browser history. */
export function putInAddress(query) {
  window.history.replaceState(window.history.state, '', withQuery(window.location.pathname, query));
}

const listOf = (value) => (value ? String(value).split(',') : []);

function describeDates(filters) {
  if (!filters.preset || filters.preset === 'all') return filters.from || filters.to ? describeDates({ ...filters, preset: 'custom' }) : '';
  if (filters.preset !== 'custom') return PRESETS.find(([key]) => key === filters.preset)?.[1] || filters.preset;
  if (filters.from && filters.to) return `${formatDate(filters.from)} to ${formatDate(filters.to)}`;
  return filters.from ? `From ${formatDate(filters.from)}` : filters.to ? `Until ${formatDate(filters.to)}` : '';
}

/** One removable chip for each filter in use, and Reset. `rest` are extra chips such as the search text. */
export function renderActiveFilters(spec, filters, rest = '') {
  const chips = spec.map((s) => {
    const text = s.dates ? describeDates(filters)
      : listOf(filters[s.key]).map((v) => s.options.find(([value]) => String(value) === v)?.[1] || 'Deleted').join(' or ');
    return text ? `<button type="button" class="filter-chip" data-remove-filter="${s.key}" aria-label="Remove filter ${esc(s.label)}: ${esc(text)}"><span>${esc(s.label)}: ${esc(text)}</span>${icon('close')}</button>` : '';
  }).join('') + rest;
  return chips ? `<div class="active-filters">${chips}<button type="button" class="text-link" data-reset-filters>Reset</button></div>` : '';
}

export function withoutFilter(filters, key) {
  const { [key]: _gone, ...left } = filters;
  if (key === 'preset') {
    delete left.from;
    delete left.to;
  }
  return left;
}

const customDates = (form, show) => { form.querySelector('[data-custom-dates]').hidden = !show; };

/** All filters of a screen in one sheet. Nothing changes until Show Results. */
export function openFilters({ title, spec, filters, onApply }) {
  openForm({
    title,
    submitLabel: 'Show Results',
    className: 'layer-sheet',
    fields: spec.map((s) => (s.dates ? `
      ${selectField('preset', 'Dates', PRESETS, filters.preset || (filters.from || filters.to ? 'custom' : 'all'))}
      <div class="form-grid" data-custom-dates>${field('from', 'From', 'type="date"', filters.from)}${field('to', 'To', 'type="date"', filters.to)}</div>`
      : s.many ? chipField(s.key, s.label, s.options.map(([value, label]) => ({ value: String(value), label })), listOf(filters[s.key]), s.hint)
        : selectField(s.key, s.label, [['', s.any || 'Any'], ...s.options], filters[s.key] || ''))).join(''),
    onReady: (form) => {
      spec.filter((s) => s.many).forEach((s) => bindChips(form, s.key, { multiple: true }));
      const preset = form.querySelector('[name="preset"]');
      if (!preset) return;
      preset.addEventListener('change', () => customDates(form, preset.value === 'custom'));
      customDates(form, preset.value === 'custom');
    },
    onSubmit: async (data, { form }) => {
      const next = {};
      for (const s of spec) {
        if (s.dates) {
          const preset = data.get('preset');
          const [from, to] = [data.get('from'), data.get('to')];
          if (preset === 'custom' && from && to && from > to) throw Object.assign(new Error('The first date is after the last one.'), { fields: { from: 'Choose an earlier date.' } });
          if (preset === 'custom' && !from && !to) continue;
          if (preset !== 'all') next.preset = preset;
          if (preset === 'custom' && from) next.from = from;
          if (preset === 'custom' && to) next.to = to;
        } else {
          const value = s.many ? readChips(form, s.key).join(',') : data.get(s.key);
          if (value) next[s.key] = value;
        }
      }
      onApply(next);
    }
  });
}

// ---------- Saved views ----------

const toAddress = (filters) => Object.fromEntries(Object.entries(filters).map(([key, value]) => [key, Array.isArray(value) ? value.join(',') : value === true ? '1' : value === false ? '0' : String(value)]));

/** Lets the owner keep the current filters and order under a name, and open them again. */
export function openSavedViews({ screen, filters, sort, onOpen }) {
  const layer = openLayer({ title: 'Saved Views' });

  const nameForm = (view, body, submitLabel, done) => openForm({
    title: view ? 'Rename View' : 'Save This View',
    submitLabel,
    record: view,
    fields: `${field('name', 'Name', 'type="text" required maxlength="80"', view?.name)}
      ${view ? '' : '<p class="muted">Keeps the filters and the order, not the search text.</p>'}`,
    onSubmit: async (data, { save }) => {
      await save(`/api/owner/views${view ? `/${view.id}` : ''}`, { method: view ? 'PATCH' : 'POST', body: { ...body, name: data.get('name').trim() } });
      done();
      return 'View saved.';
    }
  });

  async function load() {
    let views;
    try {
      ({ views } = await apiFetch(`/api/owner/views?screen=${screen}`));
    } catch (err) {
      showLayerError(layer, err.message);
      return;
    }
    if (!layer.isOpen) return;
    layer.body.innerHTML = `
      ${views.length === 0 ? '<p class="muted">No saved views yet.</p>' : `
        <ul class="ruled-list">${views.map((v) => `
          <li class="template-row">
            <button type="button" class="pick-row" data-open="${v.id}" ${v.problem ? 'disabled' : ''}><span class="pick-name">${esc(v.name)}${v.problem ? `<small class="negative">${esc(v.problem)}</small>` : ''}</span></button>
            <details class="row-menu"><summary aria-label="More for ${esc(v.name)}">Manage</summary>
              <span class="tx-actions">
                <button type="button" class="btn btn-quiet btn-sm" data-rename="${v.id}">Rename</button>
                <button type="button" class="btn btn-quiet btn-sm" data-replace="${v.id}">Use the Current Filters</button>
                <button type="button" class="btn btn-danger btn-sm" data-delete="${v.id}">Delete</button>
              </span></details>
          </li>`).join('')}</ul>`}
      <div class="layer-buttons"><button type="button" class="btn btn-outline" data-save-view>Save This View</button></div>`;
    const on = (name, handler) => layer.body.querySelectorAll(`[data-${name}]`).forEach((b) => b.addEventListener('click', () => handler(views.find((v) => v.id === Number(b.getAttribute(`data-${name}`))))));
    on('open', (view) => {
      layer.close();
      onOpen({ filters: toAddress(view.filters), sort: view.sort });
      toast(`Showing "${view.name}".`);
    });
    on('save-view', () => nameForm(null, { screen, filters, sort }, 'Save View', load));
    on('rename', (view) => nameForm(view, {}, 'Rename', load));
    on('replace', (view) => act({ url: `/api/owner/views/${view.id}`, method: 'PATCH', record: view, body: { filters, sort }, message: `"${view.name}" now shows the current filters.`, done: load }));
    on('delete', (view) => act({
      url: `/api/owner/views/${view.id}`, method: 'DELETE', record: view, message: 'View deleted.', done: load,
      confirm: { title: `Delete "${view.name}"?`, message: 'Only the view is deleted. The records it showed stay.', confirmLabel: 'Delete View', danger: true }
    }));
  }
  load();
}

// ---------- The tools above a list ----------

/**
 * Search, filters, order and saved views for a list that is already loaded in full.
 * `kept` holds the search text while moving between pages. Returns what the owner chose.
 */
export function listTools({ box, screen, title, spec, sorts, kept, placeholder, extra = '', onChange }) {
  const [defaultSort, defaultDir] = sorts[0][0].split(':');
  const query = new URLSearchParams(window.location.search);
  const tools = { ...readAddress(spec.map((s) => s.key), defaultSort), q: () => (kept.q || '').trim().toLowerCase() };
  if (!query.get('dir')) tools.sort.dir = defaultDir;

  // The order is chosen in the same sheet as the filters
  const full = [...spec, { key: 'order', label: 'Order', any: sorts[0][1], options: sorts.slice(1) }];
  const withOrder = () => {
    const order = `${tools.sort.by}:${tools.sort.dir}`;
    return order === sorts[0][0] ? tools.filters : { ...tools.filters, order };
  };
  const applyAll = ({ order, ...filters }) => {
    const [by, dir] = (order || sorts[0][0]).split(':');
    tools.set({ filters, sort: { by, dir } });
  };

  box.innerHTML = `
    <div class="list-tools">
      <label class="search-box">${icon('search')}<input type="search" aria-label="${esc(placeholder)}" placeholder="${esc(placeholder)}" data-search value="${esc(kept.q || '')}" /></label>
      <button type="button" class="btn btn-outline" data-filters>${icon('filter')} Filters</button>
      <button type="button" class="btn btn-quiet btn-sm" data-views>Saved Views</button>
      ${extra}
    </div>
    <div data-active></div>`;
  const $ = (selector) => box.querySelector(selector);

  tools.set = ({ filters = tools.filters, sort = tools.sort } = {}) => {
    Object.assign(tools, { filters, sort });
    const params = new URLSearchParams(filterQuery(filters));
    if (`${sort.by}:${sort.dir}` !== sorts[0][0]) {
      params.set('sort', sort.by);
      params.set('dir', sort.dir);
    }
    putInAddress(params.toString().replaceAll('%2C', ','));
    draw();
    onChange();
  };
  tools.reset = () => {
    kept.q = '';
    $('[data-search]').value = '';
    tools.set({ filters: {}, sort: { by: defaultSort, dir: defaultDir } });
    $('[data-filters]').focus();
  };
  tools.isFiltered = () => Boolean(tools.q()) || Object.keys(tools.filters).length > 0;

  function draw() {
    $('[data-active]').innerHTML = renderActiveFilters(full, withOrder());
    const count = Object.keys(withOrder()).length;
    $('[data-filters]').innerHTML = `${icon('filter')} Filters${count > 0 ? ` (${count})` : ''}`;
    box.querySelectorAll('[data-remove-filter]').forEach((b) => b.addEventListener('click', () => {
      applyAll(withoutFilter(withOrder(), b.dataset.removeFilter));
      $('[data-filters]').focus();
    }));
    $('[data-reset-filters]')?.addEventListener('click', tools.reset);
  }

  let timer = null;
  $('[data-search]').addEventListener('input', (e) => {
    kept.q = e.target.value;
    clearTimeout(timer);
    timer = setTimeout(onChange, 180);
  });
  $('[data-filters]').addEventListener('click', () => openFilters({ title, spec: full, filters: withOrder(), onApply: applyAll }));
  $('[data-views]').addEventListener('click', () => openSavedViews({ screen, filters: tools.filters, sort: tools.sort, onOpen: (view) => tools.set(view) }));
  draw();
  return tools;
}
