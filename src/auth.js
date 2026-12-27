import crypto from 'node:crypto';
import { AppError, fail } from './errors.js';
import { sendError } from './http.js';
import { loadPreferences } from './services/preferences.js';

const SESSION_COOKIE_NAME = 'furvice_sid';
// People stay signed in until they press Log Out. 400 days is the longest a browser will
// keep a cookie, and every visit renews it (see renewSession).
const SESSION_TTL_MS = 400 * 24 * 60 * 60 * 1000;

const USER_COLUMNS = [
  'id', 'username', 'display_name', 'cattery_name', 'role', 'is_active', 'google_email',
  'rehoming_min_days', 'strict_rehoming_age', 'food_refill_days', 'litter_refill_days',
  'pickup_area_note', 'contact_messenger', 'contact_phone', 'created_at', 'row_version'
];

export function getUserById(db, id) {
  return db.prepare(`SELECT ${USER_COLUMNS.join(', ')} FROM users WHERE id = ?`).get(id) || null;
}

export function hashPassword(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(plain), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(plain, stored) {
  if (typeof stored !== 'string' || !stored.includes(':')) return false;
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(String(plain), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

// Printed in the README and set by older versions on their first start, so anyone can know them
export const DEMO_PASSWORDS = { hannah: 'hannya2026', claire: 'hannya2026', admin: 'admin2026', visitor: 'visitor2026' };

/** Active accounts that still open with their published demo password. */
export function accountsWithDemoPassword(db) {
  return Object.entries(DEMO_PASSWORDS).filter(([username, password]) => {
    const row = db.prepare('SELECT password_hash FROM users WHERE LOWER(username) = ? AND is_active = 1').get(username);
    return row && verifyPassword(password, row.password_hash);
  }).map(([username]) => username);
}

export const minPasswordLength = (role) => (role === 'superuser' ? 12 : 8);

/** Why a new password cannot be used, or an empty string. */
export function passwordProblem(password, role) {
  const min = minPasswordLength(role);
  if (typeof password !== 'string' || password.length < min) return `Use at least ${min} characters.`;
  if (password.length > 200) return 'Use at most 200 characters.';
  if (Object.values(DEMO_PASSWORDS).includes(password)) return 'This is a published demo password. Choose another one.';
  return '';
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

/** "Chrome on Windows": enough for someone to recognise a device, without keeping the full browser details. */
function deviceName(req) {
  const agent = String(req?.headers?.['user-agent'] || '');
  const find = (list) => list.find(([pattern]) => pattern.test(agent))?.[1];
  const browser = find([[/Edg\//, 'Edge'], [/OPR\//, 'Opera'], [/Firefox\//, 'Firefox'], [/Chrome\//, 'Chrome'], [/Safari\//, 'Safari']]);
  const system = find([[/iPhone|iPad/, 'iPhone or iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac OS X/, 'Mac'], [/Linux/, 'Linux']]);
  return browser && system ? `${browser} on ${system}` : browser || system || 'Unknown device';
}

export function createSession(db, userId, { req, secure = false } = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date();
  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, expires_at, created_at, last_seen_at, device) VALUES (?, ?, ?, ?, ?, ?)
  `).run(hashToken(token), userId, new Date(now.getTime() + SESSION_TTL_MS).toISOString(), now.toISOString(), now.toISOString(), deviceName(req));
  return { token, csrfToken: csrfTokenFor(token), cookieHeader: sessionCookieHeader(token, secure) };
}

function sessionCookieHeader(token, secure) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  return `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

const sessionToken = (req) => parseCookies(req)[SESSION_COOKIE_NAME] || '';

export function renewSession(db, req, secure = false) {
  const token = sessionToken(req);
  const now = Date.now();
  db.prepare('UPDATE sessions SET expires_at = ?, last_seen_at = ?, device = ? WHERE token_hash = ?')
    .run(new Date(now + SESSION_TTL_MS).toISOString(), new Date(now).toISOString(), deviceName(req), hashToken(token));
  return sessionCookieHeader(token, secure);
}

export function destroySession(db, req, secure = false) {
  const token = sessionToken(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  return clearSessionCookieHeader(secure);
}

export function clearSessionCookieHeader(secure = false) {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

/** Where this person is signed in. Session ids are never sent out, so none can be guessed or replayed. */
export function listSessions(db, userId, req) {
  const current = hashToken(sessionToken(req));
  return db.prepare(`
    SELECT token_hash, device, created_at, last_seen_at FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY COALESCE(last_seen_at, created_at) DESC
  `).all(userId, new Date().toISOString()).map(({ token_hash: hash, ...s }) => ({ ...s, device: s.device || 'Unknown device', is_current: hash === current }));
}

export const destroyOtherSessions = (db, userId, req) => Number(
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, hashToken(sessionToken(req))).changes
);

// ---------- Requests that change something must come from our own pages ----------

/** Worked out from the session, so it ends with it and nothing extra is stored. */
export const csrfTokenFor = (token) => crypto.createHmac('sha256', token).update('furvice-csrf').digest('hex');

export const csrfTokenOf = (req) => {
  const token = sessionToken(req);
  return token ? csrfTokenFor(token) : null;
};

export function checkRequestOrigin(req, publicBaseUrl = '') {
  const refuse = () => fail('This request did not come from Furvice, so it was refused.', 403, 'CROSS_ORIGIN');
  if (req.headers['sec-fetch-site'] === 'cross-site') refuse();
  const origin = req.headers.origin;
  if (!origin) return;
  let host = '';
  try {
    host = new URL(origin).host;
  } catch {
    refuse();
  }
  const own = [req.headers.host];
  if (publicBaseUrl) own.push(new URL(publicBaseUrl).host);
  if (!own.includes(host)) refuse();
}

export function checkCsrfToken(req) {
  const expected = Buffer.from(csrfTokenOf(req) || '');
  const sent = Buffer.from(String(req.headers['x-csrf-token'] || ''));
  if (expected.length === 0 || sent.length !== expected.length || !crypto.timingSafeEqual(sent, expected)) {
    fail('This page is out of date and cannot save safely. Reload it and try again.', 403, 'CSRF');
  }
}

/** What the browser is told about the signed-in person. */
export const publicUser = (db, user) => (user && user.role === 'owner' ? { ...user, preferences: loadPreferences(db, user.id) } : user);

export function getSessionUser(db, req) {
  const token = sessionToken(req);
  if (!token) return null;
  const tokenHash = hashToken(token);
  const row = db.prepare(`
    SELECT ${USER_COLUMNS.map((c) => `u.${c}`).join(', ')}, s.expires_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
  `).get(tokenHash);

  if (!row) return null;
  if (row.expires_at <= new Date().toISOString() || row.is_active !== 1) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }

  const { expires_at: _exp, ...user } = row;
  return user;
}

export function requireAuth(ctx) {
  if (!ctx.user) {
    sendError(ctx.res, 401, 'Authentication required.');
    return false;
  }
  return true;
}

const OWNERS_ONLY = 'Owner access only. Superusers and visitors cannot access private owner records or finances.';

/** Throws unless the request comes from a signed-in owner. */
export function checkOwner(ctx) {
  if (!ctx.user) throw new AppError('Authentication required.', 401);
  if (ctx.user.role !== 'owner') throw new AppError(OWNERS_ONLY, 403);
}

export function requireSuperuser(ctx) {
  if (!requireAuth(ctx)) return false;
  if (ctx.user.role !== 'superuser') {
    sendError(ctx.res, 403, 'Superuser access required.');
    return false;
  }
  return true;
}

export function requireVisitor(ctx) {
  if (!requireAuth(ctx)) return false;
  if (ctx.user.role !== 'visitor') {
    sendError(ctx.res, 403, 'Cards can only be saved to a visitor account.');
    return false;
  }
  return true;
}
