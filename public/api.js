// ---------- Requests ----------

let csrfToken = null;
export const setCsrfToken = (token) => { csrfToken = token || null; };

/** A fresh id for one thing the owner means to save. Sending the same id again never saves it twice. */
export function newKey() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // randomUUID is missing on plain http addresses other than localhost
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map((n) => n.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const RETRY_AFTER_MS = [800, 2000, 4000];
const LOST_ANSWER = new Set([502, 503, 504]);

function failure(message, props) {
  return Object.assign(new Error(message), props);
}

async function send(url, method, body, headers) {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: { ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (res.ok) return data;
  const signedOut = res.status === 401 && !url.startsWith('/api/auth/');
  throw failure(signedOut ? 'You are signed out. Sign in again in another tab, then try again here. What you typed is kept.' : data?.error || `Request failed (${res.status})`, {
    status: res.status, code: data?.code || '', fields: data?.field_errors || {}, details: data?.details || {}, requestId: data?.request_id || ''
  });
}

/**
 * One request to the server. A save carries `key`; pass the same key again to repeat the same save.
 * When the answer to a save gets lost, it asks again with the same key, so nothing is recorded twice,
 * and calls `onChecking` while it does.
 */
export async function apiFetch(url, { method = 'GET', body, key = newKey(), onChecking = () => {} } = {}) {
  if (method === 'GET') return send(url, method, undefined, {});
  const repeatable = url.startsWith('/api/owner/');
  let renewed = false;
  for (let attempt = 0; ; attempt++) {
    try {
      return await send(url, method, body ?? {}, { 'Idempotency-Key': key, ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}) });
    } catch (err) {
      if (err.code === 'CSRF' && !renewed) {
        // The session was renewed in another tab
        renewed = true;
        setCsrfToken((await send('/api/auth/me', 'GET', undefined, {})).csrf_token);
        continue;
      }
      const lost = err.status === undefined || LOST_ANSWER.has(err.status);
      if (!lost) throw err;
      if (!repeatable || attempt === RETRY_AFTER_MS.length) {
        throw failure(repeatable
          ? 'We could not confirm whether this was saved. Check your connection, then try again here. It will not be saved twice.'
          : 'The server could not be reached. Check your connection and try again.', { status: 0, code: 'UNKNOWN_SAVE', fields: {}, details: {} });
      }
      onChecking();
      await wait(RETRY_AFTER_MS[attempt]);
    }
  }
}

