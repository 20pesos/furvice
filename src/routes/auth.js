import {
  createSession, csrfTokenOf, destroyOtherSessions, destroySession, getUserById, hashPassword, listSessions, parseCookies, passwordProblem, publicUser,
  renewSession, requireAuth, verifyPassword
} from '../auth.js';
import { logAudit, withTransaction } from '../db.js';
import { failField } from '../errors.js';
import { createAuthRequest, fetchGoogleIdentity, googleRedirectUri, isGoogleConfigured } from '../google.js';
import { readJsonBody, sendError, sendJson, sendRedirect } from '../http.js';
import { cleanText } from '../validators.js';

const OAUTH_COOKIE = 'furvice_oauth';
const OAUTH_COOKIE_PATH = '/api/auth/google';
const oauthCookie = (ctx, value, maxAge) => `${OAUTH_COOKIE}=${value}; Path=${OAUTH_COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${ctx.secureCookies ? '; Secure' : ''}`;
const clearOauthCookie = (ctx) => oauthCookie(ctx, '', 0);

function signIn(ctx, userId, status) {
  const { cookieHeader, csrfToken } = createSession(ctx.db, userId, { req: ctx.req, secure: ctx.secureCookies });
  sendJson(ctx.res, status, { user: publicUser(ctx.db, getUserById(ctx.db, userId)), csrf_token: csrfToken }, { 'Set-Cookie': cookieHeader });
}

// The only place a sign-in may send someone back to is a card they were looking at
function safeNextPath(raw) {
  return typeof raw === 'string' && /^\/card\/[a-f0-9]{16,64}$/.test(raw) ? raw : '';
}

function createGoogleUser(db, role, identity) {
  const now = new Date().toISOString();
  const displayName = cleanText(identity.name, 100) || identity.email.split('@')[0];
  const res = db.prepare(`
    INSERT INTO users (username, display_name, cattery_name, google_sub, google_email, role, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    `google:${role}:${identity.sub}`,
    displayName,
    role === 'owner' ? `${displayName}'s Cattery` : '',
    identity.sub,
    identity.email,
    role,
    now
  );
  const id = Number(res.lastInsertRowid);
  if (role === 'owner') {
    db.prepare('INSERT INTO cattery_terms (owner_id, updated_by, updated_at) VALUES (?, ?, ?)').run(id, id, now);
  }
  return id;
}

