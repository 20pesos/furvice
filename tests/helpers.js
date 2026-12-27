import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createAppServer } from '../server.js';
import { csrfTokenFor } from '../src/auth.js';
import { createLimiter } from '../src/rateLimit.js';

// Where the version of the record in a path is stored, so a test can say what it edits without
// first reading it, the way a page that was just loaded would send it.
const VERSIONED_PATHS = [
  [/^\/api\/owner\/cats\/\d+\/health\/(\d+)$/, 'health_logs'],
  [/^\/api\/owner\/cats\/(\d+)(\/(un)?archive)?$/, 'cats'],
  [/^\/api\/owner\/groups\/(\d+)$/, 'cat_groups'],
  [/^\/api\/owner\/reservations\/(\d+)(\/.*)?$/, 'reservations'],
  [/^\/api\/owner\/views\/(\d+)$/, 'saved_views'],
  [/^\/api\/owner\/reminders\/review\/(\d+)$/, 'review_items'],
  [/^\/api\/owner\/finances\/planned\/\d+\/occurrences\/(\d+)\/\w+$/, 'planned_occurrences'],
  [/^\/api\/owner\/finances\/planned\/(\d+)(\/(pause|resume))?$/, 'planned_payments'],
  [/^\/api\/owner\/finances\/transactions\/(\d+)(\/(restore|split|undo-split))?$/, 'transactions'],
  [/^\/api\/owner\/finances\/accounts\/(\d+)(\/adjust)?$/, 'accounts'],
  [/^\/api\/owner\/finances\/(?:transfers|moves)\/(\d+)(\/(void|restore))?$/, 'money_moves'],
  [/^\/api\/owner\/finances\/labels\/(\d+)$/, 'labels'],
  [/^\/api\/owner\/finances\/templates\/(\d+)$/, 'templates'],
  [/^\/api\/owner\/finances\/budgets\/(\d+)$/, 'budgets'],
  [/^\/api\/owner\/finances\/goals\/(\d+)(\/savings)?$/, 'goals'],
  [/^\/api\/owner\/finances\/debts\/(\d+)(\/moves)?$/, 'debts'],
  [/^\/api\/owner\/finances\/imports\/(\d+)(\/(commit|undo))?$/, 'import_batches']
];

function currentVersions(db, urlPath, cookie, body) {
  const version = (table, id) => db.prepare(`SELECT row_version AS v FROM ${table} WHERE id = ?`).get(Number(id))?.v;
  const found = {};
  const match = VERSIONED_PATHS.map(([pattern, table]) => [pattern.exec(urlPath), table]).find(([m]) => m);
  if (match) found.expected_version = version(match[1], match[0][1]);
  const payment = /\/payments\/(\d+)/.exec(urlPath);
  if (payment) found.expected_payment_version = version('reservation_payments', payment[1]);
  if (body?.transaction_id) found.expected_transaction_version = version('transactions', body.transaction_id);
  const legacyPlan = /^\/api\/owner\/finances\/planned\/(\d+)\/(confirm|skip)$/.exec(urlPath);
  if (legacyPlan) {
    found.expected_version = db.prepare("SELECT row_version AS v FROM planned_occurrences WHERE plan_id = ? AND effective_due_date = ? ORDER BY state != 'Pending'")
      .get(Number(legacyPlan[1]), body?.due_date ?? '')?.v ?? 1;
  }
  const session = cookie ? crypto.createHash('sha256').update(cookie.split('=')[1]).digest('hex') : '';
  const user = db.prepare('SELECT u.id, u.role, u.row_version FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?').get(session);
  if (user && urlPath === '/api/owner/settings') found.expected_version = user.row_version;
  if (user && urlPath === '/api/terms') {
    found.expected_version = db.prepare('SELECT row_version AS v FROM cattery_terms WHERE owner_id IS ? OR owner_id IS NULL ORDER BY owner_id IS NULL, id').get(user.role === 'owner' ? user.id : null).v;
  }
  return Object.fromEntries(Object.entries(found).filter(([, v]) => v !== undefined));
}

/** A small real picture. */
export const picture = ({ width = 40, height = 30, type = 'png' } = {}) => sharp({ create: { width, height, channels: 3, background: '#AE5932' } }).toFormat(type).toBuffer();

/**
 * Starts the app on a spare port with an in-memory demo database and a temporary uploads folder.
 * `api` adds what our own pages always send: a save key, the CSRF token and the current version.
 * Pass `raw: true` to leave all of that out, or `key` to choose the save key.
 */
export async function startApp(options = {}) {
  const uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'furvice-test-uploads-'));
  const server = createAppServer({ dbPath: ':memory:', uploadsDir, limiter: createLimiter(), ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function api(method, urlPath, { body, cookie, key = crypto.randomUUID(), raw = false, headers: extra = {} } = {}) {
    const headers = {};
    let sent = body;
    if (method !== 'GET' && !raw) {
      sent = { ...currentVersions(server.db, urlPath.split('?')[0], cookie, body), ...body };
      headers['Idempotency-Key'] = key;
      if (cookie) headers['X-CSRF-Token'] = csrfTokenFor(cookie.split('=')[1]);
    }
    if (sent !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: { ...headers, ...extra },
      body: sent !== undefined ? JSON.stringify(sent) : undefined,
      redirect: 'manual'
    });
    const text = await res.text();
    let data = text;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // not JSON, keep the text
    }
    return { status: res.status, headers: res.headers, data };
  }

  async function login(username, password) {
    const res = await api('POST', '/api/auth/login', { body: { username, password } });
    assert.equal(res.status, 200, `Expected login 200 for ${username}`);
    const setCookie = res.headers.get('set-cookie');
    assert.ok(setCookie && setCookie.includes('HttpOnly'), 'Session cookie must be HttpOnly');
    return setCookie.split(';')[0];
  }

  return {
    server,
    db: server.db,
    uploadsDir,
    baseUrl,
    api,
    login,
    async close() {
      await server.closeAll();
      fs.rmSync(uploadsDir, { recursive: true, force: true });
    }
  };
}
