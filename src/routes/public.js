import { ownerToday } from '../clock.js';
import { fail } from '../errors.js';
import { sendError, sendJson } from '../http.js';
import { CAT_COLUMNS, catFields, findCard, publicHealth, sharedCard } from '../services/sharing.js';
import { getTermsRow } from '../terms.js';
import { VALID_CAT_STATUSES, cleanText, parseUnknownFields } from '../validators.js';
import { ownerRoutes } from './ownerRoutes.js';

const NOT_SHARED = 'This cat card link is unavailable or has been revoked.';

const ownerCard = (row, today) => ({
  id: row.id,
  ...catFields(row, today),
  unknown_fields: parseUnknownFields(row.unknown_fields),
  share_token: row.share_token || null,
  share_enabled: row.share_enabled === 1 ? 1 : 0,
  shared_at: row.shared_at || null
});

export function registerPublicRoutes(router) {
  // Owner-only catalog (buyers may no longer browse a public catalog)
  const route = ownerRoutes(router, '/api/public');

  route('GET', '/kittens', ({ db, owner, today, query }) => {
    const status = cleanText(query.get('status'), 32) || 'active';
    const breed = cleanText(query.get('breed'), 64).toLowerCase();
    const sex = cleanText(query.get('sex'), 16);
    const search = cleanText(query.get('q'), 80).toLowerCase();
    const conditions = ['c.owner_id = ?', 'u.is_active = 1', 'c.is_archived = 0'];
    const args = [owner];

    if (status === 'active') conditions.push("c.status IN ('Available', 'Reserved')");
    else if (VALID_CAT_STATUSES.includes(status)) {
      conditions.push('c.status = ?');
      args.push(status);
    } else if (status !== 'all') fail('Invalid status filter.');
    if (breed && breed !== 'all') {
      conditions.push('LOWER(c.breed_name) = ?');
      args.push(breed);
    }
    if (sex === 'Male' || sex === 'Female') {
      conditions.push('c.sex = ?');
      args.push(sex);
    }
    if (search) {
      conditions.push('(LOWER(c.name) LIKE ? OR LOWER(c.breed_name) LIKE ? OR LOWER(c.color) LIKE ?)');
      args.push(...Array(3).fill(`%${search}%`));
    }
    const rows = db.prepare(`
      SELECT ${CAT_COLUMNS} FROM cats c JOIN users u ON u.id = c.owner_id WHERE ${conditions.join(' AND ')}
      ORDER BY CASE c.status WHEN 'Available' THEN 0 WHEN 'Reserved' THEN 1 WHEN 'Rehomed' THEN 2 ELSE 3 END, c.birth_date DESC, c.id DESC
    `).all(...args);
    return { kittens: rows.map((r) => ownerCard(r, today)) };
  });

  route('GET', '/kittens/:id', ({ db, owner, id, today }) => {
    const row = findCard(db, 'c.id = ? AND c.owner_id = ?', id, owner) || fail('Cat profile not found.', 404);
    return {
      kitten: { ...ownerCard(row, today), public_health_timeline: publicHealth(db, id), fallback_contact: getTermsRow(db, owner)?.off_platform_contact || '' }
    };
  });

  // Breeds for the filter: whatever the owner's cats are, in any status
  route('GET', '/breeds', ({ db, owner }) => ({
    breeds: db.prepare("SELECT DISTINCT breed_name AS name FROM cats WHERE owner_id = ? AND breed_name != '' ORDER BY LOWER(breed_name)").all(owner).map((r) => r.name)
  }));

  // The one page anyone with a link can open: a single shared cat, without prices or private notes
  router.add('GET', '/api/shared/card/:token', async (ctx) => {
    const token = cleanText(ctx.params.token, 80).toLowerCase();
    const row = /^[a-f0-9]{16,64}$/.test(token) ? findCard(ctx.db, 'c.share_token = ? AND c.share_enabled = 1', token) : null;
    if (!row) return sendError(ctx.res, 404, NOT_SHARED);
    sendJson(ctx.res, 200, { card: sharedCard(ctx.db, row, ownerToday(ctx.db, row.owner_id)) });
  });

  // Terms of the cattery behind ?card=, else the signed-in owner's, else the shared default
  router.add('GET', '/api/public/terms', async (ctx) => {
    const token = cleanText(ctx.query.get('card'), 80).toLowerCase();
    const card = token ? ctx.db.prepare('SELECT owner_id FROM cats WHERE share_token = ? AND share_enabled = 1').get(token) : null;
    const ownerId = card ? card.owner_id : (ctx.user && ctx.user.role === 'owner' ? ctx.user.id : null);
    const { id: _id, owner_id: _owner, updated_by: _by, ...terms } = getTermsRow(ctx.db, ownerId);
    sendJson(ctx.res, 200, { terms });
  });
}
