import { apiFetch, esc, formatPhp } from './api.js';
import { askConfirm, clearLayerError, openLayer, showLayerError, toast } from './layers.js';

export const FINANCES = '/api/owner/finances';
export const EXPENSE_CATEGORIES = [
  'Food - Wet', 'Food - Dry', 'Food - Treats', 'Potty Litter', 'Vet Care',
  'Cleaning Supplies', 'Grooming Items', 'Registration Papers', 'Buyer Freebies',
  'Refund', 'Other Expense'
];
export const INCOME_CATEGORIES = ['Reservation Fee', 'Full Payment', 'Installment', 'Other Income'];

const PAGES = [
  ['', 'Overview'], ['/accounts', 'Accounts'], ['/budgets', 'Budgets'], ['/planned', 'Planned'],
  ['/goals', 'Goals'], ['/debts', 'Debts'], ['/reports', 'Reports']
];

export function renderFinanceTabs() {
  const here = window.location.pathname;
  return `
    <nav class="finance-tabs" aria-label="Finances">
      ${PAGES.map(([path, label]) => {
        const href = `/owner/finances${path}`;
        const active = here === href || (path === '' && here === '/owner');
        return `<a href="${href}" data-link="${href}" ${active ? 'aria-current="page"' : ''}>${label}</a>`;
      }).join('')}
    </nav>`;
}

/** On a phone the tabs scroll sideways, so bring the current one into view. */
export function showCurrentTab(root) {
  const tabs = root.querySelector('.finance-tabs');
  const current = tabs?.querySelector('[aria-current]');
  if (!current) return;
  const center = () => { tabs.scrollLeft = current.offsetLeft - tabs.offsetLeft - (tabs.clientWidth - current.offsetWidth) / 2; };
  center();
  // Widths change once the web font arrives
  document.fonts.ready.then(center);
}

export const signedMoney = (value) => `<span class="${value < 0 ? 'negative' : ''}">${esc(formatPhp(value))}</span>`;

export function renderChips(name, options, selected) {
  return options.map(({ value, label }) => {
    const on = selected.includes(value);
    return `<button type="button" class="chip ${on ? 'active' : ''}" data-chip="${name}" data-value="${esc(value)}" aria-pressed="${on}">${esc(label)}</button>`;
  }).join('');
}

/** Lets a row of chips be switched on and off. Returns a function that reads the chosen values. */
export function bindChips(root, name, { multiple = false, onChange = () => {} } = {}) {
  const chips = [...root.querySelectorAll(`[data-chip="${name}"]`)];
  const read = () => chips.filter((c) => c.getAttribute('aria-pressed') === 'true').map((c) => c.dataset.value);
  chips.forEach((chip) => chip.addEventListener('click', () => {
    chips.forEach((c) => {
      const on = c === chip ? !multiple || c.getAttribute('aria-pressed') !== 'true' : multiple && c.getAttribute('aria-pressed') === 'true';
      c.setAttribute('aria-pressed', String(on));
      c.classList.toggle('active', on);
    });
    onChange(read());
  }));
  return read;
}

/** A pop-up with a form. `onSubmit` may throw; its message is shown above the fields. */
export function openForm({ title, fields, submitLabel = 'Save', onSubmit, onReady = () => {} }) {
  const layer = openLayer({
    title,
    body: `
      <form>
        ${fields}
        <div class="layer-buttons"><button type="submit" class="btn btn-primary">${esc(submitLabel)}</button></div>
      </form>`
  });
  const form = layer.body.querySelector('form');
  const button = form.querySelector('[type="submit"]');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearLayerError(layer);
    button.disabled = true;
    try {
      const message = await onSubmit(new FormData(form), layer);
      layer.close();
      if (message) toast(message);
    } catch (err) {
      showLayerError(layer, err.message);
      button.disabled = false;
    }
  });
  onReady(form, layer);
  return layer;
}

/** Asks first when `confirm` is given, sends the request, then reports how it went. */
export async function act({ url, method = 'POST', body, confirm = null, message, done }) {
  if (confirm && !(await askConfirm(confirm))) return;
  try {
    await apiFetch(`${FINANCES}${url}`, { method, body: method === 'DELETE' ? undefined : body || {} });
    if (message) toast(message);
    done();
  } catch (err) {
    toast(err.message, true);
  }
}
