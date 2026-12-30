import { apiFetch, breedLabel, esc, formatPhp, statusKey, todayLocal } from '../api.js';
import { formatEditorialDate, mountEditorialCalendar, renderEditorialDateField } from '../calendarPicker.js';
import { bindIconPicker, catIconSrc, catThumb, renderIconPicker } from '../catIcons.js';
import { bindNotice, renderNotice, showErrorNotice } from '../notice.js';
import { openPopup, savePopup } from '../popup.js';
import { openPhotoEditorModal } from './photoEditor.js';
import { openShareCardModal } from './shareModal.js';

const CAT_ICONS = {
  cat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5c.67 0 1.35.09 2 .26 1.78-2 5.03-2.84 6.42-2.26 1.4.58-.42 7-.42 7 .57 1.07 1 2.24 1 3.44C21 17.9 16.97 21 12 21s-9-3-9-7.56c0-1.25.5-2.4 1-3.44 0 0-1.89-6.42-.5-7 1.39-.58 4.72.23 6.5 2.23A9.04 9.04 0 0 1 12 5Z"/><path d="M8 14v.5"/><path d="M16 14v.5"/><path d="M11.25 16.25h1.5L12 17l-.75-.75Z"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>',
  heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2Z"/><path d="M7 7h.01"/></svg>',
  sparkles: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z"/></svg>',
  note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>',
  droplet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>',
  chevronDown: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>',
  filter: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M7 12h10M10 18h4"/></svg>',
  paw: '<svg class="cat-paw" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><ellipse cx="4.9" cy="11.2" rx="2.1" ry="2.8" transform="rotate(-24 4.9 11.2)"/><ellipse cx="9.2" cy="6" rx="2.2" ry="3.1" transform="rotate(-6 9.2 6)"/><ellipse cx="14.8" cy="6" rx="2.2" ry="3.1" transform="rotate(6 14.8 6)"/><ellipse cx="19.1" cy="11.2" rx="2.1" ry="2.8" transform="rotate(24 19.1 11.2)"/><path d="M12 11c-3.2 0-6.4 3.6-6.4 6.6 0 2 1.4 3.2 3.2 3.2 1.2 0 2.1-.6 3.2-.6s2 .6 3.2.6c1.8 0 3.2-1.2 3.2-3.2 0-3-3.2-6.6-6.4-6.6Z"/></svg>',
  arrowUp: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18 18 6M8.5 6H18v9.5"/></svg>',
  arrowDown: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6l12 12M18 8.5V18H8.5"/></svg>',
  bubble: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5a8.5 8.5 0 1 1-4 16L3.5 20.5l1-4.4A8.5 8.5 0 0 1 12 3.5Z"/></svg>',
  picture: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.6"/><circle cx="8.4" cy="10" r="1.5"/><path d="m5.5 16.5 3.2-3 2.3 2 3.8-4 3.7 4"/></svg>',
  cards: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="1.4"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.4"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.4"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.4"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6h12M9 12h12M9 18h12M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg>',
  addCat: '<svg viewBox="0 0 64 50" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M10.2 5.5c.1-1.9 1.7-2.5 3.1-1.5l8.2 5.9c6.6-1.7 14.4-1.7 21 0L50.7 4c1.4-1 3-.4 3.1 1.5.3 4.6-.2 8.7-1 12.5 1.8 3 2.6 6 2.4 9.2C54.4 39 44.5 46.5 32 46.5S9.6 39 8.8 27.2c-.2-3.2.6-6.2 2.4-9.2-.8-3.8-1.3-7.9-1-12.5Z"/><path d="M32 20v14M25 27h14M2 26.5l11 1.3M3.5 36.5l10.5-3.3M62 26.5l-11 1.3M60.5 36.5 50 33.2"/></svg>',
  minus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>'
};

// By Litter: cards or a list, remembered in this browser
const VIEW_KEY = 'furvice_catalog_view';
function savedCatalogView() {
  try {
    return window.localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'cards';
  } catch {
    return 'cards';
  }
}

// The statuses people see and can choose. "Passed Away" is hidden for now: a cat that
// already has it keeps it, without a label.
const CAT_STATUSES = ['Available', 'Reserved', 'Rehomed', 'Adult'];

// --- All Cats: what the filter bar can choose ---
const FILTERS = [
  { key: 'breed', label: 'Breed', valueOf: (c) => [String(c.breed_id ?? '')] },
  { key: 'status', label: 'Status', valueOf: (c) => [c.status] },
  { key: 'sex', label: 'Sex', valueOf: (c) => [c.sex] },
  { key: 'age', label: 'Age', valueOf: ageGroups },
  { key: 'litter', label: 'Litter', valueOf: (c) => [String(c.litter_id ?? '')] }
];

const byText = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
const byPrice = (dir) => (a, b) => {
  if (a.price_php === null || b.price_php === null) return (a.price_php === null) - (b.price_php === null);
  return dir * (a.price_php - b.price_php);
};
const SORTS = [
  { key: 'newest', label: 'Newest Added', compare: null }, // the order the server sends
  { key: 'youngest', label: 'Youngest First', compare: (a, b) => b.birth_date.localeCompare(a.birth_date) },
  { key: 'oldest', label: 'Oldest First', compare: (a, b) => a.birth_date.localeCompare(b.birth_date) },
  { key: 'nameAz', label: 'Name A to Z', compare: byText },
  { key: 'nameZa', label: 'Name Z to A', compare: (a, b) => byText(b, a) },
  { key: 'priceLow', label: 'Lowest Price', compare: byPrice(1) },
  { key: 'priceHigh', label: 'Highest Price', compare: byPrice(-1) }
];

// A cat that passed away has no age to filter on
function ageGroups(c) {
  if (c.status === 'Passed Away') return [];
  const overOneYear = c.age_days > 365;
  return [
    ...(c.release_ready ? [] : ['young']),
    ...(c.release_ready && !overOneYear ? ['ready'] : []),
    ...(overOneYear ? ['overYear'] : [])
  ];
}

export const emptyCatFilters = () => ({
  search: '', breed: new Set(), status: new Set(), sex: new Set(), age: new Set(), litter: new Set(), sort: 'newest'
});

export const matchesCatSearch = (c, search) => {
  const hay = `${c.name} ${breedLabel(c.breed_name)} ${c.cat_code} ${c.color || ''} ${c.litter_name || ''}`.toLowerCase();
  return hay.includes(search.trim().toLowerCase());
};

// Choices inside one filter add up; the different filters work together
export function applyCatFilters(cats, filters) {
  const list = cats.filter((c) => matchesCatSearch(c, filters.search)
    && FILTERS.every(({ key, valueOf }) => filters[key].size === 0 || valueOf(c).some((v) => filters[key].has(v))));
  const { compare } = SORTS.find((o) => o.key === filters.sort);
  return compare ? list.sort(compare) : list;
}

function animateEl(el, keyframes, opts) {
  if (!el || typeof el.animate !== 'function') return;
  try {
    el.animate(keyframes, opts);
  } catch {
    // ignore
  }
}

function animateIntCount(el, targetVal, suffix = '', duration = 480) {
  if (!el) return;
  const target = Math.max(0, Math.round(Number(targetVal || 0)));
  if (target === 0) {
    el.textContent = `0${suffix}`;
    return;
  }
  const start = performance.now();
  function frame(now) {
    const p = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = `${Math.round(target * eased)}${suffix}`;
    if (p < 1) window.requestAnimationFrame(frame);
    else el.textContent = `${target}${suffix}`;
  }
  window.requestAnimationFrame(frame);
}

