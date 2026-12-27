import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../src/auth.js';
import { createDb } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { startApp } from './helpers.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'furvice-password-'));
let app;
beforeEach(async () => { app = await startApp(); });
afterEach(() => app.close());
after(() => fs.rmSync(folder, { recursive: true, force: true }));

const change = (cookie, current_password, new_password) => app.api('POST', '/api/auth/password', { cookie, body: { current_password, new_password } });
const signIn = async (username, password) => (await app.api('POST', '/api/auth/login', { body: { username, password } })).status;

test('Every role can change its own password, which signs out the other devices only', async () => {
  for (const [username, old] of [['hannah', 'hannya2026'], ['admin', 'admin2026'], ['visitor', 'visitor2026']]) {
    const [here, elsewhere, other] = [await app.login(username, old), await app.login(username, old), await app.login('claire', 'hannya2026')];
    const res = await change(here, old, 'a brand new password');
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const user = async (cookie) => (await app.api('GET', '/api/auth/me', { cookie })).data.user?.username;
    assert.deepEqual([await user(here), await user(elsewhere), await user(other)], [username, undefined, 'claire']);
    assert.deepEqual([await signIn(username, old), await signIn(username, 'a brand new password')], [401, 200]);
  }
  const { note, before_json: before, after_json: next } = app.db.prepare("SELECT * FROM audit_logs WHERE note = 'Password changed'").get();
  assert.deepEqual([note, before, next], ['Password changed', null, null], 'the log never holds a password');
});

test('A change needs a signed-in person, the current password and an acceptable new one', async () => {
  assert.equal((await change(undefined, 'hannya2026', 'a brand new password')).status, 401);
  const cookie = await app.login('hannah', 'hannya2026');
  for (const [current, next, field] of [['wrong', 'a brand new password', 'current_password'], ['hannya2026', 'short', 'new_password'], ['hannya2026', 'hannya2026', 'new_password'], ['hannya2026', 'visitor2026', 'new_password'], ['hannya2026', 'x'.repeat(201), 'new_password']]) {
    const res = await change(cookie, current, next);
    assert.equal(res.status, 400);
    assert.ok(res.data.field_errors[field], field);
  }
  assert.equal((await app.api('POST', '/api/auth/password', { cookie, raw: true, body: { current_password: 'hannya2026', new_password: 'a brand new password' } })).status, 403, 'without the CSRF token');
  for (let i = 0; i < 9; i++) await change(cookie, 'wrong', 'a brand new password');
  assert.equal((await change(cookie, 'hannya2026', 'a brand new password')).status, 429, 'guessing is limited');
  assert.equal(await signIn('hannah', 'hannya2026'), 200);
  const admin = await app.login('admin', 'admin2026');
  assert.equal((await change(admin, 'admin2026', 'elevenchars')).status, 400, 'administrators need a longer one');
});

test('A Google account has no password to change', async () => {
  const cookie = await app.login('hannah', 'hannya2026');
  app.db.prepare("UPDATE users SET password_hash = '', google_sub = 'x' WHERE username = 'hannah'").run();
  assert.equal((await change(cookie, '', 'a brand new password')).status, 409);
});

test('Production does not start while a published demo password works, and the command fixes it', () => {
  const env = { PATH: process.env.PATH, NODE_ENV: 'production', PORT: '0', PUBLIC_BASE_URL: 'https://cats.example', FURVICE_DB: path.join(folder, 'f.db'), FURVICE_UPLOADS: folder };
  const node = (args, extra = {}) => spawnSync(process.execPath, args.map((a) => (a.endsWith('.js') ? path.join(ROOT, a) : a)), { env: { ...env, ...extra }, encoding: 'utf8', timeout: 2500 });
  const db = createDb(env.FURVICE_DB);
  seedDatabase(db);
  db.prepare("UPDATE users SET is_active = 0 WHERE username = 'claire'").run();
  db.prepare("UPDATE users SET password_hash = ? WHERE username = 'visitor'").run(hashPassword('a private password'));
  db.close();
  const refused = node(['server.js']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /demo password: hannah, admin\./);
  assert.match(node(['scripts/set-password.js', 'admin'], { FURVICE_NEW_PASSWORD: 'too short' }).stderr, /12 characters/);
  assert.match(node(['scripts/set-password.js', 'nobody'], { FURVICE_NEW_PASSWORD: 'a private password' }).stderr, /no account/);
  for (const name of ['hannah', 'admin']) assert.equal(node(['scripts/set-password.js', name], { FURVICE_NEW_PASSWORD: 'a private password' }).status, 0);
  const started = node(['server.js']);
  assert.match(started.stdout, /listening/);
});
