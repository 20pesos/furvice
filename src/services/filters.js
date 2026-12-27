import { fail, positiveId } from '../errors.js';
import { addDaysIso, isValidIsoDate, VALID_ALL_CATEGORIES, VALID_CAT_STATUSES, VALID_GROUPING_MODES } from '../validators.js';
import { SOURCES } from './sources.js';

// Filters arrive as query text or as a saved view, and are checked the same way in both cases.
// Date presets are kept by name and worked out on each use, so "Today" moves with the day.

export const DATE_PRESETS = {
  today: (today) => [today, today],
  last7: (today) => [addDaysIso(today, -6), today],
  last30: (today) => [addDaysIso(today, -29), today],
  week: (today) => [addDaysIso(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7)), today],
  month: (today) => [`${today.slice(0, 7)}-01`, today],
  year: (today) => [`${today.slice(0, 4)}-01-01`, today],
  all: () => [null, null],
  custom: null
};

const oneOf = (allowed) => (raw, key) => (allowed.includes(raw) ? raw : fail(`Unknown value for the filter "${key}".`));
const listOf = (check) => (raw, key) => {
  const items = Array.isArray(raw) ? raw : String(raw).split(',');
  if (items.length > 100) fail('That filter has too many choices.');
  return [...new Set(items.map((item) => check(typeof item === 'string' ? item.trim() : item, key)))];
};
const id = (raw, key) => positiveId(raw) || fail(`Unknown value for the filter "${key}".`);
const idOrNone = (raw, key) => (raw === 'none' ? 'none' : id(raw, key));
const date = (raw, key) => (isValidIsoDate(raw) ? raw : fail(`Choose a valid date for "${key}".`));
const flag = (raw, key) => (['1', 1, true, 'true'].includes(raw) ? true : ['0', 0, false, 'false'].includes(raw) ? false : fail(`Unknown value for the filter "${key}".`));
const text = (raw) => String(raw).trim().slice(0, 120);

const SCREENS = {
  ledger: {
    filters: {
      preset: oneOf(Object.keys(DATE_PRESETS)), from: date, to: date,
      kind: listOf(oneOf(['Income', 'Expense', 'Transfer', 'Loan'])),
      category: listOf(oneOf(VALID_ALL_CATEGORIES)),
      account: listOf(id), label: listOf(id), cat: listOf(idOrNone), group: listOf(id),
      grouping: listOf(oneOf(VALID_GROUPING_MODES)),
      source: listOf(oneOf(SOURCES)),
      status: oneOf(['active', 'voided', 'all']),
      has_receipt: flag
    },
    sorts: ['date', 'amount'],
    references: { account: 'accounts', label: 'labels', cat: 'cats', group: 'cat_groups' }
  },
  cats: {
    filters: {
      status: listOf(oneOf(VALID_CAT_STATUSES)), group: listOf(id), sex: oneOf(['Male', 'Female']),
      archived: oneOf(['active', 'archived', 'all']), shared: flag, ready: flag
    },
    sorts: ['newest', 'name', 'age'],
    references: { group: 'cat_groups' }
  },
  reservations: {
    filters: {
      preset: oneOf(['active', 'needs_payment', 'awaiting_verification', 'ready_for_handover', 'release_next_7', 'follow_up_due', 'completed', 'cancelled', 'all']),
      cat: listOf(id)
    },
    sorts: ['newest', 'release', 'balance'],
    references: { cat: 'cats' }
  }
};

export const VIEW_SCREENS = Object.keys(SCREENS);
const screenOf = (screen) => (Object.hasOwn(SCREENS, screen) ? SCREENS[screen] : fail('Unknown screen.'));
const isBlank = (value) => value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);

/** Checks a set of filters for one screen. Unknown keys are refused, and every id must be the owner's. */
export function parseFilters(db, ownerId, screen, raw, { allowText = false } = {}) {
  const spec = screenOf(screen);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('Filters must be sent as an object.');
  const filters = {};
  for (const [key, value] of Object.entries(raw)) {
    if (allowText && key === 'q') {
      if (text(value)) filters.q = text(value);
      continue;
    }
    if (!Object.hasOwn(spec.filters, key)) fail(`"${key.slice(0, 40)}" is not a filter on this screen.`, 400, 'UNKNOWN_FILTER');
    if (!isBlank(value)) filters[key] = spec.filters[key](value, key);
  }
  for (const [key, table] of Object.entries(spec.references)) {
    const known = db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND owner_id = ?`);
    for (const ref of filters[key] || []) {
      if (ref !== 'none' && !known.get(ref, ownerId)) fail(`A filter refers to something that was not found (${key}).`, 404);
    }
  }
  if (filters.from && filters.to && filters.from > filters.to) fail('The start date must be before the end date.');
  return filters;
}

export function parseSort(screen, raw) {
  const { sorts } = screenOf(screen);
  const { by = sorts[0], dir = 'desc', ...rest } = raw && typeof raw === 'object' ? raw : {};
  if (Object.keys(rest).length > 0 || !sorts.includes(by) || !['asc', 'desc'].includes(dir)) fail('Unknown sort order.', 400, 'UNKNOWN_SORT');
  return { by, dir };
}

/** The dates a set of ledger filters stands for today. */
export function resolveDates(filters, today) {
  if (filters.preset && filters.preset !== 'custom') {
    const [from, to] = DATE_PRESETS[filters.preset](today);
    return { from, to };
  }
  return { from: filters.from || null, to: filters.to || null };
}