export function registerAuthRoutes(router) {
  router.add('POST', '/api/auth/login', async (ctx) => {
    const body = await readJsonBody(ctx.req);
    const username = cleanText(body.username, 64).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';

    if (!username || !password) {
      return sendError(ctx.res, 400, 'Username and password are required.');
    }

    // Counted per address and name, so one person's mistakes never lock out somebody else
    const attempt = `${ctx.clientIp}|${username}`;
    ctx.limiter.check('login', attempt);
    const row = ctx.db.prepare('SELECT id, password_hash, is_active FROM users WHERE LOWER(username) = ?').get(username);
    if (!row || !verifyPassword(password, row.password_hash)) {
      ctx.limiter.hit('login', attempt);
      return sendError(ctx.res, 401, 'Invalid username or password.');
    }
    if (row.is_active !== 1) {
      return sendError(ctx.res, 403, 'This account is inactive.');
    }

    ctx.limiter.clear('login', attempt);
    signIn(ctx, row.id, 200);
  });

  router.add('POST', '/api/auth/visitor/register', async (ctx) => {
    const body = await readJsonBody(ctx.req);
    const username = cleanText(body.username, 64).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';

    if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
      return sendError(ctx.res, 400, 'Username must be 3-32 characters (letters, numbers, dot, underscore, hyphen).');
    }
    if (password.length < 8) {
      return sendError(ctx.res, 400, 'Password must be at least 8 characters.');
    }
    ctx.limiter.hit('signup', ctx.clientIp);
    if (ctx.db.prepare('SELECT 1 FROM users WHERE LOWER(username) = ?').get(username)) {
      return sendError(ctx.res, 409, 'That username is taken. Please choose another.');
    }

    const res = ctx.db.prepare(`
      INSERT INTO users (username, display_name, password_hash, role, created_at) VALUES (?, ?, ?, 'visitor', ?)
    `).run(username, username, hashPassword(password), new Date().toISOString());

    signIn(ctx, Number(res.lastInsertRowid), 201);
  });

  router.add('POST', '/api/auth/logout', async (ctx) => {
    const cookieHeader = destroySession(ctx.db, ctx.req, ctx.secureCookies);
    sendJson(ctx.res, 200, { ok: true }, { 'Set-Cookie': cookieHeader });
  });

  router.add('GET', '/api/auth/me', async (ctx) => {
    const headers = ctx.user ? { 'Set-Cookie': renewSession(ctx.db, ctx.req, ctx.secureCookies) } : {};
    sendJson(ctx.res, 200, { user: publicUser(ctx.db, ctx.user) || null, csrf_token: ctx.user ? csrfTokenOf(ctx.req) : null }, headers);
  });

  router.add('GET', '/api/auth/sessions', async (ctx) => {
    if (!requireAuth(ctx)) return;
    sendJson(ctx.res, 200, { sessions: listSessions(ctx.db, ctx.user.id, ctx.req) });
  });

  router.add('POST', '/api/auth/sessions/sign-out-others', async (ctx) => {
    if (!requireAuth(ctx)) return;
    sendJson(ctx.res, 200, { signed_out: destroyOtherSessions(ctx.db, ctx.user.id, ctx.req) });
  });

  router.add('POST', '/api/auth/password', async (ctx) => {
    if (!requireAuth(ctx)) return;
    const body = await readJsonBody(ctx.req);
    const { id, role } = ctx.user;
    // The current password can be guessed here too, so wrong ones are counted like failed sign-ins
    const attempt = `password|${id}`;
    ctx.limiter.check('login', attempt);
    const { password_hash: stored } = ctx.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(id);
    if (!stored) return sendError(ctx.res, 409, 'This account signs in with Google and has no password.');
    if (!verifyPassword(typeof body.current_password === 'string' ? body.current_password : '', stored)) {
      ctx.limiter.hit('login', attempt);
      failField('current_password', 'That is not your current password.');
    }
    const problem = passwordProblem(body.new_password, role);
    if (problem) failField('new_password', problem);
    if (body.new_password === body.current_password) failField('new_password', 'Choose a password that differs from the current one.');
    const hash = hashPassword(body.new_password);
    const signedOut = withTransaction(ctx.db, () => {
      ctx.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, id);
      if (role === 'owner') logAudit(ctx.db, { ownerId: id, entityType: 'settings', entityId: id, action: 'UPDATE', note: 'Password changed' });
      return destroyOtherSessions(ctx.db, id, ctx.req);
    });
    ctx.limiter.clear('login', attempt);
    sendJson(ctx.res, 200, { ok: true, signed_out: signedOut });
  });

  router.add('GET', '/api/auth/providers', async (ctx) => {
    sendJson(ctx.res, 200, { google: isGoogleConfigured(ctx.google) });
  });

  // intent: "owner" and "visitor" sign in; "link" attaches Google to the signed-in owner
  router.add('GET', '/api/auth/google/start', async (ctx) => {
    const requested = ctx.query.get('intent');
    const intent = ['owner', 'visitor', 'link'].includes(requested) ? requested : 'owner';
    if (!isGoogleConfigured(ctx.google)) {
      return sendRedirect(ctx.res, intent === 'visitor' ? '/login/visitor?error=google_setup' : '/login?error=google_setup');
    }

    const request = createAuthRequest(ctx.google, googleRedirectUri(ctx.google, ctx.req));
    const pending = Buffer.from(JSON.stringify({
      state: request.state,
      nonce: request.nonce,
      verifier: request.verifier,
      intent,
      next: safeNextPath(ctx.query.get('next'))
    })).toString('base64url');
    sendRedirect(ctx.res, request.url, [
      oauthCookie(ctx, pending, 600)
    ]);
  });

  router.add('GET', '/api/auth/google/callback', async (ctx) => {
    let pending = {};
    try {
      pending = JSON.parse(Buffer.from(parseCookies(ctx.req)[OAUTH_COOKIE] || '', 'base64url').toString('utf8'));
    } catch {
      // handled by the state check below
    }
    const fail = (code) => {
      const page = { visitor: '/login/visitor', link: '/owner/reminders' }[pending.intent] || '/login';
      sendRedirect(ctx.res, `${page}?error=${code}`, [clearOauthCookie(ctx)]);
    };

    const code = ctx.query.get('code');
    if (ctx.query.get('error')) return fail('google_cancelled');
    if (!isGoogleConfigured(ctx.google) || !code || !pending.state || ctx.query.get('state') !== pending.state) {
      return fail('google_failed');
    }

    let identity;
    try {
      identity = await fetchGoogleIdentity(ctx.google, {
        code,
        verifier: pending.verifier,
        nonce: pending.nonce,
        redirectUri: googleRedirectUri(ctx.google, ctx.req)
      });
    } catch (err) {
      console.error('[Furvice Google sign-in]', err.message);
      return fail('google_failed');
    }

    const role = pending.intent === 'visitor' ? 'visitor' : 'owner';
    const linked = ctx.db.prepare('SELECT id, is_active FROM users WHERE google_sub = ? AND role = ?').get(identity.sub, role);

    if (pending.intent === 'link') {
      if (!ctx.user || ctx.user.role !== 'owner') return fail('google_failed');
      if (linked && linked.id !== ctx.user.id) return fail('google_in_use');
      ctx.db.prepare('UPDATE users SET google_sub = ?, google_email = ? WHERE id = ?')
        .run(identity.sub, identity.email, ctx.user.id);
      return sendRedirect(ctx.res, '/owner/reminders?linked=google', [clearOauthCookie(ctx)]);
    }

    if (linked && linked.is_active !== 1) return fail('inactive');
    const userId = linked ? linked.id : createGoogleUser(ctx.db, role, identity);
    const { cookieHeader } = createSession(ctx.db, userId, { req: ctx.req, secure: ctx.secureCookies });
    const home = role === 'visitor' ? safeNextPath(pending.next) || '/collection' : '/owner/finances';
    sendRedirect(ctx.res, home, [cookieHeader, clearOauthCookie(ctx)]);
  });
}
