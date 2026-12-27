import { apiFetch, esc, formatPhp } from './api.js';
import { icon } from './icons.js';

export const FINANCES = '/api/owner/finances';
export const EXPENSE_CATEGORIES = [
  'Food - Wet', 'Food - Dry', 'Food - Treats', 'Potty Litter', 'Vet Care',
  'Cleaning Supplies', 'Grooming Items', 'Registration Papers', 'Buyer Freebies',
  'Refund', 'Other Expense'
];
export const INCOME_CATEGORIES = ['Reservation Fee', 'Full Payment', 'Installment', 'Other Income'];
export const GROUPING_MODES = ['One Cat', 'Group of Cats', 'All Cats', 'Unassigned'];

// ---------- How the owner likes categories to look. Records always keep the original name. ----------

let looks = new Map();

export async function loadCategoryLooks() {
  const { categories } = await apiFetch(`${FINANCES}/categories`);
  looks = new Map(categories.map((c) => [c.key, c]));
}
export const forgetCategoryLooks = () => { looks = new Map(); };
export const categoryName = (key) => looks.get(key)?.name || key || '';
export const categoryIcon = (key) => icon(looks.get(key)?.icon || key);
export const categoryColor = (key) => looks.get(key)?.color || null;
export const categoryOptions = (keys) => keys.map((key) => [key, categoryName(key)]);

// ---------- Pages ----------

const PAGES = [
  ['', 'Overview'], ['/ledger', 'Ledger'], ['/accounts', 'Accounts'], ['/budgets', 'Budgets'], ['/planned', 'Planned'],
  ['/goals', 'Goals'], ['/debts', 'Debts'], ['/reports', 'Reports']
];

export function renderFinanceTabs() {
  const here = window.location.pathname;
  return `
    <nav class="finance-tabs" aria-label="Finances">
      ${PAGES.map(([path, label]) => {
        const href = `/owner/finances${path}`;
        const active = path === '' ? here === href || here === '/owner' : here.startsWith(href);
        return `<a href="${href}" data-link="${href}" ${active ? 'aria-current="page"' : ''}>${label}</a>`;
      }).join('')}
    </nav>`;
}

/** On a phone the tabs scroll sideways, so bring the current one into view. */
export function showCurrentTab(root, selector = '.finance-tabs') {
  const tabs = root.querySelector(selector);
  const current = tabs?.querySelector('[aria-current]');
  if (!current) return;
  const center = () => { tabs.scrollLeft = current.offsetLeft - tabs.offsetLeft - (tabs.clientWidth - current.offsetWidth) / 2; };
  center();
  // Widths change once the web font arrives
  document.fonts.ready.then(center);
}

export const signedMoney = (value) => `<span class="${value < 0 ? 'negative' : ''}">${esc(formatPhp(value))}</span>`;
export const plainAmount = (value) => (value === null || value === undefined ? '' : String(value));
export const meter = (share, status = '') => `<span class="meter ${status}" aria-hidden="true"><span style="width:${Math.min(100, Math.max(0, share * 100)).toFixed(1)}%"></span></span>`;

/** "4 cats: Mochi, Miso..." for an entry or a ledger row. */
export function describeSharing(mode, names, groupName) {
  if (!mode || mode === 'Unassigned') return 'Unassigned';
  if (mode === 'One Cat') return names[0] || 'One cat';
  return `${mode === 'All Cats' ? 'All cats' : groupName || 'Deleted group'}: ${names.join(', ')}`;
}
