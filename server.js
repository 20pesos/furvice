import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountsWithDemoPassword, checkCsrfToken, checkRequestOrigin, getSessionUser } from './src/auth.js';
import { readConfig } from './src/config.js';
import { createDb } from './src/db.js';
import { googleConfigFromEnv } from './src/google.js';
import { sendError, sendStaticFile } from './src/http.js';
import { createLimiter } from './src/rateLimit.js';
import { registerAdminRoutes } from './src/routes/admin.js';
import { registerAuthRoutes } from './src/routes/auth.js';
import { registerCatRoutes } from './src/routes/cats.js';
import { registerFinanceRoutes } from './src/routes/finances.js';
import { registerGroupRoutes } from './src/routes/groups.js';
import { registerMoneyRoutes } from './src/routes/money.js';
import { registerPublicRoutes } from './src/routes/public.js';
import { registerReminderRoutes } from './src/routes/reminders.js';
import { registerReservationRoutes } from './src/routes/reservations.js';
import { registerSettingRoutes } from './src/routes/settings.js';
import { registerViewRoutes } from './src/routes/views.js';
import { registerVisitorRoutes } from './src/routes/visitor.js';
import { seedDemo } from './src/demo.js';
import { ensureDefaultTerms, seedDatabase } from './src/seed.js';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));

class Router {
  constructor() {
    this.routes = [];
  }

  add(method, pattern, handler) {
    const parts = pattern.split('/').filter(Boolean);
    this.routes.push({ method, parts, handler });
  }

  match(method, pathname) {
    const segs = pathname.split('/').filter(Boolean);
    for (const r of this.routes) {
      if (r.method !== method || r.parts.length !== segs.length) continue;
      const params = {};
      let ok = true;
      for (let i = 0; i < r.parts.length; i++) {
        if (r.parts[i].startsWith(':')) {
          params[r.parts[i].slice(1)] = decodeURIComponent(segs[i]);
        } else if (r.parts[i] !== segs[i]) {
          ok = false;
          break;
        }
      }
      if (ok) return { handler: r.handler, params };
    }
    return null;
  }
}

const CONTENT_POLICY = [
  "default-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "style-src-attr 'unsafe-inline'",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

function setSecurityHeaders(res, secure) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(), microphone=()');
  res.setHeader('Content-Security-Policy', CONTENT_POLICY);
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
}

// These two create the session, so there is no token to compare yet. Their origin is still checked.
const NO_CSRF_TOKEN = new Set(['/api/auth/login', '/api/auth/visitor/register']);

