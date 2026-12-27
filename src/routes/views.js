import { createView, deleteView, listViews, updateView } from '../services/views.js';
import { ownerRoutes } from './ownerRoutes.js';

/** Named filters and sorting for a screen. */
export function registerViewRoutes(router) {
  const route = ownerRoutes(router, '/api/owner/views', { keyRequired: false });
  route('GET', '', ({ db, owner, query }) => ({ views: listViews(db, owner, query.get('screen')) }));
  route('POST', '', ({ db, owner, body }) => createView(db, owner, body));
  route('PATCH', '/:id', ({ db, owner, id, body }) => updateView(db, owner, id, body));
  route('DELETE', '/:id', ({ db, owner, id }) => deleteView(db, owner, id));
}
