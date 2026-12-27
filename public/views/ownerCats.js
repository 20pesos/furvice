import { apiFetch, esc, formatPhp, getFlag, getSavedViewMode, plural, renderPhotoBox, renderSwitch, renderThumb, renderViewToggleHtml, saveFlag, saveViewMode } from '../api.js';
import { archiveCats, bindCatActions, openCatProfile, renderRecordButtons } from '../catActions.js';
import { PRESETS, listTools } from '../filters.js';
import { act, bindChips, renderChips } from '../forms.js';
import { openCatPicker, openGroupEditor } from '../groupEditor.js';
import { icon } from '../icons.js';
import { openLayer, redraw, showLayerError, toast } from '../layers.js';
import { categoryName, signedMoney } from '../money.js';
import { moreMenu } from './finances/page.js';

const PHOTO_KEY = 'furvice_cats_photo';
const VIEW_KEY = 'furvice_view_cats';
const SORTS = [['newest:desc', 'Newest First'], ['name:asc', 'Name'], ['age:asc', 'Youngest First'], ['age:desc', 'Oldest First']];
const COMPARE = {
  newest: (a, b) => a.id - b.id,
  name: (a, b) => a.name.localeCompare(b.name),
  age: (a, b) => a.age_days - b.age_days
};
const catUrl = (id) => `/owner/cats/${id}`;

/** What the cats that are in a group now have cost and earned together, each saved share counted once. */
function openGroupCosts(group) {
  const layer = openLayer({
    title: `Costs of ${group.group_name}`,
    body: `<div class="chip-group">${renderChips('preset', PRESETS.filter(([key]) => ['all', 'month', 'last30', 'year'].includes(key)).map(([value, label]) => ({ value, label })), ['all'])}</div><div data-costs></div>`
  });
  let latest = 0;
  async function load(preset) {
    const mine = ++latest;
    let g;
    try {
      g = await apiFetch(`/api/owner/groups/${group.id}/costs?preset=${preset}`);
    } catch (err) {
      showLayerError(layer, err.message);
      return;
    }
    if (mine !== latest || !layer.isOpen) return;
    const list = (rows) => `<ul class="ruled-list">${rows.map(([name, total]) => `<li class="ruled-row"><span class="ruled-main">${name}</span><span class="tabular">${esc(formatPhp(total))}</span></li>`).join('')}</ul>`;
    layer.body.querySelector('[data-costs]').innerHTML = `
      <dl class="info-list"><div><dt>Expenses</dt><dd class="tabular">${esc(formatPhp(g.spent_php))}</dd></div>
        <div><dt>Reservation income</dt><dd class="tabular">${esc(formatPhp(g.income_php))}</dd></div>
        ${g.refunded_php > 0 ? `<div><dt>Refunded</dt><dd class="tabular">${esc(formatPhp(g.refunded_php))}</dd></div>` : ''}
        <div><dt>Cash margin</dt><dd class="tabular">${signedMoney(g.cash_margin_php)}</dd></div></dl>
      ${g.by_cat.length === 0 ? '<p class="empty-note">Nothing was recorded for these cats in this period.</p>' : `
        <h3>By Cat</h3>${list(g.by_cat.map((c) => [esc(c.name), c.total_php]))}
        <h3>By Category</h3>${list(g.by_category.map((c) => [esc(categoryName(c.category)), c.total_php]))}`}
      <details class="about"><summary>About these figures</summary><p>Counts the ${plural(g.cat_ids.length, 'cat')} in this group now, by the shares saved with each entry. Unassigned costs and cats that left are not included.</p></details>`;
  }
  bindChips(layer.body, 'preset', { onChange: ([preset]) => load(preset) });
  load('all');
}

