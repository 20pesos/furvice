// Scenario 41: a backup taken while Furvice runs, restored somewhere else, and compared.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createDb } from '../src/db.js';
import { seedDemo } from '../src/demo.js';
import { checkBackup, createBackup, databaseFacts, restoreBackup } from '../src/services/backup.js';
import { picture, startApp } from './helpers.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const script = (name) => path.join(ROOT, 'scripts', name);
let folder;
let app;
let dbPath;
let cookie;

before(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'furvice-backup-'));
  dbPath = path.join(folder, 'live', 'furvice.db');
  app = await startApp({ dbPath, seed: seedDemo });
  cookie = await app.login('hannah', 'hannya2026');
  const { id } = app.db.prepare("SELECT id FROM transactions WHERE owner_id = 1 AND tx_type = 'Expense' AND is_void = 0 LIMIT 1").get();
  const upload = async (urlPath, filename) => {
    const res = await app.api('POST', urlPath, { cookie, body: { filename, data_base64: (await picture()).toString('base64') } });
    assert.ok(res.status < 300, JSON.stringify(res.data));
  };
  await upload(`/api/owner/finances/transactions/${id}/attachments`, 'receipt.png');
  await upload('/api/owner/cats/1/photo', 'cat.png');
});
after(async () => {
  await app.close();
  fs.rmSync(folder, { recursive: true, force: true });
});

test('41. A backup of a running installation restores to the same totals, links and files', async () => {
  const target = path.join(folder, 'backup');
  // Still in the write-ahead log, so copying only the main file would lose it
  await app.api('POST', '/api/owner/finances/transactions', { cookie, body: { tx_type: 'Expense', category: 'Vet Care', payment_method: 'Cash', amount_php: 123.45, tx_date: '2026-01-02', description: 'Just before the backup' } });
  assert.ok(fs.statSync(`${dbPath}-wal`).size > 0);
  const made = await createBackup({ dbPath, uploadsDir: app.uploadsDir, target });
  assert.equal(made.files.length, 3, 'a photo, a receipt and its preview');
  assert.deepEqual([made.problems, made.missing_files], [[], []]);
  assert.deepEqual(checkBackup(target).problems, []);

  const place = { dbPath: path.join(folder, 'restored', 'furvice.db'), uploadsDir: path.join(folder, 'restored', 'uploads') };
  assert.deepEqual(restoreBackup({ folder: target, ...place }).problems, []);
  const db = createDb(place.dbPath);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE description = 'Just before the backup'").get().n, 1);
  assert.deepEqual(databaseFacts(db).owners, databaseFacts(app.db).owners);
  db.close();
  assert.throws(() => restoreBackup({ folder: target, ...place }), /already exists/);
  await assert.rejects(createBackup({ dbPath, uploadsDir: app.uploadsDir, target }), /not empty/);
});

test('41. A damaged backup is refused', async () => {
  const target = path.join(folder, 'damaged');
  const { files } = await createBackup({ dbPath, uploadsDir: app.uploadsDir, target });
  fs.writeFileSync(path.join(target, 'uploads', files[0].name), 'not a picture');
  assert.match(checkBackup(target).problems.join(), /Changed file/);
  fs.appendFileSync(path.join(target, 'furvice.db'), 'x');
  assert.match(checkBackup(target).problems.join(), /changed or damaged/);
  assert.throws(() => restoreBackup({ folder: target, dbPath: path.join(folder, 'no', 'x.db'), uploadsDir: path.join(folder, 'no', 'u') }), /cannot be trusted/);
  assert.equal(fs.existsSync(path.join(folder, 'no')), false);
});

test('No signed-in person can download a backup', async () => {
  for (const as of [cookie, await app.login('admin', 'admin2026')]) {
    for (const url of ['/api/backup', '/api/admin/backup', '/api/owner/backup']) assert.equal((await app.api('GET', url, { cookie: as })).status, 404);
  }
});

test('The commands work, and the first administrator is made without a password on the command line', async () => {
  const env = { PATH: process.env.PATH, FURVICE_DB: path.join(folder, 'new', 'furvice.db'), FURVICE_UPLOADS: app.uploadsDir, FURVICE_ADMIN_PASSWORD: 'a long test password' };
  const node = (name, args) => execFileSync(process.execPath, [script(name), ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.match(node('create-admin.js', ['keeper']), /was added/);
  assert.equal(spawnSync(process.execPath, [script('create-admin.js'), 'keeper'], { env }).status, 1, 'a second one with that name is refused');
  node('worker.js', ['--once']);
  const db = createDb(env.FURVICE_DB);
  assert.deepEqual(db.prepare('SELECT username, role FROM users').all().map((u) => ({ ...u })), [{ username: 'keeper', role: 'superuser' }]);
  assert.ok(db.prepare('SELECT last_success_at AS at FROM worker_status').get().at);
  db.close();
  const target = path.join(folder, 'by-command');
  assert.match(node('backup.js', ['create', target]), /Backup made/);
  assert.match(node('backup.js', ['check', target]), /complete/);
  assert.match(node('backup.js', ['restore', target, '--db', path.join(folder, 'c', 'f.db'), '--uploads', path.join(folder, 'c', 'u')]), /all match/);
  assert.match(node('clean-receipts.js', []), /0 files are not used/);
});