export function createAppServer({
  dbPath = path.join(ROOT_DIR, 'data', 'furvice.db'),
  uploadsDir = path.join(ROOT_DIR, 'uploads'),
  publicDir = path.join(ROOT_DIR, 'public'),
  logoPath = path.join(ROOT_DIR, 'logo.jpg'),
  google = googleConfigFromEnv(),
  seed = seedDatabase,
  clock = undefined,
  secureCookies = false,
  trustProxy = false,
  limiter = createLimiter()
} = {}) {
  const db = createDb(dbPath, { clock });
  seed(db);

  const router = new Router();
  registerAuthRoutes(router);
  registerAdminRoutes(router);
  registerPublicRoutes(router);
  registerVisitorRoutes(router);
  registerGroupRoutes(router);
  registerCatRoutes(router);
  registerReservationRoutes(router);
  registerFinanceRoutes(router);
  registerMoneyRoutes(router);
  registerReminderRoutes(router);
  registerSettingRoutes(router);
  registerViewRoutes(router);

  const server = http.createServer(async (req, res) => {
    setSecurityHeaders(res, secureCookies);
    try {
      const rawUrl = req.url || '/';
      if (rawUrl.includes('..') || rawUrl.toLowerCase().includes('%2e%2e')) {
        return sendError(res, 403, 'Forbidden path.');
      }
      if (!URL.canParse(rawUrl, 'http://localhost')) return sendError(res, 400, 'Invalid address.');
      const parsed = new URL(rawUrl, 'http://localhost');
      const pathname = parsed.pathname;

      if (pathname.startsWith('/api/')) {
        const method = req.method || 'GET';
        const matched = router.match(method, pathname);
        if (!matched) return sendError(res, 404, 'API endpoint not found.');
        const user = getSessionUser(db, req);
        if (method !== 'GET') {
          checkRequestOrigin(req, google.publicBaseUrl);
          if (user && !NO_CSRF_TOKEN.has(pathname)) checkCsrfToken(req);
        }
        const forwarded = trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim() : '';
        await matched.handler({
          req,
          res,
          db,
          user,
          params: matched.params,
          query: parsed.searchParams,
          uploadsDir,
          google,
          limiter,
          secureCookies,
          clientIp: forwarded || req.socket.remoteAddress || ''
        });
        return;
      }

      if (pathname === '/assets/logo.jpg') {
        const served = sendStaticFile(res, path.dirname(logoPath), path.basename(logoPath));
        if (!served) sendError(res, 404, 'Logo not found.');
        return;
      }

      if (pathname.startsWith('/uploads/')) {
        const rel = pathname.slice('/uploads/'.length);
        // Cat photos sit directly in this folder. Receipts live in a subfolder that is
        // never served here, only through the signed-in attachments route.
        const isPhoto = /^[A-Za-z0-9_-]+\.(jpe?g|png|webp)$/i.test(rel);
        if (!isPhoto || !sendStaticFile(res, uploadsDir, rel, { 'Cache-Control': 'private, max-age=3600' })) {
          sendError(res, 404, 'Uploaded file not found.');
        }
        return;
      }

      // Static public files
      if (pathname !== '/' && !pathname.endsWith('/')) {
        const rel = pathname.slice(1);
        if (sendStaticFile(res, publicDir, rel)) return;
      }

      // SPA fallback for client routes
      if (!sendStaticFile(res, publicDir, 'index.html')) {
        sendError(res, 404, 'Frontend index not found.');
      }
    } catch (err) {
      const status = err.status || (err instanceof URIError ? 400 : 500);
      const requestId = crypto.randomUUID();
      // The person gets the id; the details stay in the server log
      if (status >= 500) console.error(`[Furvice Error ${requestId}]`, err);
      if (!res.headersSent) {
        sendError(res, status, status >= 500 ? 'Something went wrong on our side. Nothing was changed by this request.' : err.message, {
          code: err.status ? err.code : undefined, fields: err.fields, details: err.details, requestId,
          headers: status === 429 && err.details?.retry_after ? { 'Retry-After': String(err.details.retry_after) } : {}
        });
      } else res.destroy();
    }
  });

  server.db = db;
  server.closeAll = () =>
    new Promise((resolve) => {
      server.close(() => {
        try {
          db.close();
        } catch {
          // ignore
        }
        resolve();
      });
    });

  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    process.loadEnvFile(path.join(ROOT_DIR, '.env'));
  } catch {
    // .env is optional
  }
  try {
    const { demo, isProduction, port, host, ...options } = readConfig({ rootDir: ROOT_DIR });
    const server = createAppServer({ ...options, seed: demo ? seedDemo : ensureDefaultTerms });
    const open = isProduction ? accountsWithDemoPassword(server.db) : [];
    if (open.length > 0) {
      server.db.close();
      throw new Error(`Furvice cannot start:\n  - These accounts still have a published demo password: ${open.join(', ')}.\n    Set a new one for each with: npm run set-password -- <username>`);
    }
    server.listen(port, host, () => {
      console.log(`Furvice listening on http://${host}:${port}`);
      if (demo) {
        console.log('Demo mode, kept in its own database. Everything in it is made up. Demo accounts:');
        console.log('  Co-Owner 1: hannah / hannya2026');
        console.log('  Co-Owner 2: claire / hannya2026');
        console.log('  Superuser:  admin  / admin2026');
        console.log('  Visitor:    visitor / visitor2026');
      }
    });
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.once(signal, () => {
        server.closeIdleConnections();
        server.closeAll().then(() => process.exit(0));
      });
    }
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