export async function renderOwnerCats({ root, state, isStale }) {
  const kept = (state.screens.cats ||= { q: '' });
  let viewMode = getSavedViewMode(VIEW_KEY);
  let showPhoto = getFlag(PHOTO_KEY);
  let cats = [];
  let groups = [];
  const selected = new Set();
  let selecting = false;

  const fetchAll = async () => {
    const [catsRes, groupsRes] = await Promise.all([apiFetch('/api/owner/cats'), apiFetch('/api/owner/groups')]);
    ({ cats } = catsRes);
    ({ groups } = groupsRes);
  };
  await fetchAll();
  if (isStale()) return;

  root.innerHTML = `
    <div class="container cats-page">
      <header class="page-head"><h1>Cats</h1>
        <button type="button" class="btn btn-primary" data-new-cat data-for="cats">${icon('plus')} New Cat</button>
        <button type="button" class="btn btn-primary" id="new-group" data-for="groups">${icon('plus')} New Group</button></header>
      <div class="segments" role="group" aria-label="Show"><button type="button" data-tab="cats">${icon('cat')} Cats</button><button type="button" data-tab="groups">${icon('cats')} Groups and Litters</button></div>
      <section data-for="groups" aria-label="Groups and Litters">
        <div class="group-columns" id="groups"></div>
      </section>
      <section data-for="cats" aria-label="Cats">
        <div id="cats-tools"></div>
        <div class="toolbar" id="cats-toolbar"></div>
        <div id="cats-results"></div>
      </section>
    </div>
  `;
  const groupsBox = document.getElementById('groups');
  const toolbar = document.getElementById('cats-toolbar');
  const results = document.getElementById('cats-results');
  const tools = listTools({
    box: document.getElementById('cats-tools'), screen: 'cats', title: 'Cat Filters', placeholder: 'Name, breed or color', kept, sorts: SORTS, onChange: () => renderCats(),
    spec: [
      { key: 'status', label: 'Status', many: true, options: ['Available', 'Reserved', 'Rehomed', 'Adult'].map((s) => [s, s]) },
      ...(groups.length > 0 ? [{ key: 'group', label: 'Group', many: true, options: groups.map((g) => [g.id, g.group_name]) }] : []),
      { key: 'sex', label: 'Sex', options: [['Male', 'Male'], ['Female', 'Female']] },
      { key: 'ready', label: 'Old Enough to Go Home', options: [['1', 'Yes'], ['0', 'No']] },
      { key: 'shared', label: 'Shared Card', options: [['1', 'Shared'], ['0', 'Not Shared']] },
      { key: 'archived', label: 'Archived', any: 'Leave Out', options: [['archived', 'Archived Only'], ['all', 'Show With the Others']] }
    ]
  });

  // ---------- Groups ----------

  function groupCard(g) {
    const card = document.createElement('article');
    card.className = 'group-card';
    card.innerHTML = `
      <button type="button" class="icon-btn group-edit" aria-label="Edit ${esc(g.group_name)}" title="Edit group">${icon('pencil')}</button>
      <h2>${esc(g.group_name)}</h2>
      ${g.notes ? `<p class="muted">${esc(g.notes)}</p>` : ''}
      ${g.cats.length === 0 ? '<p class="muted">No cats yet.</p>' : `
        <ul class="group-members">
          ${g.cats.map((c) => `<li>${renderThumb(c)}<a href="${catUrl(c.id)}" data-link="${catUrl(c.id)}">${esc(c.name)}</a>${c.is_archived ? '<span class="muted">archived</span>' : ''}</li>`).join('')}
        </ul>`}
      <span class="tx-actions">
        <button type="button" class="btn btn-quiet btn-sm group-add" aria-label="Add Cat to ${esc(g.group_name)}">${icon('plus')} Add Cat</button>
        <button type="button" class="btn btn-quiet btn-sm group-costs" aria-label="Costs of ${esc(g.group_name)}">Costs</button>
      </span>
    `;
    card.querySelector('.group-edit').addEventListener('click', () => openGroupEditor({ group: g, cats: cats.filter((c) => !c.is_archived), onSaved: () => {}, onDeleted: load, reload: load }));
    card.querySelector('.group-add').addEventListener('click', () => addToGroup(g));
    card.querySelector('.group-costs').addEventListener('click', () => openGroupCosts(g));
    return card;
  }

  function addToGroup(g) {
    const memberIds = g.cats.map((c) => c.id);
    const picker = openCatPicker({
      title: `Add to ${g.group_name}`,
      cats: cats.filter((c) => !c.is_archived && !memberIds.includes(c.id)),
      emptyText: cats.length === 0 ? 'You have no cats yet.' : 'All of your cats are already in this group.',
      extra: '<button type="button" class="btn btn-primary" data-new-cat>New Cat / Kitten</button>',
      onPick: (cat) => act({ url: `/api/owner/groups/${g.id}`, method: 'PATCH', record: g, body: { cat_ids: [...memberIds, cat.id] }, message: `${cat.name} added to ${g.group_name}.`, done: load })
    });
    picker.body.querySelector('[data-new-cat]').addEventListener('click', () => {
      picker.close();
      openCatProfile({ cats, groups, groupIds: [g.id], onSaved: load });
    });
  }

  // Each card goes under whichever column is shorter at that point
  function renderGroups() {
    if (groups.length === 0) {
      groupsBox.innerHTML = '<p class="empty-note">No groups yet. A litter is a good first one.</p>';
      return;
    }
    groupsBox.innerHTML = '<div class="group-column"></div><div class="group-column"></div>';
    const [left, right] = groupsBox.children;
    for (const g of groups) {
      const target = right.offsetHeight < left.offsetHeight ? right : left;
      target.append(groupCard(g));
    }
  }

  // ---------- Cats ----------

  function matching() {
    const f = tools.filters;
    const statuses = f.status?.split(',');
    const inGroups = f.group?.split(',').map(Number);
    const q = tools.q();
    return cats.filter((c) => (f.archived === 'all' || Boolean(c.is_archived) === (f.archived === 'archived'))
      && (!statuses || statuses.includes(c.status))
      && (!inGroups || inGroups.some((g) => c.group_ids.includes(g)))
      && (!f.sex || c.sex === f.sex)
      && (!f.ready || c.release_ready === (f.ready === '1'))
      && (!f.shared || Boolean(c.share_enabled) === (f.shared === '1'))
      && (!q || [c.name, c.breed_name, c.color].some((v) => v.toLowerCase().includes(q))))
      .sort((a, b) => (tools.sort.dir === 'asc' ? 1 : -1) * COMPARE[tools.sort.by](a, b) || b.id - a.id);
  }

  function renderCat(c) {
    const buttons = `
      <button type="button" class="btn btn-outline btn-sm" data-act="edit" data-id="${c.id}" aria-label="Edit ${esc(c.name)}">Edit</button>
      ${moreMenu(esc(c.name), `
        ${c.is_archived ? '' : `<button type="button" class="btn btn-quiet btn-sm" data-act="share" data-id="${c.id}">Share Card</button>`}
        ${renderRecordButtons(c)}`)}
    `;
    const check = !selecting ? '' : `<label class="tap"><input type="checkbox" data-select="${c.id}" aria-label="Select ${esc(c.name)}" ${selected.has(c.id) ? 'checked' : ''} /></label>`;
    const facts = `
      <a class="record-name" href="${catUrl(c.id)}" data-link="${catUrl(c.id)}">${esc(c.name)}</a>
      <span class="muted tabular">${esc(c.age_label)}</span>
      <span class="status-label status-${c.status.toLowerCase()}">${esc(c.status)}</span>
      ${c.is_archived ? '<span class="status-word">Archived</span>' : ''}
    `;
    return viewMode === 'grid'
      ? `<article class="record-tile">${showPhoto ? renderPhotoBox(c) : ''}<div class="record-facts">${check}${facts}</div><div class="record-buttons">${buttons}</div></article>`
      : `<article class="record-row">${check}${showPhoto ? renderThumb(c) : ''}<div class="record-facts">${facts}</div><div class="record-buttons">${buttons}</div></article>`;
  }

  function renderCats() {
    const shown = matching();
    // Only cats that are on screen can be selected, so nothing hidden gets archived
    for (const id of [...selected]) if (!shown.some((c) => c.id === id)) selected.delete(id);

    redraw(toolbar, `
      <span class="toolbar-status muted" role="status">${plural(shown.length, 'cat')}</span>
      ${selecting ? `<label class="check-label"><input type="checkbox" id="select-all" ${shown.length === 0 ? 'disabled' : ''} /> Select all</label>
        <button type="button" class="btn btn-outline btn-sm" id="archive-selected"></button>` : ''}
      ${cats.length === 0 ? '' : `<button type="button" class="btn btn-quiet btn-sm" id="select-mode">${selecting ? 'Done' : 'Select'}</button>`}
      <span class="toolbar-end">${renderSwitch('show-photo', 'Show Photo', showPhoto)}${renderViewToggleHtml(viewMode)}</span>`);
    results.className = viewMode === 'grid' ? 'record-tiles' : 'record-rows';
    redraw(results, shown.map(renderCat).join('') || (cats.length === 0
      ? '<div class="empty-note"><p>No cats yet.</p><button type="button" class="btn btn-primary" data-new-cat>Add Your First Cat</button></div>'
      : '<div class="empty-note"><p>No cats match these filters.</p><button type="button" class="btn btn-outline" data-reset>Reset Filters</button></div>'));
    results.querySelector('[data-new-cat]')?.addEventListener('click', newCat);
    results.querySelector('[data-reset]')?.addEventListener('click', tools.reset);

    document.getElementById('select-mode')?.addEventListener('click', () => {
      selecting = !selecting;
      selected.clear();
      renderCats();
      document.getElementById('select-mode').focus();
    });
    if (selecting) bindSelection(shown);
    document.getElementById('show-photo').addEventListener('click', () => {
      showPhoto = !showPhoto;
      saveFlag(PHOTO_KEY, showPhoto);
      renderCats();
    });
    toolbar.querySelectorAll('[data-view-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        viewMode = btn.dataset.viewMode;
        saveViewMode(viewMode, VIEW_KEY);
        renderCats();
      });
    });
    bindCatActions(results, { cats, groups, reload: load });
  }

  function bindSelection(shown) {
    const selectAll = document.getElementById('select-all');
    const archiveBtn = document.getElementById('archive-selected');
    const updateSelection = () => {
      selectAll.checked = shown.length > 0 && selected.size === shown.length;
      selectAll.indeterminate = selected.size > 0 && selected.size < shown.length;
      archiveBtn.hidden = selected.size === 0;
      archiveBtn.textContent = `Archive Selected (${selected.size})`;
    };
    updateSelection();
    results.querySelectorAll('[data-select]').forEach((box) => {
      box.addEventListener('change', () => {
        if (box.checked) selected.add(Number(box.dataset.select));
        else selected.delete(Number(box.dataset.select));
        updateSelection();
      });
    });
    selectAll.addEventListener('change', () => {
      selected.clear();
      if (selectAll.checked) shown.forEach((c) => selected.add(c.id));
      results.querySelectorAll('[data-select]').forEach((box) => { box.checked = selectAll.checked; });
      updateSelection();
    });
    archiveBtn.addEventListener('click', () => archiveCats(cats.filter((c) => selected.has(c.id) && !c.is_archived), () => {
      selected.clear();
      selecting = false;
      load();
    }));
  }

  async function load() {
    try {
      await fetchAll();
    } catch (err) {
      toast(err.message, true);
      return;
    }
    if (isStale()) return;
    renderGroups();
    renderCats();
  }
  const newCat = () => openCatProfile({ cats, groups, onSaved: load });

  root.querySelector('[data-new-cat]').addEventListener('click', newCat);
  document.getElementById('new-group').addEventListener('click', () => openGroupEditor({ cats: cats.filter((c) => !c.is_archived), onSaved: load }));
  function showTab(tab) {
    kept.tab = tab;
    root.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tab === tab)));
    root.querySelectorAll('[data-for]').forEach((el) => { el.hidden = el.dataset.for !== tab; });
    if (tab === 'groups') renderGroups(); // the columns are balanced by height, so they must be on screen
  }
  root.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  renderCats();
  showTab(window.location.search ? 'cats' : kept.tab || 'cats');
}
