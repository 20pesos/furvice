import { requireAuth } from '../auth.js';
import { nowIso } from '../clock.js';
import { fail } from '../errors.js';
import { readJsonBody, sendError, sendJson } from '../http.js';
import { checkVersion } from '../services/operations.js';
import { loadPreferences, savePreferences } from '../services/preferences.js';
import { saveSettings } from '../services/settings.js';
import { TERM_FIELDS, getTermsRow } from '../terms.js';
import { cleanText } from '../validators.js';
import { ownerRoutes } from './ownerRoutes.js';

export function registerSettingRoutes(router) {
  const route = ownerRoutes(router, '/api/owner', { keyRequired: false });
  route('GET', '/settings', ({ user }) => ({ settings: user }));
  route('PATCH', '/settings', ({ db, user, body }) => ({ settings: saveSettings(db, user, body) }));
  route('GET', '/preferences', ({ db, owner }) => ({ preferences: loadPreferences(db, owner) }));
  route('PATCH', '/preferences', ({ db, owner, body }) => ({ preferences: savePreferences(db, owner, body) }));

  router.add('PATCH', '/api/terms', async (ctx) => {
    if (!requireAuth(ctx)) return;
    if (ctx.user.role === 'visitor') return sendError(ctx.res, 403, 'Visitors cannot change meetup terms.');
    const existing = getTermsRow(ctx.db, ctx.user.role === 'owner' ? ctx.user.id : null);
    if (!existing) return sendError(ctx.res, 404, 'Terms record missing.');

    const body = await readJsonBody(ctx.req);
    checkVersion(existing, body.expected_version);
    const row = {};
    for (const field of TERM_FIELDS) {
      row[field] = body[field] !== undefined ? cleanText(body[field], 500) : existing[field];
      if (body[field] !== undefined && !row[field]) return sendError(ctx.res, 400, `Field ${field} cannot be empty.`);
    }
    // The original co-owners share one set of terms, so an edit made from an older copy is refused
    const res = ctx.db.prepare(`
      UPDATE cattery_terms SET ${TERM_FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_by = ?, updated_at = ?, row_version = row_version + 1
      WHERE id = ? AND row_version = ?
    `).run(...Object.values(row), ctx.user.id, nowIso(ctx.db), existing.id, existing.row_version);
    if (Number(res.changes) !== 1) fail('The terms changed somewhere else. Reload and try again.', 409, 'STALE_RECORD');
    sendJson(ctx.res, 200, { terms: ctx.db.prepare('SELECT * FROM cattery_terms WHERE id = ?').get(existing.id) });
  });
}
