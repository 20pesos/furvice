import {
  createSession,
  createVisitorSession,
  destroySession,
  destroyVisitorSession,
  getVisitorUser,
  hashPassword,
  requireOwner,
  verifyPassword
} from '../auth.js';
import { readJsonBody, sendError, sendJson } from '../http.js';
import { cleanText } from '../validators.js';

export function registerAuthRoutes(router) {
  router.add('POST', '/api/auth/login', async (ctx) => {
    const body = await readJsonBody(ctx.req);
    const username = cleanText(body.username, 64).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';

    if (!username || !password) {
      return sendError(ctx.res, 400, 'Username and password are required.');
    }

    const row = ctx.db.prepare(`
      SELECT
        id, username, display_name, cattery_name, password_hash, role, is_active,
        rehoming_min_days, strict_rehoming_age, food_refill_days, litter_refill_days,
        pickup_area_note, contact_messenger, contact_phone, created_at
      FROM users
      WHERE LOWER(username) = ?
    `).get(username);

    if (!row || !verifyPassword(password, row.password_hash)) {
      return sendError(ctx.res, 401, 'Invalid username or password.');
    }
    if (row.is_active !== 1) {
      return sendError(ctx.res, 403, 'This account is inactive.');
    }

    const { cookieHeader } = createSession(ctx.db, row.id);
    const { password_hash: _pw, ...user } = row;
    sendJson(ctx.res, 200, { user }, { 'Set-Cookie': cookieHeader });
  });

  router.add('POST', '/api/auth/logout', async (ctx) => {
    const ownerClear = destroySession(ctx.db, ctx.req);
    const visitorClear = destroyVisitorSession(ctx.db, ctx.req);
    sendJson(ctx.res, 200, { ok: true }, { 'Set-Cookie': [ownerClear, visitorClear] });
  });

  router.add('GET', '/api/auth/me', async (ctx) => {
    const visitor = getVisitorUser(ctx.db, ctx.req);
    sendJson(ctx.res, 200, { user: ctx.user || null, visitor: visitor || null });
  });

  // ---- ISOLATED ACCOUNT SWITCHER (OWNERS) ----
  router.add('GET', '/api/auth/accounts', async (ctx) => {
    if (!requireOwner(ctx)) return;
    const rows = ctx.db.prepare(`
      SELECT
        u.id, u.username, u.display_name, u.cattery_name,
        (SELECT COUNT(*) FROM cats c WHERE c.owner_id = u.id) AS cat_count
      FROM users u
      WHERE u.role = 'owner' AND u.is_active = 1
      ORDER BY u.id ASC
    `).all();
    sendJson(ctx.res, 200, {
      current_id: ctx.user.id,
      accounts: rows.map((r) => ({
        ...r,
        is_current: r.id === ctx.user.id
      }))
    });
  });

  router.add('POST', '/api/auth/switch-account', async (ctx) => {
    if (!requireOwner(ctx)) return;
    const body = await readJsonBody(ctx.req);
    const targetId = Number(body.user_id);
    if (!Number.isInteger(targetId)) {
      return sendError(ctx.res, 400, 'Valid account ID is required.');
    }
    const row = ctx.db.prepare(`
      SELECT
        id, username, display_name, cattery_name, role, is_active,
        rehoming_min_days, strict_rehoming_age, food_refill_days, litter_refill_days,
        pickup_area_note, contact_messenger, contact_phone, created_at
      FROM users
      WHERE id = ? AND role = 'owner' AND is_active = 1
    `).get(targetId);
    if (!row) return sendError(ctx.res, 404, 'Account not found.');

    const { cookieHeader } = createSession(ctx.db, row.id);
    sendJson(ctx.res, 200, { user: row }, { 'Set-Cookie': cookieHeader });
  });

  router.add('POST', '/api/auth/create-account', async (ctx) => {
    if (!requireOwner(ctx)) return;
    const body = await readJsonBody(ctx.req);
    const username = cleanText(body.username, 40).toLowerCase().replace(/[^a-z0-9_.-]/g, '');
    const displayName = cleanText(body.display_name, 80);
    const catteryName = cleanText(body.cattery_name, 80) || 'My Cattery';
    const password = typeof body.password === 'string' && body.password.length >= 6 ? body.password : 'hannya2026';

    if (!username || !displayName) {
      return sendError(ctx.res, 400, 'Account username and display name are required.');
    }

    const exists = ctx.db.prepare('SELECT id FROM users WHERE LOWER(username) = ?').get(username);
    if (exists) {
      return sendError(ctx.res, 409, 'That username is already taken.');
    }

    const now = new Date().toISOString();
    const res = ctx.db.prepare(`
      INSERT INTO users (username, display_name, cattery_name, password_hash, role, is_active, created_at)
      VALUES (?, ?, ?, ?, 'owner', 1, ?)
    `).run(username, displayName, catteryName, hashPassword(password), now);

    const newId = Number(res.lastInsertRowid);
    // Seed default breeds for the new isolated account so they can immediately add cats
    for (const bName of ['British Shorthair', 'Scottish Fold', 'Munchkin', 'Ragdoll', 'Persian']) {
      ctx.db.prepare('INSERT OR IGNORE INTO breeds (owner_id, name, created_at) VALUES (?, ?, ?)').run(newId, bName, now);
    }

    const created = ctx.db.prepare(`
      SELECT id, username, display_name, cattery_name, role, is_active,
             rehoming_min_days, strict_rehoming_age, food_refill_days, litter_refill_days,
             pickup_area_note, contact_messenger, contact_phone, created_at
      FROM users WHERE id = ?
    `).get(newId);

    const { cookieHeader } = createSession(ctx.db, newId);
    sendJson(ctx.res, 201, { user: created }, { 'Set-Cookie': cookieHeader });
  });

  // ---- VISITOR AUTH & SAVED COLLECTIBLE CARDS ----
  router.add('POST', '/api/visitor/register', async (ctx) => {
    const body = await readJsonBody(ctx.req);
    const username = cleanText(body.username, 40).toLowerCase().replace(/[^a-z0-9_.-]/g, '');
    const displayName = cleanText(body.display_name, 80) || username;
    const password = typeof body.password === 'string' ? body.password : '';

    if (!username || password.length < 4) {
      return sendError(ctx.res, 400, 'Username and a password of at least 4 characters are required.');
    }

    const existing = ctx.db.prepare('SELECT id FROM visitors WHERE LOWER(username) = ?').get(username);
    if (existing) {
      return sendError(ctx.res, 409, 'That visitor username is already registered.');
    }

    const now = new Date().toISOString();
    const res = ctx.db.prepare(`
      INSERT INTO visitors (username, display_name, password_hash, created_at)
      VALUES (?, ?, ?, ?)
    `).run(username, displayName, hashPassword(password), now);

    const visitorId = Number(res.lastInsertRowid);
    const { cookieHeader } = createVisitorSession(ctx.db, visitorId);
    sendJson(ctx.res, 201, {
      visitor: { id: visitorId, username, display_name: displayName, role: 'visitor', created_at: now }
    }, { 'Set-Cookie': cookieHeader });
  });

  router.add('POST', '/api/visitor/login', async (ctx) => {
    const body = await readJsonBody(ctx.req);
    const username = cleanText(body.username, 64).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';

    if (!username || !password) {
      return sendError(ctx.res, 400, 'Username and password are required.');
    }

    // Ensure demo visitor account exists for easy pitch demos
    if (username === 'visitor') {
      const demo = ctx.db.prepare('SELECT id FROM visitors WHERE LOWER(username) = ?').get('visitor');
      if (!demo) {
        ctx.db.prepare(`
          INSERT INTO visitors (username, display_name, password_hash, created_at)
          VALUES ('visitor', 'Cat Collector', ?, ?)
        `).run(hashPassword('visitor2026'), new Date().toISOString());
      }
    }

    const row = ctx.db.prepare('SELECT * FROM visitors WHERE LOWER(username) = ?').get(username);
    if (!row || !verifyPassword(password, row.password_hash)) {
      return sendError(ctx.res, 401, 'Invalid visitor username or password.');
    }

    const { cookieHeader } = createVisitorSession(ctx.db, row.id);
    sendJson(ctx.res, 200, {
      visitor: { id: row.id, username: row.username, display_name: row.display_name, role: 'visitor', created_at: row.created_at }
    }, { 'Set-Cookie': cookieHeader });
  });

  router.add('GET', '/api/visitor/cards', async (ctx) => {
    const visitor = getVisitorUser(ctx.db, ctx.req);
    if (!visitor) return sendError(ctx.res, 401, 'Visitor sign-in required.');

    const rows = ctx.db.prepare(`
      SELECT
        sc.id AS saved_id, sc.share_token, sc.saved_at,
        c.id AS cat_id, c.cat_code, c.name, c.color, c.sex, c.birth_date, c.status, c.photo_path,
        b.name AS breed_name, u.cattery_name, u.display_name AS owner_display_name
      FROM visitor_saved_cards sc
      JOIN cats c ON c.id = sc.cat_id
      JOIN breeds b ON b.id = c.breed_id
      JOIN users u ON u.id = c.owner_id
      WHERE sc.visitor_id = ? AND c.share_enabled = 1
      ORDER BY sc.saved_at DESC
    `).all(visitor.id);

    sendJson(ctx.res, 200, { cards: rows });
  });

  router.add('POST', '/api/visitor/cards', async (ctx) => {
    const visitor = getVisitorUser(ctx.db, ctx.req);
    if (!visitor) return sendError(ctx.res, 401, 'Sign in as a Visitor to save collectible cards.');

    const body = await readJsonBody(ctx.req);
    const shareToken = cleanText(body.share_token, 120);
    if (!shareToken) return sendError(ctx.res, 400, 'Share token is required.');

    const cat = ctx.db.prepare('SELECT id, share_token FROM cats WHERE share_token = ? AND share_enabled = 1').get(shareToken);
    if (!cat) return sendError(ctx.res, 404, 'Shared collectible card not found.');

    ctx.db.prepare(`
      INSERT OR IGNORE INTO visitor_saved_cards (visitor_id, cat_id, share_token, saved_at)
      VALUES (?, ?, ?, ?)
    `).run(visitor.id, cat.id, cat.share_token, new Date().toISOString());

    sendJson(ctx.res, 201, { ok: true, cat_id: cat.id });
  });

  router.add('DELETE', '/api/visitor/cards/:catId', async (ctx) => {
    const visitor = getVisitorUser(ctx.db, ctx.req);
    if (!visitor) return sendError(ctx.res, 401, 'Visitor sign-in required.');
    const catId = Number(ctx.params.catId);
    ctx.db.prepare('DELETE FROM visitor_saved_cards WHERE visitor_id = ? AND cat_id = ?').run(visitor.id, catId);
    sendJson(ctx.res, 200, { ok: true });
  });
}