export async function renderOwnerCats({ root, state, refreshAuth }) {
  let feedback = null;
  let activeSubtab = 'litters'; // 'litters' | 'all' | 'pregnant'
  let statusFilter = 'All';
  let searchQuery = '';
  let catalogView = savedCatalogView(); // 'cards' | 'list'
  let filters = emptyCatFilters(); // for All Cats
  let closeFilterList = () => {};
  const collapsedGroups = new Set();

  let showLitterModal = false;
  let editingLitter = null;
  let showCatModal = false;
  let editingCat = null;
  let presetLitterId = null;
  let healthModalCat = null;
  let editingHealthLog = null;

  let cachedBreeds = [];
  let cachedLitters = [];
  let cachedCats = [];
  let cachedPregnancies = [];

  async function fetchData() {
    const [breedsRes, littersRes, catsRes, pregnantRes] = await Promise.all([
      apiFetch('/api/owner/breeds'),
      apiFetch('/api/owner/litters'),
      apiFetch('/api/owner/cats'),
      apiFetch('/api/owner/pregnancies')
    ]);
    cachedBreeds = breedsRes.breeds || [];
    cachedLitters = littersRes.litters || [];
    cachedCats = catsRes.cats || [];
    cachedPregnancies = pregnantRes.pregnancies || [];
    forgetMissingChoices();
  }

  // A removed breed or litter must not stay chosen in the filter bar
  function forgetMissingChoices() {
    const keep = { breed: cachedBreeds, litter: cachedLitters };
    for (const [key, rows] of Object.entries(keep)) {
      for (const val of filters[key]) {
        if (val && !rows.some((row) => String(row.id) === val)) filters[key].delete(val);
      }
    }
  }

  function filterCats(list) {
    return list.filter((c) => {
      if (statusFilter !== 'All' && c.status !== statusFilter) return false;
      return matchesCatSearch(c, searchQuery);
    });
  }

  function renderCatTile(c, minDays) {
    const statusLower = statusKey(c.status);
    const passedAway = c.status === 'Passed Away'; // hidden for now: such a cat has no label
    const icon = catIconSrc(c.icon);
    const ageBadge = c.release_ready ? `${c.age_days}d · Ready` : `${c.age_days} / ${minDays}d`;
    const picture = c.photo_path
      ? `<img src="${esc(c.photo_path)}" alt="${esc(c.name)}" loading="lazy" />`
      : `<div class="cat-tile-photo-placeholder ${icon ? 'has-icon' : ''}">
          ${icon ? `<img src="${icon}" alt="" />` : `${CAT_ICONS.cat}<em>No picture yet</em>`}<span>${esc(breedLabel(c.breed_name))}</span>
        </div>`;

    return `
      <article class="cat-tile is-${statusLower}">
        <div class="cat-tile-photo edit-cat-btn" data-id="${c.id}" title="Click to edit ${esc(c.name)}">${picture}</div>
        <div class="cat-tile-badges">
          ${passedAway ? '' : `<span class="cat-tile-status-badge ${statusLower}">${c.status === 'Rehomed' ? CAT_ICONS.check : ''}${esc(c.status)}</span>`}
          ${passedAway || c.status === 'Adult' ? '' : `<span class="cat-tile-age-badge">${ageBadge}</span>`}
        </div>

        <div class="cat-tile-body">
          <div class="cat-tile-top-line">
            <h3 class="cat-tile-name" title="${esc(c.name)}">${c.photo_path && icon ? `<img class="cat-name-icon" src="${icon}" alt="" />` : ''}${esc(c.name)}</h3>
            <span class="cat-tile-price ${c.price_php === null ? 'is-empty' : ''}">${c.price_php !== null ? esc(formatPhp(c.price_php)) : '—'}</span>
          </div>
          <div class="cat-tile-sub">
            ${esc(breedLabel(c.breed_name))}${c.sex ? ` &middot; ${esc(c.sex)}` : ''} &middot; <span>${esc(c.cat_code)}</span>
          </div>
        </div>

        <div class="cat-tile-actions">
          ${passedAway ? '' : `
            <button type="button" class="cat-tile-action-btn primary-action share-cat-btn" data-id="${c.id}" title="Share private kitten card">
              ${CAT_ICONS.share}<span>Share</span>
            </button>
          `}
          <button type="button" class="cat-tile-action-btn health-cat-btn" data-id="${c.id}" title="Health &amp; vaccine logs" aria-label="Health and vaccine logs: ${c.health_log_count}">
            ${c.health_log_count > 0 ? CAT_ICONS.heart : CAT_ICONS.bubble}<span>${c.health_log_count}</span>
          </button>
          <label class="cat-tile-action-btn" title="Upload &amp; crop photo">
            ${CAT_ICONS.picture}
            <input type="file" accept="image/*" class="cat-photo-input" data-id="${c.id}" aria-label="Upload a photo of ${esc(c.name)}" />
          </label>
          <button type="button" class="cat-tile-action-btn edit-cat-btn" data-id="${c.id}" title="Edit profile" aria-label="Edit ${esc(c.name)}">
            ${CAT_ICONS.edit}
          </button>
        </div>
      </article>
    `;
  }

  function renderAddCatTile(litterId, title, note) {
    return `
      <button type="button" class="cat-add-ghost-tile add-cat-to-litter-btn" data-litter="${litterId}">
        <span class="cat-add-inner">${CAT_ICONS.addCat}<strong>${title}</strong><small>+ ${note}</small></span>
      </button>
    `;
  }

  // The round arrow of a litter box
  const renderToggleBtn = (name, isCollapsed) => `
    <button type="button" class="litter-round-btn litter-toggle" aria-expanded="${!isCollapsed}" aria-label="Show or hide ${esc(name)}" title="Open or close">
      ${CAT_ICONS.chevron}
    </button>
  `;

  function renderLitterShelf(minDays) {
    const filteredAll = filterCats(cachedCats);
    const byLitterId = new Map();
    const unlinked = [];

    for (const c of filteredAll) {
      if (c.litter_id) {
        if (!byLitterId.has(c.litter_id)) byLitterId.set(c.litter_id, []);
        byLitterId.get(c.litter_id).push(c);
      } else {
        unlinked.push(c);
      }
    }

    const litterCardsHtml = cachedLitters.map((l) => {
      const members = byLitterId.get(l.id) || [];
      const totalMembers = (l.cats || []).length;
      const allLitterCats = cachedCats.filter((c) => c.litter_id === l.id);
      const rehomedCount = allLitterCats.filter((c) => c.status === 'Rehomed').length;
      const livingCount = allLitterCats.filter((c) => c.status !== 'Passed Away').length;
      const thumbCat = allLitterCats.find((c) => c.photo_path);
      const litterIcon = catIconSrc(l.icon);
      const groupKey = `litter-${l.id}`;
      const isCollapsed = collapsedGroups.has(groupKey);

      if ((statusFilter !== 'All' || searchQuery) && members.length === 0) {
        return '';
      }

      return `
        <section class="litter-shelf-card ${isCollapsed ? 'is-collapsed' : ''}" data-group="${groupKey}">
          <div class="litter-shelf-header" data-toggle-group="${groupKey}">
            <div class="litter-shelf-left">
              <div class="litter-thumb ${litterIcon ? 'has-icon' : ''}">
                ${litterIcon ? `<img src="${litterIcon}" alt="" />` : thumbCat ? `<img src="${esc(thumbCat.photo_path)}" alt="${esc(l.litter_name)}" />` : CAT_ICONS.cat}
              </div>
              <div>
                <h2 class="litter-shelf-title">${esc(l.litter_name)}</h2>
                <div class="litter-shelf-meta">
                  <span>${esc(breedLabel(l.parent_breeds))}</span>
                  <span>&middot;</span>
                  <span class="tabular">Born ${esc(formatEditorialDate(l.litter_date))}</span>
                  <span>&middot;</span>
                  <span>${totalMembers} kitten${totalMembers === 1 ? '' : 's'}</span>
                </div>
              </div>
            </div>

            <div class="litter-shelf-right">
              <span class="litter-count">${rehomedCount}/${livingCount} rehomed</span>
              <button type="button" class="litter-round-btn edit-litter-btn" data-id="${l.id}" title="Edit litter" aria-label="Edit ${esc(l.litter_name)}">
                ${CAT_ICONS.edit}
              </button>
              ${totalMembers === 0 ? `
                <button type="button" class="litter-round-btn danger del-litter-btn" data-id="${l.id}" title="Delete empty litter" aria-label="Delete ${esc(l.litter_name)}">
                  ${CAT_ICONS.trash}
                </button>
              ` : ''}
              ${renderToggleBtn(l.litter_name, isCollapsed)}
            </div>
          </div>

          <div class="litter-shelf-body">
            <div class="litter-cat-grid">
              ${members.map((c) => renderCatTile(c, minDays)).join('')}
              ${renderAddCatTile(l.id, 'Add Kitten to Litter', 'New Kitten Profile')}
            </div>
          </div>
        </section>
      `;
    }).join('');

    const adultsKey = 'unlinked-cats';
    const adultsCollapsed = collapsedGroups.has(adultsKey);
    const adultsCardHtml = unlinked.length > 0 ? `
      <section class="litter-shelf-card is-adults ${adultsCollapsed ? 'is-collapsed' : ''}" data-group="${adultsKey}">
        <div class="litter-shelf-header" data-toggle-group="${adultsKey}">
          <div class="litter-shelf-left">
            <div class="litter-thumb">${CAT_ICONS.cat}</div>
            <div>
              <h2 class="litter-shelf-title">Breeding Adults &amp; Individual Cats</h2>
              <div class="litter-shelf-meta">
                <span>${unlinked.length} cat${unlinked.length === 1 ? '' : 's'} not grouped under a litter</span>
              </div>
            </div>
          </div>
          <div class="litter-shelf-right">
            ${renderToggleBtn('Breeding Adults & Individual Cats', adultsCollapsed)}
          </div>
        </div>
        <div class="litter-shelf-body">
          <div class="litter-cat-grid">
            ${unlinked.map((c) => renderCatTile(c, minDays)).join('')}
            ${renderAddCatTile('', 'Add Adult / Cat', 'New Cat Profile')}
          </div>
        </div>
      </section>
    ` : '';

    return `
      <div class="litter-shelf-stack ${catalogView === 'list' ? 'is-list' : ''}">
        ${litterCardsHtml || adultsCardHtml ? `${litterCardsHtml}${adultsCardHtml}` : `<p class="cat-none muted">${cachedCats.length ? 'No cats match your current filter.' : 'No cats yet. Press Add Cat to add your first one.'}</p>`}
      </div>
    `;
  }

  // The choices of one filter: [value, label, number of cats]
  function filterOptions(key) {
    const minDays = state.user.rehoming_min_days || 90;
    const names = {
      breed: [['', 'Unassigned'], ...cachedBreeds.map((b) => [String(b.id), b.name])],
      status: CAT_STATUSES.map((st) => [st, st]),
      sex: [['Male', 'Male'], ['Female', 'Female'], ['', 'Not Set']],
      age: [['young', `Not Ready Yet (under ${minDays} days)`], ['ready', 'Ready to Rehome (up to 1 year)'], ['overYear', 'Over 1 Year']],
      litter: [['', 'No Litter'], ...cachedLitters.map((l) => [String(l.id), l.litter_name])]
    }[key];
    const { valueOf } = FILTERS.find((f) => f.key === key);
    return names.map(([val, label]) => [val, label, cachedCats.filter((c) => valueOf(c).includes(val)).length]);
  }

  const filterCount = () => FILTERS.reduce((sum, { key }) => sum + filters[key].size, 0);
  const isFiltering = () => filterCount() > 0 || filters.search.trim() !== '' || filters.sort !== 'newest';
  const withCount = (label, n) => (n ? `${label} (${n})` : label);

  function renderFilterBar() {
    const item = (key, label, cls, icon = '') => `
      <div class="catbar-item ${cls}" data-catbar-item="${key}">
        <button type="button" class="catbar-btn" data-catbar="${key}" aria-expanded="false">
          ${icon}<span class="catbar-label">${label}</span>${CAT_ICONS.chevronDown}
        </button>
      </div>
    `;
    return `
      <div class="catbar" role="search" aria-label="Find and sort cats">
        <div class="catbar-search">
          ${CAT_ICONS.search}
          <input type="text" id="catbar-search" placeholder="Search cats..." aria-label="Search name, breed or code" autocomplete="off" value="${esc(filters.search)}" />
        </div>
        ${FILTERS.map(({ key, label }) => item(key, label, 'is-wide')).join('')}
        ${item('filters', 'Filters', 'is-small', CAT_ICONS.filter)}
        ${item('sort', 'Sort', 'is-sort')}
        <span class="catbar-count" role="status"></span>
        <button type="button" class="catbar-clear is-wide" data-catbar-clear>Clear All</button>
      </div>
    `;
  }

  // Shows the matching cats and what is chosen, without redrawing the page
  function showFilteredCats() {
    const cats = applyCatFilters(cachedCats, filters);
    const grid = root.querySelector('.catbar-results');
    grid.innerHTML = cats.length > 0
      ? `<div class="litter-cat-grid">${cats.map((c) => renderCatTile(c, state.user.rehoming_min_days || 90)).join('')}</div>`
      : `<div class="catbar-empty">
          <p>${cachedCats.length ? 'No cats match these filters' : 'No cats yet'}</p>
          ${isFiltering() ? '<button type="button" class="btn btn-outline btn-sm" data-catbar-clear>Clear All</button>' : ''}
        </div>`;
    bindCatTiles(grid);
    showChosen(cats.length);
  }

  // The words, numbers and colors of the bar
  function showChosen(n = applyCatFilters(cachedCats, filters).length) {
    root.querySelectorAll('[data-catbar]').forEach((btn) => {
      const key = btn.dataset.catbar;
      const filter = FILTERS.find((f) => f.key === key);
      const chosen = filter ? filters[key].size : filterCount();
      btn.classList.toggle('active', key === 'sort' ? filters.sort !== 'newest' : chosen > 0);
      btn.querySelector('.catbar-label').innerHTML = key === 'sort'
        ? `Sort<span class="catbar-sort-name">: ${SORTS.find((o) => o.key === filters.sort).label}</span>`
        : withCount(filter ? filter.label : 'Filters', chosen);
    });
    root.querySelector('.catbar-count').textContent = `${n} of ${cachedCats.length}`;
    root.querySelectorAll('.catbar [data-catbar-clear]').forEach((btn) => { btn.disabled = !isFiltering(); });
    const showBtn = root.querySelector('[data-catbar-show]');
    if (showBtn) showBtn.textContent = `Show ${n} Cat${n === 1 ? '' : 's'}`;
  }

  // Same, but the screen stays where it is. If the shorter list no longer
  // reaches that far, the first cats are shown right below the bar.
  function refreshFilteredCats() {
    const bar = root.querySelector('.catbar');
    const grid = root.querySelector('.catbar-results');
    const y = window.scrollY;
    const barTop = parseFloat(getComputedStyle(bar).top);
    grid.style.minHeight = '';
    const startOfList = () => grid.getBoundingClientRect().top + window.scrollY - barTop - bar.offsetHeight;
    const isInsideList = y > startOfList();
    showFilteredCats();
    if (!isInsideList) return;
    const gridEnd = grid.getBoundingClientRect().top + window.scrollY + grid.offsetHeight;
    if (gridEnd >= y + window.innerHeight) {
      window.scrollTo(0, y);
      return;
    }
    grid.style.minHeight = `${window.innerHeight - barTop - bar.offsetHeight}px`; // room to keep the bar in place
    window.scrollTo(0, startOfList());
  }

  function clearFilters() {
    filters = emptyCatFilters();
    closeFilterList();
    const search = document.getElementById('catbar-search');
    search.value = '';
    refreshFilteredCats();
    if (window.matchMedia('(hover: hover)').matches) search.focus({ preventScroll: true });
  }

  function filterListHtml(key) {
    if (key === 'sort') {
      return SORTS.map((o) => `
        <button type="button" class="catbar-opt" data-sort="${o.key}" aria-pressed="${filters.sort === o.key}">
          <span>${o.label}</span>${filters.sort === o.key ? CAT_ICONS.check : ''}
        </button>
      `).join('');
    }
    return filterOptions(key).map(([val, label, n]) => `
      <label class="catbar-opt">
        <input type="checkbox" data-filter="${key}" value="${esc(val)}" ${filters[key].has(val) ? 'checked' : ''} />
        <span>${esc(label)}</span><small>${n}</small>
      </label>
    `).join('');
  }

  function openFilterList(btn) {
    closeFilterList();
    const key = btn.dataset.catbar;
    const item = btn.parentElement;
    const list = document.createElement('div');
    list.className = `catbar-list ${key === 'filters' ? 'is-panel' : ''}`;
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', key === 'filters' ? 'Filters' : key === 'sort' ? 'Sort' : FILTERS.find((f) => f.key === key).label);
    list.innerHTML = key === 'filters' ? `
      <div class="catbar-panel-body">
        ${FILTERS.map((f) => `<fieldset><legend>${f.label}</legend><div>${filterListHtml(f.key)}</div></fieldset>`).join('')}
      </div>
      <div class="catbar-panel-foot">
        <button type="button" class="btn btn-quiet btn-sm" data-catbar-clear>Clear All</button>
        <button type="button" class="btn btn-primary btn-sm" data-catbar-show></button>
      </div>
    ` : filterListHtml(key);
    item.append(list);
    btn.setAttribute('aria-expanded', 'true');

    // At most 60% of the screen, and never past its bottom edge
    const tallest = Math.min(list.scrollHeight + 2, window.innerHeight * 0.6);
    const roomBelow = () => window.innerHeight - list.getBoundingClientRect().top - 12;
    if (roomBelow() < tallest) window.scrollBy(0, tallest - roomBelow());
    list.style.maxHeight = `${Math.max(160, Math.min(tallest, roomBelow()))}px`;

    const onOutside = (e) => { if (!e.composedPath().includes(item)) closeFilterList(); };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      closeFilterList();
      btn.focus({ preventScroll: true });
    };
    const events = [['click', onOutside], ['focusin', onOutside], ['keydown', onKey]];
    events.forEach(([type, fn]) => document.addEventListener(type, fn));
    closeFilterList = () => {
      events.forEach(([type, fn]) => document.removeEventListener(type, fn));
      list.remove();
      btn.setAttribute('aria-expanded', 'false');
      closeFilterList = () => {};
    };

    list.addEventListener('change', (e) => {
      const chosen = filters[e.target.dataset.filter];
      if (e.target.checked) chosen.add(e.target.value);
      else chosen.delete(e.target.value);
      refreshFilteredCats();
    });
    list.addEventListener('click', (e) => {
      const sortBtn = e.target.closest('[data-sort]');
      if (sortBtn) filters.sort = sortBtn.dataset.sort;
      if (!sortBtn && !e.target.closest('[data-catbar-show]')) return;
      e.stopPropagation();
      closeFilterList();
      btn.focus({ preventScroll: true });
      if (sortBtn) refreshFilteredCats();
    });
    showChosen();
  }

  function bindFilterBar() {
    const search = document.getElementById('catbar-search');
    search.addEventListener('input', () => {
      filters.search = search.value;
      refreshFilteredCats();
    });
    root.querySelectorAll('[data-catbar]').forEach((btn) => btn.addEventListener('click', () => {
      if (btn.getAttribute('aria-expanded') === 'true') closeFilterList();
      else openFilterList(btn);
    }));
    root.querySelector('.catbar-area').addEventListener('click', (e) => {
      if (e.target.closest('[data-catbar-clear]')) clearFilters();
    });
    showFilteredCats();
  }

  // Female cats that can still be added to the Pregnant list
  function getPregnancyChoices() {
    const listed = new Set(cachedPregnancies.map((p) => p.cat_id));
    return cachedCats.filter((c) => c.sex === 'Female' && !['Rehomed', 'Passed Away'].includes(c.status) && !listed.has(c.id));
  }

  function renderPregnantCard(p) {
    const c = cachedCats.find((x) => x.id === p.cat_id);
    const icon = catIconSrc(c.icon);
    const picture = c.photo_path
      ? `<div class="preg-photo"><img src="${esc(c.photo_path)}" alt="${esc(c.name)}" /></div>`
      : icon
        ? `<div class="preg-photo"><img class="is-icon" src="${icon}" alt="" /></div>`
        : `<button type="button" class="preg-photo is-empty edit-cat-btn" data-id="${c.id}" title="Add a photo or an icon for ${esc(c.name)}">${CAT_ICONS.cat}<span>No picture yet</span></button>`;
    return `
      <article class="preg-card">
        <div class="preg-card-top">
          <span class="preg-label">${CAT_ICONS.paw}<span>${['Expecting', c.breed_name].filter(Boolean).map(esc).join(' &middot; ')}</span></span>
          <span class="preg-added">Added ${esc(formatEditorialDate(p.created_at.slice(0, 10)))}</span>
        </div>
        ${picture}
        <div class="preg-body">
          <h3>${esc(c.name)}</h3>
          <p>${[c.breed_name, c.sex, c.cat_code].filter(Boolean).map((v) => `<span>${esc(v)}</span>`).join(' &middot; ')}</p>
        </div>
        <div class="preg-actions">
          <button type="button" class="btn preg-birth-btn" data-birth="${p.id}">Has Given Birth</button>
          <button type="button" class="btn preg-remove-btn" data-remove-pregnant="${p.id}">Remove</button>
        </div>
      </article>
    `;
  }

  function renderPregnantView() {
    return `
      <section class="preg-section">
        <div class="preg-head">
          <div>
            <h2>Pregnant Cats</h2>
            <p>When the kittens are born, press Has Given Birth to add them.</p>
          </div>
          <div class="cat-head-actions">
            <button type="button" class="btn fin-record-btn is-active" id="btn-add-pregnant">${CAT_ICONS.plus}Add Pregnant Cat</button>
          </div>
        </div>
        ${cachedPregnancies.length
          ? `<div class="preg-grid">${cachedPregnancies.map(renderPregnantCard).join('')}</div>`
          : '<p class="preg-empty">No pregnant cats right now.</p>'}
      </section>
    `;
  }

  // Runs after a pop-up on the Pregnant tab saved something
  async function onPregnancySaved(result) {
    feedback = result;
    await fetchData();
    render();
  }

  function openPregnantPicker() {
    const slotEl = document.getElementById('cat-modal-slot');
    const choices = getPregnancyChoices();
    const $ = openPopup(slotEl, 'Add Pregnant Cat', choices.length ? `
      <div class="res-input-icon-wrap">
        ${CAT_ICONS.search}
        <input type="text" id="preg-search" placeholder="Search your female cats..." autocomplete="off" />
      </div>
      <div class="bal-error"></div>
      <div class="preg-choices">
        ${choices.map((c) => `
          <button type="button" class="res-picker-option" data-cat="${c.id}" data-search="${esc(`${c.name} ${breedLabel(c.breed_name)} ${c.cat_code}`.toLowerCase())}">
            <span class="res-picker-thumb">${catThumb(c)}</span>
            <span class="res-picker-info">
              <span class="res-picker-name">${esc(c.name)}</span>
              <span class="res-picker-meta">${esc(breedLabel(c.breed_name))} &middot; ${esc(c.cat_code)}</span>
            </span>
          </button>
        `).join('')}
      </div>
    ` : '<p class="bal-hint">There are no female cats to add. If a cat is missing here, open its profile and set its gender to Female.</p>');
    if (!choices.length) return;
    const buttons = [...slotEl.querySelectorAll('[data-cat]')];
    $('#preg-search').addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      buttons.forEach((b) => { b.hidden = !b.dataset.search.includes(q); });
    });
    buttons.forEach((btn) => btn.addEventListener('click', () => {
      const cat = choices.find((c) => c.id === Number(btn.dataset.cat));
      savePopup({
        slotEl,
        button: btn,
        request: () => apiFetch('/api/owner/pregnancies', { method: 'POST', body: { cat_id: cat.id } }),
        msg: `${cat.name} is on the Pregnant list.`,
        onChanged: onPregnancySaved
      });
    }));
  }

  function openBirthForm(pregnancy) {
    const slotEl = document.getElementById('cat-modal-slot');
    const mother = cachedCats.find((c) => c.id === pregnancy.cat_id);
    const fathers = cachedCats.filter((c) => c.sex === 'Male');
    const $ = openPopup(slotEl, 'Add Cats', `
      <form id="birth-form">
        <div class="preg-mother">
          <span class="res-picker-thumb">${catThumb(mother)}</span>
          <span><small>Mother</small><strong>${esc(mother.name)}</strong></span>
        </div>
        <div class="form-grid">
          <div class="field"><label>Birth Date *</label>${renderEditorialDateField({ id: 'birth-date', value: todayLocal() })}</div>
          <div class="field">
            <label for="birth-father">Father <span class="muted" style="font-weight:400;">(Optional)</span></label>
            <select id="birth-father">
              <option value="">Not known</option>
              ${fathers.map((c) => `<option value="${c.id}">${esc(c.name)} (${esc(c.cat_code)})</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="preg-kittens"></div>
        <button type="button" class="btn btn-outline btn-sm" id="birth-more">+ Add Another Kitten</button>
        <div class="bal-error"></div>
        <div class="bud-form-foot"><button type="submit" class="btn btn-primary">Save Kittens</button></div>
      </form>
    `);
    mountEditorialCalendar({ id: 'birth-date', maxIso: todayLocal() });

    const list = $('.preg-kittens');
    const rows = () => [...list.children];
    const relabel = () => rows().forEach((row, i) => {
      row.querySelector('legend').textContent = `Kitten ${i + 1}`;
      row.querySelector('.preg-kitten-x').hidden = rows().length === 1;
    });
    const addRow = () => {
      const row = document.createElement('fieldset');
      row.className = 'preg-kitten';
      row.innerHTML = `
        <legend></legend>
        <input type="text" required maxlength="80" placeholder="Name" aria-label="Name" autocomplete="off" />
        <select aria-label="Gender (optional)">
          <option value="">Gender (optional)</option>
          <option value="Female">Female</option>
          <option value="Male">Male</option>
        </select>
        <button type="button" class="preg-kitten-x" title="Remove this row" aria-label="Remove this kitten">&times;</button>
      `;
      row.querySelector('.preg-kitten-x').addEventListener('click', () => {
        row.remove();
        relabel();
      });
      list.append(row);
      relabel();
      row.querySelector('input').focus();
    };
    addRow();
    $('#birth-more').addEventListener('click', addRow);

    $('#birth-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const body = {
        birth_date: $('#birth-date').value,
        father_id: $('#birth-father').value || null,
        kittens: rows().map((row) => ({
          name: row.querySelector('input').value.trim(),
          sex: row.querySelector('select').value
        }))
      };
      savePopup({
        slotEl,
        button: $('[type="submit"]'),
        request: () => apiFetch(`/api/owner/pregnancies/${pregnancy.id}/birth`, { method: 'POST', body }),
        onChanged: async ({ result }) => {
          activeSubtab = 'litters'; // where the new kittens are
          const n = body.kittens.length;
          await onPregnancySaved({ ok: true, msg: `${n} kitten${n === 1 ? '' : 's'} added to ${result.litter_name}.` });
        }
      });
    });
  }

  function bindPregnantView() {
    document.getElementById('btn-add-pregnant').addEventListener('click', openPregnantPicker);
    bindCatTiles(root); // an empty picture opens the cat's profile
    root.querySelectorAll('[data-birth]').forEach((btn) => {
      btn.addEventListener('click', () => openBirthForm(cachedPregnancies.find((p) => p.id === Number(btn.dataset.birth))));
    });
    root.querySelectorAll('[data-remove-pregnant]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiFetch(`/api/owner/pregnancies/${btn.dataset.removePregnant}`, { method: 'DELETE' });
          await onPregnancySaved({ ok: true, msg: 'Taken off the Pregnant list.' });
        } catch (err) {
          await onPregnancySaved({ ok: false, msg: err.message });
        }
      });
    });
  }

  function render({ animateHeadline = false } = {}) {
    closeFilterList();
    const minDays = state.user.rehoming_min_days || 90;
    const countOf = (status) => cachedCats.filter((c) => c.status === status).length;
    const stat = (label, count, art, tone, sign = '') => `
      <div class="cat-stat ${tone}">
        <img src="/assets/illustrations/catalog-${art}.svg" alt="" />
        <div>
          <span class="cat-stat-label">${CAT_ICONS.paw}<span>${label}</span>${sign}</span>
          <strong>${count}</strong>
        </div>
      </div>
    `;
    const tab = (key, label, count) => `
      <button type="button" class="cat-tab ${activeSubtab === key ? 'active' : ''}" data-subtab="${key}" aria-pressed="${activeSubtab === key}">${label} (${count})</button>
    `;
    const viewBtn = (view, label) => `
      <button type="button" data-view="${view}" class="${catalogView === view ? 'active' : ''}" aria-pressed="${catalogView === view}" aria-label="Show as ${label}" title="Show as ${label}">${CAT_ICONS[view]}</button>
    `;

    root.innerHTML = `
      <div class="container section-compact cat-page">
        ${renderNotice(feedback)}

        <div class="cat-head">
          <div>
            <div class="cat-kicker">${CAT_ICONS.paw}Cattery Catalog</div>
            <h1 id="cat-total-headline">${cachedCats.length} Cats &amp; Kittens</h1>
          </div>
          <div class="cat-head-actions">
            <button type="button" id="btn-new-litter" class="btn fin-record-btn is-expense">${CAT_ICONS.plus}New Litter</button>
            <button type="button" id="btn-new-cat" class="btn fin-record-btn is-active">${CAT_ICONS.plus}Add Cat</button>
          </div>
        </div>

        <div class="cat-stats">
          ${stat('Available', countOf('Available'), 'available', 'is-mint', CAT_ICONS.arrowUp)}
          ${stat('Reserved', countOf('Reserved'), 'reserved', 'is-pink', CAT_ICONS.arrowDown)}
          ${stat('Rehomed', countOf('Rehomed'), 'rehomed', 'is-mint', CAT_ICONS.check)}
          ${stat('Adults', countOf('Adult'), 'adults', 'is-pink')}
          ${stat('Litters', cachedLitters.length, 'litters', 'is-mint')}
        </div>

        <div class="cat-tab-band">
          <div class="cat-tabs">
            ${tab('litters', 'By Litter', cachedLitters.length)}
            ${tab('all', 'All Cats', cachedCats.length)}
            ${tab('pregnant', 'Pregnant', cachedPregnancies.length)}
          </div>
        </div>

        ${activeSubtab === 'litters' ? `
          <div class="cat-shelf-controls">
            <div class="cat-filter-pills" role="group" aria-label="Filter by status">
              <span class="cat-filter-label">${CAT_ICONS.paw}Filter by:</span>
              ${['All', ...CAT_STATUSES].map((st) => `
                <button type="button" class="cat-filter-pill ${statusFilter === st ? 'active' : ''}" data-status="${st}" aria-pressed="${statusFilter === st}">${st} (${st === 'All' ? cachedCats.length : countOf(st)})</button>
              `).join('')}
            </div>
            <div class="cat-search-wrap">
              ${CAT_ICONS.search}
              <input type="text" id="cat-search-input" placeholder="Search name, breed, code..." aria-label="Search name, breed or code" autocomplete="off" value="${esc(searchQuery)}" />
            </div>
            <div class="cat-view-toggle" role="group" aria-label="Cards or list">
              ${viewBtn('cards', 'cards')}
              ${viewBtn('list', 'a list')}
            </div>
          </div>
        ` : ''}

        ${activeSubtab === 'litters'
          ? renderLitterShelf(minDays)
          : activeSubtab === 'all'
            ? `<div class="catbar-area">${renderFilterBar()}<div class="catbar-results"></div></div>`
            : renderPregnantView()}

        <div id="cat-modal-slot"></div>
      </div>
    `;
    bindNotice(root, () => { feedback = null; });

    // Subtle entrance & count-up animations
    if (animateHeadline) {
      const catHead = document.getElementById('cat-total-headline');
      if (catHead) {
        animateIntCount(catHead, cachedCats.length, ' Cats & Kittens', 480);
      }
    }
    root.querySelectorAll('.litter-shelf-card').forEach((card, i) => {
      animateEl(card, [
        { opacity: 0, transform: 'translateY(8px)' },
        { opacity: 1, transform: 'translateY(0)' }
      ], { duration: 240, delay: Math.min(i * 45, 180), easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' });
    });

    if (activeSubtab === 'all') {
      bindFilterBar();
      root.querySelectorAll('.cat-tile').forEach((tile, i) => {
        animateEl(tile, [
          { opacity: 0, transform: 'translateY(8px)' },
          { opacity: 1, transform: 'translateY(0)' }
        ], { duration: 220, delay: Math.min(i * 30, 180), easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' });
      });
    }

    // Subtab switches
    const refocus = (selector) => root.querySelector(selector).focus({ preventScroll: true });
    root.querySelectorAll('.cat-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeSubtab = btn.dataset.subtab;
        render({ animateHeadline: true });
        refocus(`[data-subtab="${activeSubtab}"]`);
      });
    });

    // Filter pills & search
    root.querySelectorAll('.cat-filter-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        statusFilter = btn.dataset.status;
        render();
        refocus(`[data-status="${statusFilter}"]`);
      });
    });

    // Cards or list
    root.querySelectorAll('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        catalogView = btn.dataset.view;
        try {
          window.localStorage.setItem(VIEW_KEY, catalogView);
        } catch {
          // the browser does not allow saving; the choice still works until the page is closed
        }
        root.querySelectorAll('[data-view]').forEach((b) => {
          b.classList.toggle('active', b === btn);
          b.setAttribute('aria-pressed', b === btn);
        });
        root.querySelector('.litter-shelf-stack').classList.toggle('is-list', catalogView === 'list');
      });
    });

    const searchInput = document.getElementById('cat-search-input');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        searchQuery = searchInput.value;
        render();
        const fresh = document.getElementById('cat-search-input');
        if (fresh) {
          fresh.focus();
          fresh.setSelectionRange(fresh.value.length, fresh.value.length);
        }
      });
    }

    // Collapsible Litter Shelf headers
    root.querySelectorAll('[data-toggle-group]').forEach((hdr) => {
      hdr.addEventListener('click', (e) => {
        if (e.target.closest('button:not(.litter-toggle)')) return;
        const key = hdr.dataset.toggleGroup;
        const willExpand = collapsedGroups.has(key);
        if (willExpand) collapsedGroups.delete(key);
        else collapsedGroups.add(key);
        const card = hdr.closest('.litter-shelf-card');
        if (card) {
          card.classList.toggle('is-collapsed', !willExpand);
          hdr.querySelector('.litter-toggle').setAttribute('aria-expanded', willExpand);
          if (willExpand) {
            const body = card.querySelector('.litter-shelf-body');
            animateEl(body, [
              { opacity: 0, transform: 'translateY(-6px)' },
              { opacity: 1, transform: 'translateY(0)' }
            ], { duration: 210, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
          }
        }
      });
    });

    // Header actions
    document.getElementById('btn-new-litter').addEventListener('click', () => {
      editingLitter = null;
      showLitterModal = true;
      renderModals();
    });

    document.getElementById('btn-new-cat').addEventListener('click', () => {
      editingCat = null;
      presetLitterId = null;
      showCatModal = true;
      renderModals();
    });

    root.querySelectorAll('.add-cat-to-litter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingCat = null;
        presetLitterId = btn.dataset.litter ? Number(btn.dataset.litter) : null;
        showCatModal = true;
        renderModals();
      });
    });

    // Litter edit & delete
    root.querySelectorAll('.edit-litter-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        editingLitter = cachedLitters.find((l) => l.id === Number(btn.dataset.id)) || null;
        showLitterModal = true;
        renderModals();
      });
    });

    root.querySelectorAll('.del-litter-btn').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          await apiFetch(`/api/owner/litters/${btn.dataset.id}`, { method: 'DELETE' });
          feedback = { ok: true, msg: 'Empty litter group deleted.' };
          await fetchData();
        } catch (err) {
          feedback = { ok: false, msg: err.message };
        }
        render();
      });
    });

    if (activeSubtab === 'pregnant') bindPregnantView();

    if (activeSubtab === 'litters') bindCatTiles(root);

    renderModals();
  }

  function bindCatTiles(scope) {
    scope.querySelectorAll('.edit-cat-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingCat = cachedCats.find((c) => c.id === Number(btn.dataset.id)) || null;
        presetLitterId = null;
        showCatModal = true;
        renderModals();
      });
    });

    scope.querySelectorAll('.health-cat-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        healthModalCat = cachedCats.find((c) => c.id === Number(btn.dataset.id)) || null;
        await renderModals();
      });
    });

    scope.querySelectorAll('.share-cat-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cat = cachedCats.find((c) => c.id === Number(btn.dataset.id));
        const slot = document.getElementById('cat-modal-slot');
        if (!cat || !slot) return;
        let dirty = false;
        openShareCardModal({
          slotEl: slot,
          cat,
          onUpdated: (patch) => {
            Object.assign(cat, patch);
            dirty = true;
          },
          onClose: async () => {
            if (dirty) {
              await fetchData();
              render();
            }
          }
        });
      });
    });

    scope.querySelectorAll('.cat-photo-input').forEach((input) => {
      input.addEventListener('change', () => {
        const file = input.files && input.files[0];
        if (!file) return;
        const catId = Number(input.dataset.id);
        const cat = cachedCats.find((c) => c.id === catId);
        const slot = document.getElementById('cat-modal-slot');
        openPhotoEditorModal({
          slotEl: slot,
          source: file,
          filename: file.name,
          catName: cat ? cat.name : 'Kitten',
          onCancel: () => {
            input.value = '';
          },
          onConfirm: async ({ filename, data_base64 }) => {
            try {
              await apiFetch(`/api/owner/cats/${catId}/photo`, {
                method: 'POST',
                body: { filename, data_base64 }
              });
              feedback = { ok: true, msg: 'Photo cropped and uploaded.' };
              await fetchData();
            } catch (err) {
              feedback = { ok: false, msg: err.message };
            }
            render();
          }
        });
      });
    });
  }

  // Breed buttons of the cat form. Returns a function that also saves a new
  // breed that was typed but not added yet; it gives false if that failed.
  function bindBreedChoices() {
    const box = document.getElementById('breed-choices');
    const errorBox = document.getElementById('breed-error');
    const chosen = document.getElementById('cat-breed');
    const typed = () => document.getElementById('new-breed');

    const draw = ({ isAdding = false } = {}) => {
      const pill = (val, icon, name) => `
        <button type="button" class="cat-choice-pill ${chosen.value === val ? 'active' : ''}" data-breed="${val}" aria-pressed="${chosen.value === val}">
          ${icon}<span>${esc(name)}</span>
        </button>
      `;
      box.innerHTML = `
        ${pill('', CAT_ICONS.minus, 'Unassigned')}
        ${cachedBreeds.map((b) => (b.cat_count > 0 ? pill(String(b.id), CAT_ICONS.tag, b.name) : `
          <span class="breed-unused">
            ${pill(String(b.id), CAT_ICONS.tag, b.name)}
            <button type="button" class="breed-x" data-remove-breed="${b.id}" title="Remove this breed" aria-label="Remove ${esc(b.name)}">&times;</button>
          </span>
        `)).join('')}
        ${isAdding ? `
          <span class="breed-new">
            <input type="text" id="new-breed" maxlength="64" placeholder="Name of the breed" aria-label="Name of the new breed" autocomplete="off" />
            <button type="button" class="btn btn-primary btn-sm" data-add-breed>Add</button>
            <button type="button" class="btn btn-quiet btn-sm" data-cancel-breed>Cancel</button>
          </span>
        ` : `<button type="button" class="cat-choice-pill is-new" data-new-breed>${CAT_ICONS.plus}<span>New Breed</span></button>`}
      `;
      if (isAdding) typed().focus();
    };
    const focusChosen = () => box.querySelector('.cat-choice-pill.active').focus();
    const choose = (val) => {
      chosen.value = val;
      errorBox.style.display = 'none';
      draw();
      focusChosen();
    };
    const sameName = (name) => cachedBreeds.find((b) => b.name.toLowerCase() === name.toLowerCase());

    const add = async () => {
      const name = typed().value.trim().replace(/\s+/g, ' ');
      if (!name) {
        typed().focus();
        return false;
      }
      if (!sameName(name)) {
        const addBtn = box.querySelector('[data-add-breed]');
        if (addBtn.disabled) return false; // already saving
        addBtn.disabled = true;
        let failed = null;
        try {
          await apiFetch('/api/owner/breeds', { method: 'POST', body: { name } });
        } catch (err) {
          failed = err; // it may already exist, added in another window
        }
        try {
          cachedBreeds = (await apiFetch('/api/owner/breeds')).breeds;
        } catch (err) {
          failed = failed || err;
        }
        if (!box.isConnected) return false;
        if (!sameName(name)) {
          addBtn.disabled = false;
          showErrorNotice(errorBox, failed ? failed.message : 'The breed could not be added. Please try again.');
          return false;
        }
      }
      choose(String(sameName(name).id));
      return true;
    };

    const remove = async (id) => {
      const breed = cachedBreeds.find((b) => b.id === id);
      if (!window.confirm(`Remove the breed "${breed.name}"? No cat uses it.`)) return;
      try {
        await apiFetch(`/api/owner/breeds/${id}`, { method: 'DELETE' });
      } catch (err) {
        showErrorNotice(errorBox, err.message);
        return;
      }
      cachedBreeds = cachedBreeds.filter((b) => b.id !== id);
      forgetMissingChoices();
      if (activeSubtab === 'all') refreshFilteredCats();
      if (box.isConnected) choose(chosen.value === String(id) ? '' : chosen.value);
    };

    box.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.breed !== undefined) choose(btn.dataset.breed);
      else if (btn.dataset.removeBreed) remove(Number(btn.dataset.removeBreed));
      else if (btn.dataset.newBreed !== undefined) draw({ isAdding: true });
      else if (btn.dataset.addBreed !== undefined) add();
      else choose(chosen.value);
    });
    box.addEventListener('keydown', (e) => {
      if (e.target !== typed()) return;
      if (e.key === 'Enter') {
        e.preventDefault(); // Enter must not save the cat
        add();
      } else if (e.key === 'Escape') {
        choose(chosen.value);
      }
    });
    draw();
    return () => (typed() && typed().value.trim() ? add() : true);
  }

  async function renderModals() {
    const slot = document.getElementById('cat-modal-slot');
    if (!slot) return;

    if (showLitterModal) {
      const l = editingLitter;
      let selectedMother = l && l.mother_id ? String(l.mother_id) : '';
      let selectedFather = l && l.father_id ? String(l.father_id) : '';
      const motherCandidates = cachedCats.filter((c) => c.sex !== 'Male' || String(c.id) === selectedMother);
      const fatherCandidates = cachedCats.filter((c) => c.sex !== 'Female' || String(c.id) === selectedFather);

      const renderParentPicker = (role, label, selectedVal, list) => {
        const chosen = list.find((c) => String(c.id) === selectedVal) || null;
        return `
          <div class="field">
            <label>${label}</label>
            <div class="res-picker-wrap" data-parent-picker="${role}" style="width:100%;">
              <button type="button" class="res-picker-trigger" data-parent-trigger="${role}" style="width:100%; margin-left:0; padding:8px 11px; border:1px solid #DCD2C1; background:#FFFFFF; border-radius:8px;">
                <span style="display:inline-flex; align-items:center; gap:8px; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                  ${chosen
                    ? `<span class="res-picker-thumb" style="width:22px; height:22px; font-size:11px; border-radius:6px;">${catThumb(chosen)}</span><span>${esc(chosen.name)} <span class="muted" style="font-weight:400;">(${esc(chosen.cat_code)})</span></span>`
                    : `<span class="muted" style="font-weight:500;">Unlinked / Unknown</span>`}
                </span>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
              </button>
              <div class="res-picker-menu" data-parent-menu="${role}" style="display:none; left:0; width:100%;">
                <div class="res-picker-search">
                  <div class="res-input-icon-wrap">
                    ${CAT_ICONS.search}
                    <input type="text" data-parent-search="${role}" placeholder="Search cat name or code..." autocomplete="off" />
                  </div>
                </div>
                <div class="res-picker-list" data-parent-list="${role}">
                  <button type="button" class="res-picker-option ${selectedVal === '' ? 'active' : ''}" data-parent-opt="${role}" data-val="">
                    <span class="res-picker-thumb" style="background:#EAE4D9; color:#57534E;">&mdash;</span>
                    <span class="res-picker-info">
                      <div class="res-picker-name">Unlinked / Unknown</div>
                    </span>
                  </button>
                  ${list.map((c) => `
                    <button type="button" class="res-picker-option ${selectedVal === String(c.id) ? 'active' : ''}" data-parent-opt="${role}" data-val="${c.id}" data-search="${esc(`${c.name} ${c.cat_code} ${breedLabel(c.breed_name)}`.toLowerCase())}">
                      <span class="res-picker-thumb">
                        ${catThumb(c)}
                      </span>
                      <span class="res-picker-info">
                        <div class="res-picker-name">${esc(c.name)} <span class="muted" style="font-weight:400;">(${esc(c.cat_code)})</span></div>
                        <div class="res-picker-meta">${esc(breedLabel(c.breed_name))}${c.sex ? ` &middot; ${esc(c.sex)}` : ''}</div>
                      </span>
                    </button>
                  `).join('')}
                </div>
              </div>
            </div>
          </div>
        `;
      };

      slot.innerHTML = `
        <div class="modal-backdrop">
          <div class="modal-box">
            <div class="modal-header">
              <div class="cat-modal-title-wrap">
                <span class="cat-modal-badge">${CAT_ICONS.cat}</span>
                <h2 style="font-size:23px; margin:0;">${l ? `Edit Litter — ${esc(l.litter_name)}` : 'Create Litter Group'}</h2>
              </div>
              <button type="button" id="close-litter-modal" class="btn btn-quiet btn-sm">Close</button>
            </div>
            <form id="litter-modal-form">
              <input type="hidden" id="lit-mother" value="${esc(selectedMother)}" />
              <input type="hidden" id="lit-father" value="${esc(selectedFather)}" />
              <div class="form-grid">
                <div class="field">
                  <label for="lit-name">Litter Name *</label>
                  <div class="res-input-icon-wrap">
                    ${CAT_ICONS.tag}
                    <input type="text" id="lit-name" required value="${l ? esc(l.litter_name) : ''}" placeholder="e.g., Spring Fold Litter" />
                  </div>
                </div>
                <div class="field">
                  <label>Litter Date *</label>
                  ${renderEditorialDateField({ id: 'lit-date', value: l ? l.litter_date : todayLocal() })}
                </div>
                ${renderIconPicker('lit-icon', l ? l.icon : '')}

                <div class="field full">
                  <label for="lit-breeds">Breed of Parents (Optional)</label>
                  <div class="res-input-icon-wrap">
                    ${CAT_ICONS.sparkles}
                    <input type="text" id="lit-breeds" value="${l ? esc(l.parent_breeds) : ''}" placeholder="e.g., Scottish Fold x Munchkin" />
                  </div>
                </div>

                ${renderParentPicker('mother', 'Mother Cat (Optional)', selectedMother, motherCandidates)}
                ${renderParentPicker('father', 'Father Cat (Optional)', selectedFather, fatherCandidates)}

                <div class="field full">
                  <label for="lit-notes">Notes</label>
                  <div class="res-input-icon-wrap">
                    ${CAT_ICONS.note}
                    <input type="text" id="lit-notes" value="${l ? esc(l.notes || '') : ''}" placeholder="Optional litter notes" />
                  </div>
                </div>
              </div>
              <div style="margin-top:20px; display:flex; gap:10px;">
                <button type="submit" class="btn btn-primary res-icon-btn">${CAT_ICONS.check}<span>${l ? 'Update Litter' : 'Create Litter'}</span></button>
              </div>
            </form>
          </div>
        </div>
      `;

      animateEl(slot.querySelector('.modal-box'), [
        { opacity: 0, transform: 'translateY(8px) scale(0.98)' },
        { opacity: 1, transform: 'translateY(0) scale(1)' }
      ], { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });

      bindIconPicker(slot);
      mountEditorialCalendar({ id: 'lit-date', maxIso: todayLocal() });

      ['mother', 'father'].forEach((role) => {
        const trigger = slot.querySelector(`[data-parent-trigger="${role}"]`);
        const menu = slot.querySelector(`[data-parent-menu="${role}"]`);
        const search = slot.querySelector(`[data-parent-search="${role}"]`);
        const listEl = slot.querySelector(`[data-parent-list="${role}"]`);
        const hiddenInput = document.getElementById(role === 'mother' ? 'lit-mother' : 'lit-father');
        if (!trigger || !menu) return;

        trigger.addEventListener('click', (e) => {
          e.stopPropagation();
          const isOpen = menu.style.display === 'block';
          slot.querySelectorAll('[data-parent-menu]').forEach((m) => { m.style.display = 'none'; });
          slot.querySelectorAll('[data-parent-trigger]').forEach((t) => t.classList.remove('open'));
          if (!isOpen) {
            menu.style.display = 'block';
            trigger.classList.add('open');
            animateEl(menu, [{ opacity: 0, transform: 'translateY(-5px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 160, easing: 'ease-out' });
            if (search) {
              search.value = '';
              listEl.querySelectorAll('[data-parent-opt]').forEach((o) => { o.style.display = 'flex'; });
              search.focus();
            }
          }
        });

        if (search) {
          search.addEventListener('click', (e) => e.stopPropagation());
          search.addEventListener('input', () => {
            const q = search.value.trim().toLowerCase();
            listEl.querySelectorAll('[data-parent-opt]').forEach((opt) => {
              const hay = opt.dataset.search || '';
              opt.style.display = !q || opt.dataset.val === '' || hay.includes(q) ? 'flex' : 'none';
            });
          });
        }

        listEl.querySelectorAll(`[data-parent-opt="${role}"]`).forEach((opt) => {
          opt.addEventListener('click', (e) => {
            e.stopPropagation();
            const val = opt.dataset.val;
            if (hiddenInput) hiddenInput.value = val;
            listEl.querySelectorAll(`[data-parent-opt="${role}"]`).forEach((o) => o.classList.remove('active'));
            opt.classList.add('active');
            const labelSpan = trigger.querySelector('span');
            if (labelSpan) {
              if (!val) {
                labelSpan.innerHTML = '<span class="muted" style="font-weight:500;">Unlinked / Unknown</span>';
              } else {
                const chosen = cachedCats.find((c) => String(c.id) === val);
                if (chosen) {
                  labelSpan.innerHTML = `<span class="res-picker-thumb" style="width:22px; height:22px; font-size:11px; border-radius:6px;">${catThumb(chosen)}</span><span>${esc(chosen.name)} <span class="muted" style="font-weight:400;">(${esc(chosen.cat_code)})</span></span>`;
                }
              }
            }
            menu.style.display = 'none';
            trigger.classList.remove('open');
          });
        });
      });

      slot.querySelector('.modal-box').addEventListener('click', () => {
        slot.querySelectorAll('[data-parent-menu]').forEach((m) => { m.style.display = 'none'; });
        slot.querySelectorAll('[data-parent-trigger]').forEach((t) => t.classList.remove('open'));
      });

      document.getElementById('close-litter-modal').addEventListener('click', () => {
        showLitterModal = false;
        editingLitter = null;
        renderModals();
      });

      document.getElementById('litter-modal-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const body = {
          litter_name: document.getElementById('lit-name').value.trim(),
          litter_date: document.getElementById('lit-date').value,
          parent_breeds: document.getElementById('lit-breeds').value.trim(),
          mother_id: document.getElementById('lit-mother').value || null,
          father_id: document.getElementById('lit-father').value || null,
          notes: document.getElementById('lit-notes').value.trim(),
          icon: document.getElementById('lit-icon').value
        };
        try {
          if (l) {
            await apiFetch(`/api/owner/litters/${l.id}`, { method: 'PATCH', body });
            feedback = { ok: true, msg: 'Litter group updated.' };
          } else {
            await apiFetch('/api/owner/litters', { method: 'POST', body });
            feedback = { ok: true, msg: 'Litter group created.' };
          }
          showLitterModal = false;
          editingLitter = null;
          await fetchData();
        } catch (err) {
          feedback = { ok: false, msg: err.message };
          showLitterModal = false;
        }
        render();
      });
      return;
    }

    if (showCatModal) {
      const c = editingCat;
      const isReserved = Boolean(c && c.status === 'Reserved');
      const selectedLitter = c ? (c.litter_id ? String(c.litter_id) : '') : (presetLitterId ? String(presetLitterId) : '');
      const selectedBreed = c ? String(c.breed_id ?? '') : '';
      const selectedStatus = c ? c.status : 'Available';
      const selectedSex = c ? (c.sex || '') : '';
      const statusOpts = [
        { val: 'Available', label: 'Available', icon: CAT_ICONS.check, cls: 'forest' },
        { val: 'Adult', label: 'Adult', icon: CAT_ICONS.star, cls: '' },
        { val: 'Rehomed', label: 'Rehomed', icon: CAT_ICONS.home, cls: '' },
        ...(isReserved ? [{ val: 'Reserved', label: 'Reserved', icon: CAT_ICONS.lock, cls: '' }] : [])
      ];

      slot.innerHTML = `
        <div class="modal-backdrop">
          <div class="modal-box">
            <div class="modal-header">
              <div class="cat-modal-title-wrap">
                <span class="cat-modal-badge">${CAT_ICONS.cat}</span>
                <h2 style="font-size:23px; margin:0;">${c ? `Edit ${esc(c.name)}` : 'Add Cat / Kitten'}</h2>
              </div>
              <button type="button" id="close-cat-modal" class="btn btn-quiet btn-sm">Close</button>
            </div>
            <form id="cat-modal-form">
              <input type="hidden" id="cat-breed" value="${esc(selectedBreed)}" />
              <input type="hidden" id="cat-status" value="${esc(selectedStatus)}" />
              <input type="hidden" id="cat-litter" value="${esc(selectedLitter)}" />
              <input type="hidden" id="cat-sex" value="${esc(selectedSex)}" />

              <div class="form-grid">
                <div class="field">
                  <label>Name *</label>
                  <div class="res-input-icon-wrap">
                    ${CAT_ICONS.cat}
                    <input type="text" id="cat-name" required value="${c ? esc(c.name) : ''}" placeholder="e.g., Waffles" />
                  </div>
                </div>
                <div class="field">
                  <label>Birth Date *</label>
                  ${renderEditorialDateField({ id: 'cat-dob', value: c ? c.birth_date : todayLocal() })}
                </div>

                <div class="field full">
                  <label>Breed (Optional)</label>
                  <div id="breed-choices" class="cat-choice-pills"></div>
                  <div id="breed-error" class="breed-error" style="display:none;"></div>
                </div>

                ${renderIconPicker('cat-icon', c ? c.icon : '')}

                <div class="field">
                  <label>Status${isReserved ? ' (Locked)' : ''}</label>
                  <div class="icon-opt-row" ${isReserved ? '' : 'data-radio-target="cat-status"'}>
                    ${statusOpts.map((opt) => `
                      <button type="button" class="icon-opt-btn ${opt.cls} ${selectedStatus === opt.val ? 'active' : ''}" data-val="${opt.val}" ${isReserved ? 'disabled' : ''}>
                        <span class="icon-opt-circle icon-opt-circle-sm">${opt.icon}</span>
                        <span class="icon-opt-label">${opt.label}</span>
                      </button>
                    `).join('')}
                  </div>
                </div>

                <div class="field">
                  <label>Sex</label>
                  <div class="icon-opt-row" data-radio-target="cat-sex">
                    <button type="button" class="icon-opt-btn forest ${selectedSex === 'Male' ? 'active' : ''}" data-val="Male">
                      <span class="icon-opt-circle icon-opt-circle-sm" style="font-size:16px; font-weight:700;">&#9794;</span>
                      <span class="icon-opt-label">Male</span>
                    </button>
                    <button type="button" class="icon-opt-btn ${selectedSex === 'Female' ? 'active' : ''}" data-val="Female">
                      <span class="icon-opt-circle icon-opt-circle-sm" style="font-size:16px; font-weight:700;">&#9792;</span>
                      <span class="icon-opt-label">Female</span>
                    </button>
                    <button type="button" class="icon-opt-btn ${selectedSex === '' ? 'active' : ''}" data-val="">
                      <span class="icon-opt-circle icon-opt-circle-sm">${CAT_ICONS.minus}</span>
                      <span class="icon-opt-label">Any</span>
                    </button>
                  </div>
                </div>

                <div class="field full">
                  <label>Litter Group</label>
                  <div class="cat-choice-pills" data-pill-target="cat-litter">
                    <button type="button" class="cat-choice-pill ${selectedLitter === '' ? 'active' : ''}" data-val="">
                      <span>None (Adult / Individual)</span>
                    </button>
                    ${cachedLitters.map((l) => `
                      <button type="button" class="cat-choice-pill ${selectedLitter === String(l.id) ? 'active' : ''}" data-val="${l.id}">
                        ${catIconSrc(l.icon) ? `<img src="${catIconSrc(l.icon)}" alt="" />` : CAT_ICONS.cat}<span>${esc(l.litter_name)}</span>
                      </button>
                    `).join('')}
                  </div>
                </div>

                <div class="field">
                  <label>Private Price (PHP)${isReserved ? ' — Locked' : ''}</label>
                  <div class="money-quick-row">
                    <input type="number" step="0.01" min="0" id="cat-price" ${isReserved ? 'disabled' : ''} value="${c && c.price_php !== null ? esc(c.price_php) : ''}" placeholder="Hidden on shared card" />
                    <button type="button" class="money-mult-btn" data-mult-target="cat-price" data-mult="100" ${isReserved ? 'disabled' : ''}>00</button>
                    <button type="button" class="money-mult-btn" data-mult-target="cat-price" data-mult="1000" ${isReserved ? 'disabled' : ''}>000</button>
                  </div>
                </div>
                <div class="field">
                  <label>Color / Coat</label>
                  <div class="res-input-icon-wrap">
                    ${CAT_ICONS.sparkles}
                    <input type="text" id="cat-color" value="${c ? esc(c.color) : ''}" placeholder="e.g., Cream Bicolor" />
                  </div>
                </div>
                <div class="field">
                  <label>Mother (or Unknown)</label>
                  <div class="res-input-icon-wrap">
                    ${CAT_ICONS.cat}
                    <input type="text" id="cat-mother-label" value="${c ? esc(c.mother_label) : 'Unknown'}" />
                  </div>
                </div>
                <div class="field">
                  <label>Father (or Unknown)</label>
                  <div class="res-input-icon-wrap">
                    ${CAT_ICONS.cat}
                    <input type="text" id="cat-father-label" value="${c ? esc(c.father_label) : 'Unknown'}" />
                  </div>
                </div>
                <div class="field full">
                  <label>Vaccination Status Summary *</label>
                  <div class="res-input-icon-wrap">
                    ${CAT_ICONS.shield}
                    <input type="text" id="cat-vacc" required value="${c ? esc(c.vaccination_summary) : ''}" placeholder="e.g., 1st 4-in-1 core vaccine completed" />
                  </div>
                </div>
                <div class="field">
                  <label>Deworming Summary</label>
                  <div class="res-input-icon-wrap">
                    ${CAT_ICONS.droplet}
                    <input type="text" id="cat-deworm" value="${c ? esc(c.deworming_summary) : ''}" />
                  </div>
                </div>
                <div class="field">
                  <label>Current Diet</label>
                  <div class="res-input-icon-wrap">
                    ${CAT_ICONS.heart}
                    <input type="text" id="cat-diet" value="${c ? esc(c.diet) : ''}" />
                  </div>
                </div>
                <div class="field">
                  <label>Pedigree Info</label>
                  <div class="res-input-icon-wrap">
                    ${CAT_ICONS.star}
                    <input type="text" id="cat-pedigree" value="${c ? esc(c.pedigree_info) : ''}" />
                  </div>
                </div>
                <div class="field">
                  <label>Registration Papers</label>
                  <div class="res-input-icon-wrap">
                    ${CAT_ICONS.note}
                    <input type="text" id="cat-papers" value="${c ? esc(c.registration_papers) : ''}" />
                  </div>
                </div>
                <div class="field full">
                  <label>Personality Description</label>
                  <textarea id="cat-personality">${c ? esc(c.personality) : ''}</textarea>
                </div>
                <div class="field full">
                  <label>Private Medical Notes (Never Shown Publicly)</label>
                  <textarea id="cat-medical">${c ? esc(c.medical_notes) : ''}</textarea>
                </div>
              </div>
              <div style="margin-top:20px; display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
                <div style="display:flex; gap:8px; flex-wrap:wrap;">
                  <button type="submit" class="btn btn-primary res-icon-btn">${CAT_ICONS.check}<span>${c ? 'Save Profile' : 'Create Profile'}</span></button>
                  ${c ? `<a href="/api/owner/cats/${c.id}/export?format=html" target="_blank" rel="noopener" class="btn btn-outline btn-sm res-icon-btn">${CAT_ICONS.download}<span>Export Sheet</span></a>` : ''}
                  ${c && c.photo_path ? `<button type="button" id="modal-crop-photo" class="btn btn-quiet btn-sm">Crop Photo</button>
                    <button type="button" id="modal-remove-photo" class="btn btn-quiet btn-sm">Remove Photo</button>` : ''}
                </div>
                ${c && !isReserved ? `<button type="button" id="modal-del-cat" class="btn btn-danger btn-sm" style="margin-left:auto;">Delete Cat</button>` : ''}
              </div>
            </form>
          </div>
        </div>
      `;

      animateEl(slot.querySelector('.modal-box'), [
        { opacity: 0, transform: 'translateY(8px) scale(0.98)' },
        { opacity: 1, transform: 'translateY(0) scale(1)' }
      ], { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });

      slot.querySelectorAll('[data-radio-target]').forEach((group) => {
        const targetId = group.dataset.radioTarget;
        group.querySelectorAll('.icon-opt-btn').forEach((btn) => {
          btn.addEventListener('click', () => {
            group.querySelectorAll('.icon-opt-btn').forEach((b) => b.classList.remove('active'));
            btn.classList.add('active');
            const circle = btn.querySelector('.icon-opt-circle');
            animateEl(circle, [
              { transform: 'scale(0.9)' },
              { transform: 'scale(1.06)' },
              { transform: 'scale(1)' }
            ], { duration: 190, easing: 'ease-out' });
            const input = document.getElementById(targetId);
            if (input) input.value = btn.dataset.val;
          });
        });
      });

      slot.querySelectorAll('[data-pill-target]').forEach((group) => {
        const targetId = group.dataset.pillTarget;
        group.querySelectorAll('.cat-choice-pill').forEach((btn) => {
          btn.addEventListener('click', () => {
            group.querySelectorAll('.cat-choice-pill').forEach((b) => b.classList.remove('active'));
            btn.classList.add('active');
            const input = document.getElementById(targetId);
            if (input) input.value = btn.dataset.val;
          });
        });
      });

      const saveTypedBreed = bindBreedChoices();

      slot.querySelectorAll('.money-mult-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const input = document.getElementById(btn.dataset.multTarget);
          if (!input) return;
          const mult = Number(btn.dataset.mult || 1);
          const cur = parseFloat(input.value);
          const nextVal = Number.isFinite(cur) && cur > 0 ? Math.round(cur * mult * 100) / 100 : mult;
          input.value = String(nextVal);
          input.focus();
          animateEl(input, [
            { transform: 'scale(1)' },
            { transform: 'scale(1.03)' },
            { transform: 'scale(1)' }
          ], { duration: 180, easing: 'ease-out' });
        });
      });

      bindIconPicker(slot);
      mountEditorialCalendar({ id: 'cat-dob', maxIso: todayLocal() });

      document.getElementById('close-cat-modal').addEventListener('click', () => {
        showCatModal = false;
        editingCat = null;
        presetLitterId = null;
        renderModals();
      });

      const cropBtn = document.getElementById('modal-crop-photo');
      if (cropBtn && c && c.photo_path) {
        cropBtn.addEventListener('click', () => {
          showCatModal = false;
          openPhotoEditorModal({
            slotEl: slot,
            source: c.photo_path,
            filename: `${c.name}.jpg`,
            catName: c.name,
            onConfirm: async ({ filename, data_base64 }) => {
              try {
                await apiFetch(`/api/owner/cats/${c.id}/photo`, {
                  method: 'POST',
                  body: { filename, data_base64 }
                });
                feedback = { ok: true, msg: 'Updated photo framing.' };
                await fetchData();
              } catch (err) {
                feedback = { ok: false, msg: err.message };
              }
              render();
            }
          });
        });
      }

      const removePhotoBtn = document.getElementById('modal-remove-photo');
      if (removePhotoBtn) {
        removePhotoBtn.addEventListener('click', async () => {
          if (!window.confirm(`Remove the photo of ${c.name}?`)) return;
          try {
            await apiFetch(`/api/owner/cats/${c.id}/photo`, { method: 'DELETE' });
            feedback = { ok: true, msg: `Removed the photo of ${c.name}.` };
            editingCat = null;
            await fetchData();
          } catch (err) {
            feedback = { ok: false, msg: err.message };
          }
          showCatModal = false;
          render();
        });
      }

      const delBtn = document.getElementById('modal-del-cat');
      if (delBtn && c) {
        delBtn.addEventListener('click', async () => {
          if (!window.confirm(`Delete cat profile "${c.name}"? (Blocked if this cat has reservation history.)`)) return;
          try {
            await apiFetch(`/api/owner/cats/${c.id}`, { method: 'DELETE' });
            feedback = { ok: true, msg: `Deleted profile "${c.name}".` };
            showCatModal = false;
            editingCat = null;
            await fetchData();
          } catch (err) {
            feedback = { ok: false, msg: err.message };
            showCatModal = false;
          }
          render();
        });
      }

      document.getElementById('cat-modal-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!(await saveTypedBreed())) return;
        const payload = {
          name: document.getElementById('cat-name').value.trim(),
          breed_id: Number(document.getElementById('cat-breed').value) || null,
          birth_date: document.getElementById('cat-dob').value,
          litter_id: document.getElementById('cat-litter').value ? Number(document.getElementById('cat-litter').value) : null,
          icon: document.getElementById('cat-icon').value,
          color: document.getElementById('cat-color').value.trim(),
          sex: document.getElementById('cat-sex').value,
          mother_label: document.getElementById('cat-mother-label').value.trim() || 'Unknown',
          father_label: document.getElementById('cat-father-label').value.trim() || 'Unknown',
          vaccination_summary: document.getElementById('cat-vacc').value.trim(),
          deworming_summary: document.getElementById('cat-deworm').value.trim(),
          diet: document.getElementById('cat-diet').value.trim(),
          pedigree_info: document.getElementById('cat-pedigree').value.trim(),
          registration_papers: document.getElementById('cat-papers').value.trim(),
          personality: document.getElementById('cat-personality').value.trim(),
          medical_notes: document.getElementById('cat-medical').value.trim()
        };
        if (!isReserved) {
          payload.status = document.getElementById('cat-status').value;
          const rawP = document.getElementById('cat-price').value;
          payload.price_php = rawP === '' ? null : Number(rawP);
        }

        try {
          if (c) {
            await apiFetch(`/api/owner/cats/${c.id}`, { method: 'PATCH', body: payload });
            feedback = { ok: true, msg: `Updated ${payload.name}.` };
            await refreshAuth(); // a new status can add or remove health alerts
          } else {
            await apiFetch('/api/owner/cats', { method: 'POST', body: payload });
            feedback = { ok: true, msg: `Created profile for ${payload.name}.` };
          }
          showCatModal = false;
          editingCat = null;
          presetLitterId = null;
          await fetchData();
        } catch (err) {
          feedback = { ok: false, msg: err.message };
          showCatModal = false;
        }
        render();
      });
      return;
    }

    if (healthModalCat) {
      const resLogs = await apiFetch(`/api/owner/cats/${healthModalCat.id}/health`);
      const logs = resLogs.logs || [];
      const eh = editingHealthLog;
      const selectedType = eh ? eh.log_type : 'Vaccination';
      slot.innerHTML = `
        <div class="modal-backdrop">
          <div class="modal-box">
            <div class="modal-header">
              <div class="cat-modal-title-wrap">
                <span class="cat-modal-badge">${CAT_ICONS.heart}</span>
                <h2 style="font-size:23px; margin:0;">Health Schedule — ${esc(healthModalCat.name)}</h2>
              </div>
              <button type="button" id="close-health-modal" class="btn btn-quiet btn-sm">Close</button>
            </div>
            <form id="health-log-form" class="form-panel">
              <input type="hidden" id="hl-type" value="${esc(selectedType)}" />
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
                <strong>${eh ? `Edit Entry #${eh.id}` : 'Add Health Entry'}</strong>
                ${eh ? '<button type="button" id="cancel-edit-hl" class="btn btn-quiet btn-sm">Cancel Edit</button>' : ''}
              </div>
              <div class="form-grid">
                <div class="field full">
                  <label>Type</label>
                  <div class="icon-opt-row" data-radio-target="hl-type">
                    <button type="button" class="icon-opt-btn forest ${selectedType === 'Vaccination' ? 'active' : ''}" data-val="Vaccination">
                      <span class="icon-opt-circle icon-opt-circle-sm">${CAT_ICONS.shield}</span>
                      <span class="icon-opt-label">Vaccination</span>
                    </button>
                    <button type="button" class="icon-opt-btn ${selectedType === 'Deworming' ? 'active' : ''}" data-val="Deworming">
                      <span class="icon-opt-circle icon-opt-circle-sm">${CAT_ICONS.droplet}</span>
                      <span class="icon-opt-label">Deworming</span>
                    </button>
                    <button type="button" class="icon-opt-btn ${selectedType === 'Vet Checkup' ? 'active' : ''}" data-val="Vet Checkup">
                      <span class="icon-opt-circle icon-opt-circle-sm">${CAT_ICONS.heart}</span>
                      <span class="icon-opt-label">Vet Checkup</span>
                    </button>
                  </div>
                </div>
                <div class="field full">
                  <label>Title *</label>
                  <div class="res-input-icon-wrap">
                    ${CAT_ICONS.tag}
                    <input type="text" id="hl-title" required value="${eh ? esc(eh.title) : ''}" placeholder="e.g., 4-in-1 Core Booster" />
                  </div>
                </div>
                <div class="field">
                  <label>Administered Date *</label>
                  ${renderEditorialDateField({ id: 'hl-date', value: eh ? eh.administered_date : todayLocal() })}
                </div>
                <div class="field">
                  <label>Next Due Date (Optional Reminder)</label>
                  ${renderEditorialDateField({ id: 'hl-due', value: eh && eh.next_due_date ? eh.next_due_date : '', placeholder: 'Optional reminder date' })}
                </div>
                <div class="field full">
                  <label>Notes</label>
                  <div class="res-input-icon-wrap">
                    ${CAT_ICONS.note}
                    <input type="text" id="hl-notes" value="${eh ? esc(eh.notes || '') : ''}" placeholder="Optional vet notes" />
                  </div>
                </div>
              </div>
              <button type="submit" class="btn btn-primary btn-sm res-icon-btn" style="margin-top:14px;">${CAT_ICONS.check}<span>${eh ? 'Save Changes' : 'Log Health Entry'}</span></button>
            </form>

            <div class="table-wrap">
              <table>
                <thead><tr><th>Type</th><th>Title</th><th>Date</th><th>Next Due</th><th>Notes</th><th>Actions</th></tr></thead>
                <tbody>
                  ${logs.map((l) => `
                    <tr>
                      <td>${esc(l.log_type)}</td>
                      <td>${esc(l.title)}</td>
                      <td class="tabular">${esc(l.administered_date)}</td>
                      <td class="tabular">${esc(l.next_due_date || '—')}</td>
                      <td class="muted">${esc(l.notes || '—')}</td>
                      <td>
                        <div class="tx-actions">
                          <button type="button" class="btn btn-quiet btn-sm edit-hl-btn" data-lid="${l.id}">Edit</button>
                          <button type="button" class="btn btn-danger btn-sm del-hl-btn" data-lid="${l.id}">Delete</button>
                        </div>
                      </td>
                    </tr>
                  `).join('') || '<tr><td colspan="6" class="muted">No health logs recorded yet.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;

      animateEl(slot.querySelector('.modal-box'), [
        { opacity: 0, transform: 'translateY(8px) scale(0.98)' },
        { opacity: 1, transform: 'translateY(0) scale(1)' }
      ], { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });

      slot.querySelectorAll('[data-radio-target]').forEach((group) => {
        const targetId = group.dataset.radioTarget;
        group.querySelectorAll('.icon-opt-btn').forEach((btn) => {
          btn.addEventListener('click', () => {
            group.querySelectorAll('.icon-opt-btn').forEach((b) => b.classList.remove('active'));
            btn.classList.add('active');
            const circle = btn.querySelector('.icon-opt-circle');
            animateEl(circle, [
              { transform: 'scale(0.9)' },
              { transform: 'scale(1.06)' },
              { transform: 'scale(1)' }
            ], { duration: 190, easing: 'ease-out' });
            const input = document.getElementById(targetId);
            if (input) input.value = btn.dataset.val;
          });
        });
      });

      mountEditorialCalendar({ id: 'hl-date', minIso: healthModalCat.birth_date, maxIso: todayLocal() });
      mountEditorialCalendar({ id: 'hl-due', allowClear: true, placeholder: 'Optional reminder date' });

      document.getElementById('close-health-modal').addEventListener('click', () => {
        healthModalCat = null;
        editingHealthLog = null;
        renderModals();
      });
      if (eh) {
        document.getElementById('cancel-edit-hl').addEventListener('click', () => {
          editingHealthLog = null;
          renderModals();
        });
      }
      slot.querySelectorAll('.edit-hl-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          editingHealthLog = logs.find((l) => l.id === Number(btn.dataset.lid)) || null;
          renderModals();
        });
      });
      slot.querySelectorAll('.del-hl-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await apiFetch(`/api/owner/cats/${healthModalCat.id}/health/${btn.dataset.lid}`, { method: 'DELETE' });
            if (editingHealthLog && editingHealthLog.id === Number(btn.dataset.lid)) {
              editingHealthLog = null;
            }
            await fetchData();
            await renderModals();
          } catch (err) {
            feedback = { ok: false, msg: err.message };
            healthModalCat = null;
            editingHealthLog = null;
            render();
          }
        });
      });
      document.getElementById('health-log-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const body = {
          log_type: document.getElementById('hl-type').value,
          title: document.getElementById('hl-title').value.trim(),
          administered_date: document.getElementById('hl-date').value,
          next_due_date: document.getElementById('hl-due').value || null,
          notes: document.getElementById('hl-notes').value.trim()
        };
        try {
          if (eh) {
            await apiFetch(`/api/owner/cats/${healthModalCat.id}/health/${eh.id}`, { method: 'PATCH', body });
            editingHealthLog = null;
          } else {
            await apiFetch(`/api/owner/cats/${healthModalCat.id}/health`, { method: 'POST', body });
          }
          await fetchData();
          await renderModals();
        } catch (err) {
          feedback = { ok: false, msg: err.message };
          healthModalCat = null;
          editingHealthLog = null;
          render();
        }
      });
      return;
    }

    slot.innerHTML = '';
  }

  await fetchData();
  render({ animateHeadline: true });
}