export function esc(val) {
  return String(val ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Saves a file from the server. Unlike a plain link, a refusal is reported instead of replacing the page. */
export async function download(url) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'The file could not be prepared.');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(await res.blob());
  link.download = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || 'furvice-export';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// ---------- Money and dates ----------

let hideAmounts = false;
let accountId = null;
let timezone;
export const HIDDEN = '₱•••';

/** Applies the owner's own choices to everything that is drawn after this. */
export function usePreferences(preferences) {
  hideAmounts = Boolean(preferences?.hide_amounts);
  timezone = preferences?.timezone;
  accountId = preferences?.current_account_id ?? null;
}

/** The account the owner is looking at, or null for all of them. Pass one to remember it. */
export function currentAccount(id) {
  if (id !== undefined) accountId = id;
  return accountId;
}
export const amountsHidden = () => hideAmounts;

/** The amount itself, for text the owner is typing or has asked to see. */
export function exactPhp(amount) {
  const num = Number(amount || 0);
  return `${num < 0 ? '-' : ''}₱${Math.abs(num).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export const formatPhp = (amount) => (hideAmounts ? HIDDEN : exactPhp(amount));

/** Hides amounts inside a sentence that came from the server. */
export const maskAmounts = (text) => (hideAmounts ? String(text ?? '').replace(/-?₱[\d,]+(\.\d+)?/g, HIDDEN) : String(text ?? ''));

/** Today where the cattery is, which may differ from the device. */
export function todayLocal() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function nowTime() {
  return new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
}

export function shiftDate(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

// Money is typed as plain text ("1,250.50"), so there are no up/down steppers.
export const MONEY_INPUT = 'type="text" inputmode="decimal" autocomplete="off" pattern="[0-9,]*([.][0-9]{1,2})?" title="Numbers only, for example 1250 or 1,250.50"';

export function parseMoney(raw) {
  const text = String(raw ?? '').replace(/[,\s₱]/g, '');
  return text === '' ? null : Number(text);
}

export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-05-04" becomes "4 May 2026", and "2026-05" becomes "May 2026" */
export function formatDate(iso) {
  const [y, m, d] = String(iso || '').split('-').map(Number);
  if (!y || !m) return '';
  return `${d ? `${d} ` : ''}${SHORT_MONTHS[m - 1]} ${y}`;
}

/** "Today", "Tomorrow", "Yesterday", or the date. */
export function nearDate(iso, today = todayLocal()) {
  if (iso === today) return 'Today';
  if (iso === shiftDate(today, 1)) return 'Tomorrow';
  if (iso === shiftDate(today, -1)) return 'Yesterday';
  return formatDate(iso);
}

/** A saved UTC time shown in the owner's time zone. */
export function formatInstant(iso) {
  return iso ? new Intl.DateTimeFormat('en-GB', { timeZone: timezone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '';
}

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function shortMonth(iso) {
  return SHORT_MONTHS[Number(iso.split('-')[1]) - 1];
}

export function getFlag(key) {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

export function saveFlag(key, on) {
  try {
    window.localStorage.setItem(key, on ? '1' : '0');
  } catch {
    // ignore storage restrictions
  }
}

export function renderSwitch(id, label, on) {
  return `<button type="button" class="switch" id="${id}" role="switch" aria-checked="${on ? 'true' : 'false'}"><span class="switch-track"></span>${label}</button>`;
}

// Small square used in lists and group cards
export function renderThumb(cat) {
  return cat.photo_path
    ? `<span class="thumb"><img src="${esc(cat.photo_path)}" alt="" loading="lazy" /></span>`
    : '<span class="thumb thumb-empty">No photo</span>';
}

export function renderPhotoBox(cat) {
  if (cat.photo_path) {
    return `<div class="photo-frame"><img src="${esc(cat.photo_path)}" alt="${esc(cat.name)}" /></div>`;
  }
  const label = cat.placeholder_label || `Photo Placeholder — ${cat.name} (${cat.breed_name || ''})`;
  return `<div class="photo-frame"><div class="photo-placeholder">${esc(label)}</div></div>`;
}

export function getSavedViewMode(key = 'furvice_view_mode') {
  try {
    return window.localStorage.getItem(key) === 'grid' ? 'grid' : 'list';
  } catch {
    return 'list';
  }
}

export function saveViewMode(mode, key = 'furvice_view_mode') {
  try {
    window.localStorage.setItem(key, mode === 'grid' ? 'grid' : 'list');
  } catch {
    // ignore storage restrictions
  }
}

export function renderViewToggleHtml(currentMode = 'list') {
  const isList = currentMode !== 'grid';
  return `
    <div class="view-toggle" role="group" aria-label="Layout view">
      <button type="button" class="view-toggle-btn ${isList ? 'active' : ''}" data-view-mode="list" aria-pressed="${isList ? 'true' : 'false'}" title="List view">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line x1="8" y1="6" x2="21" y2="6" />
          <line x1="8" y1="12" x2="21" y2="12" />
          <line x1="8" y1="18" x2="21" y2="18" />
          <line x1="3" y1="6" x2="3.01" y2="6" />
          <line x1="3" y1="12" x2="3.01" y2="12" />
          <line x1="3" y1="18" x2="3.01" y2="18" />
        </svg>
        <span>List</span>
      </button>
      <button type="button" class="view-toggle-btn ${!isList ? 'active' : ''}" data-view-mode="grid" aria-pressed="${!isList ? 'true' : 'false'}" title="Grid view">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="7" height="7" />
          <rect x="14" y="3" width="7" height="7" />
          <rect x="14" y="14" width="7" height="7" />
          <rect x="3" y="14" width="7" height="7" />
        </svg>
        <span>Grid</span>
      </button>
    </div>
  `;
}
