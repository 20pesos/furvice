import { nowIso } from '../clock.js';
import { fail, failField } from '../errors.js';
import { cleanText } from '../validators.js';
import { parseFilters, parseSort, VIEW_SCREENS } from './filters.js';
import { checkVersion, findOwned, insertRow, updateVersioned } from './operations.js';

// A saved view remembers filters and sorting, never records. Presets such as Today are worked out on each use.

const FILTER_VERSION = 1;
const normalize = (name) => name.toLowerCase().replace(/\s+/g, ' ');

function viewOf(db, ownerId, row) {
  const base = { id: row.id, screen: row.screen, name: row.name, position: row.position, row_version: row.row_version };
  try {
    return { ...base, filters: parseFilters(db, ownerId, row.screen, JSON.parse(row.filters_json)), sort: parseSort(row.screen, JSON.parse(row.sort_json)), problem: null };
  } catch (err) {
    if (!err.status) throw err;
    return { ...base, filters: {}, sort: parseSort(row.screen, {}), problem: 'Something this view filtered on no longer exists. Save it again or delete it.' };
  }
}

const screenName = (raw) => (VIEW_SCREENS.includes(raw) ? raw : fail('Unknown screen.'));

export const listViews = (db, ownerId, screen) => db.prepare('SELECT * FROM saved_views WHERE owner_id = ? AND screen = ? ORDER BY position, id')
  .all(ownerId, screenName(screen)).map((v) => viewOf(db, ownerId, v));

function parseView(db, ownerId, screen, body, id = 0) {
  const name = cleanText(body.name, 80) || failField('name', 'Give the view a name.');
  const taken = db.prepare('SELECT 1 FROM saved_views WHERE owner_id = ? AND screen = ? AND normalized_name = ? AND id != ?').get(ownerId, screen, normalize(name), id);
  if (taken) failField('name', `"${name}" already exists.`, 409);
  if (body.filters?.q) fail('Search text is not saved in a view. Clear it and save the other filters.', 400, 'UNKNOWN_FILTER');
  return {
    name, normalized_name: normalize(name), filter_version: FILTER_VERSION,
    filters_json: JSON.stringify(parseFilters(db, ownerId, screen, body.filters ?? {})), sort_json: JSON.stringify(parseSort(screen, body.sort ?? {}))
  };
}

export function createView(db, ownerId, body) {
  const screen = screenName(body.screen);
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM saved_views WHERE owner_id = ? AND screen = ?').get(ownerId, screen);
  const id = insertRow(db, 'saved_views', { owner_id: ownerId, screen, ...parseView(db, ownerId, screen, body), position: n, created_at: nowIso(db) });
  return { view: viewOf(db, ownerId, findOwned(db, 'saved_views', ownerId, id, 'view')) };
}

export function updateView(db, ownerId, id, body) {
  const view = findOwned(db, 'saved_views', ownerId, id, 'view');
  checkVersion(view, body.expected_version);
  const row = parseView(db, ownerId, view.screen, { name: view.name, filters: JSON.parse(view.filters_json), sort: JSON.parse(view.sort_json), ...body }, id);
  if (Number.isInteger(body.position) && body.position >= 0 && body.position < 1000) row.position = body.position;
  updateVersioned(db, 'saved_views', { id, ownerId, version: view.row_version }, row);
  return { view: viewOf(db, ownerId, findOwned(db, 'saved_views', ownerId, id, 'view')) };
}

export function deleteView(db, ownerId, id) {
  findOwned(db, 'saved_views', ownerId, id, 'view');
  db.prepare('DELETE FROM saved_views WHERE id = ?').run(id);
  return { ok: true };
}
