// Adds the first administrator to a new installation. The password comes from FURVICE_ADMIN_PASSWORD
// or standard input, never from the command line, where other programs and the shell history see it.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword, passwordProblem } from '../src/auth.js';
import { readConfig } from '../src/config.js';
import { createDb } from '../src/db.js';
import { ensureDefaultTerms } from '../src/seed.js';
import { loadEnv, readPassword, run } from './common.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

run(async () => {
  loadEnv(ROOT);
  const [name, ...rest] = process.argv.slice(2).filter((a) => a !== '--init');
  const username = String(name || '').toLowerCase();
  if (rest.length > 0) throw new Error('Give only the username. The password is read from FURVICE_ADMIN_PASSWORD or typed.');
  if (!/^[a-z0-9._-]{3,32}$/.test(username)) throw new Error('Usage: node scripts/create-admin.js <username>\nThe username is 3 to 32 letters, numbers, dots, underscores or hyphens.');
  const { dbPath } = readConfig({ rootDir: ROOT });
  const password = await readPassword('FURVICE_ADMIN_PASSWORD');
  const problem = passwordProblem(password, 'superuser');
  if (problem) throw new Error(problem);
  const db = createDb(dbPath);
  try {
    ensureDefaultTerms(db);
    if (db.prepare('SELECT 1 FROM users WHERE LOWER(username) = ?').get(username)) throw new Error('That username already exists. Nothing was changed.');
    db.prepare(`
      INSERT INTO users (username, display_name, cattery_name, password_hash, role, is_active, created_at) VALUES (?, ?, '', ?, 'superuser', 1, ?)
    `).run(username, 'Administrator', hashPassword(password), new Date().toISOString());
  } finally {
    db.close();
  }
  console.log(`Administrator ${username} was added. Sign in to add cattery accounts.`);
});
