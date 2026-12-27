import { parseFilters, resolveDates } from '../services/filters.js';
import { createGroup, deleteGroup, groupCosts, listGroups, updateGroup } from '../services/groups.js';
import { ownerRoutes } from './ownerRoutes.js';

/** The dates of a cost report, from the same presets the ledger uses. */
export const costDates = (db, owner, query, today) => resolveDates(
  parseFilters(db, owner, 'ledger', { preset: query.get('preset'), from: query.get('from'), to: query.get('to') }), today
);

export function registerGroupRoutes(router) {
  const route = ownerRoutes(router, '/api/owner/groups', { keyRequired: false });
  route('GET', '', ({ db, owner }) => ({ groups: listGroups(db, owner) }));
  route('POST', '', ({ db, owner, body }) => createGroup(db, owner, body));
  route('PATCH', '/:id', ({ db, owner, id, body }) => updateGroup(db, owner, id, body));
  route('DELETE', '/:id', ({ db, owner, id, body }) => deleteGroup(db, owner, id, body));
  route('GET', '/:id/costs', ({ db, owner, id, query, today }) => groupCosts(db, owner, id, costDates(db, owner, query, today)));
}
