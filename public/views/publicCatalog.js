import { apiFetch, esc, formatDate, getFlag, getSavedViewMode, renderPhotoBox, renderSwitch, renderViewToggleHtml, saveFlag, saveViewMode } from '../api.js';
import { bindCatActions, renderRecordButtons } from '../catActions.js';
import { describeFilter, matchesFilter, toggleFilterPanel } from '../filterPanel.js';
import { icon } from '../icons.js';
import { moreMenu } from './finances/page.js';

const STATUS_ORDER = ['Available', 'Reserved', 'Rehomed', 'Adult'];
const INFO_KEY = 'furvice_catalog_info';
const VIEW_KEY = 'furvice_view_catalog';

/** Filter button, switches and the list/grid choice. Stays in reach at the top while scrolling. */
export function renderToolbar({ filter, count, switchHtml, viewMode, extra = '' }) {
  return `
    <button type="button" class="btn btn-outline btn-sm" data-filter aria-expanded="${document.querySelector('.filter-panel') ? 'true' : 'false'}">${icon('filter')} Filter</button>
    <span class="toolbar-status muted">${count === 1 ? '1 cat' : `${count} cats`}, ${esc(describeFilter(filter))}</span>
    ${extra}
    <span class="toolbar-end">${switchHtml}${renderViewToggleHtml(viewMode)}</span>
  `;
}

export function breedsOf(cats) {
  const names = new Map(cats.filter((c) => c.breed_name).map((c) => [c.breed_name.toLowerCase(), c.breed_name]));
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

export async function renderPublicCatalog({ root, isStale }) {
  const params = new URLSearchParams(window.location.search);
  const filter = { status: params.get('status') || 'active', breed: params.get('breed') || 'all', q: params.get('q') || '' };
  let viewMode = getSavedViewMode(VIEW_KEY);
  let showInfo = getFlag(INFO_KEY);
  let cats = [];
  let groups = [];

  root.innerHTML = `
    <div class="container catalog-page">
      <h1>Catalog</h1>
      <div class="toolbar" id="catalog-toolbar"></div>
      <div id="catalog-results"></div>
    </div>
  `;
  const toolbar = document.getElementById('catalog-toolbar');
  const results = document.getElementById('catalog-results');

  function renderInfo(c) {
    const papers = [c.registration_papers, c.release_ready ? 'Old enough to go home' : 'Too young to go home'].filter(Boolean).join('. ');
    const rows = [
      ['Color &amp; Sex', [c.color, c.sex].filter(Boolean).join(', ')],
      ['Age &amp; Birth Date', `${c.age_label}, born ${formatDate(c.birth_date)}`],
      ['Vaccination &amp; Deworming', [c.vaccination_summary, c.deworming_summary].filter(Boolean).join('. ')],
      ['Diet', c.diet],
      ['Parents', `${c.mother_label} × ${c.father_label}`],
      ['Papers &amp; Release', papers]
    ];
    return `
      <dl class="info-list">
        ${rows.map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value || 'Unknown')}</dd></div>`).join('')}
      </dl>`;
  }

  function renderCat(c) {
    const tag = viewMode === 'grid' ? 'tile' : 'row';
    return `
      <article class="cat-${tag}">
        ${renderPhotoBox(c)}
        <div class="cat-body">
          <div class="cat-facts">
            <span class="status-label status-${c.status.toLowerCase()}">${esc(c.status)}</span>
            <span>${esc(c.breed_name || 'Breed unknown')}</span>
            <span class="tabular">${esc(c.age_label)}</span>
          </div>
          <h2><a href="/owner/cats/${c.id}" data-link="/owner/cats/${c.id}">${esc(c.name)}</a></h2>
          ${c.personality ? `<p class="muted">${esc(c.personality)}</p>` : ''}
          ${showInfo ? renderInfo(c) : ''}
          <div class="cat-buttons">
            <button type="button" class="btn btn-primary btn-sm" data-act="share" data-id="${c.id}">Share Card</button>
            <button type="button" class="btn btn-outline btn-sm" data-act="edit" data-id="${c.id}">Edit Profile</button>
            ${moreMenu(esc(c.name), renderRecordButtons(c))}
          </div>
        </div>
      </article>
    `;
  }

  function render() {
    const shown = cats.filter((c) => matchesFilter(c, filter));
    toolbar.innerHTML = renderToolbar({ filter, count: shown.length, viewMode, switchHtml: renderSwitch('show-info', 'Show Information', showInfo) });
    results.className = viewMode === 'grid' ? 'cat-tiles' : 'cat-rows';
    results.innerHTML = shown.map(renderCat).join('')
      || `<p class="empty-note">${cats.length === 0 ? 'You have no cats yet. Add the first one under Cats.' : 'No cats match this filter.'}</p>`;

    toolbar.querySelector('[data-filter]').addEventListener('click', (e) => {
      toggleFilterPanel({ filter, breeds: breedsOf(cats), trigger: e.currentTarget, onChange: render });
    });
    document.getElementById('show-info').addEventListener('click', () => {
      showInfo = !showInfo;
      saveFlag(INFO_KEY, showInfo);
      render();
      document.getElementById('show-info').focus();
    });
    toolbar.querySelectorAll('[data-view-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        viewMode = btn.dataset.viewMode;
        saveViewMode(viewMode, VIEW_KEY);
        render();
      });
    });
    bindCatActions(results, { cats, groups, reload: load });
  }

  async function load() {
    const [catsRes, groupsRes] = await Promise.all([apiFetch('/api/owner/cats'), apiFetch('/api/owner/groups')]);
    if (isStale()) return;
    cats = catsRes.cats.filter((c) => !c.is_archived).sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status)
      || b.birth_date.localeCompare(a.birth_date));
    groups = groupsRes.groups;
    render();
  }
  await load();
}
