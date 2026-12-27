// Sets a new password for any account and signs it out everywhere. For someone who forgot theirs, and
// for the demo accounts older versions created. See "Passwords" in docs/operations.md.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword, passwordProblem } from '../src/auth.js';
import { readConfig } from '../src/config.js';
import { createDb, withTransaction } from '../src/db.js';
import { loadEnv, readPassword, run } from './common.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

run(async () => {
  loadEnv(ROOT);
  const [name, ...rest] = process.argv.slice(2);
  if (!name || rest.length > 0) throw new Error('Usage: node scripts/set-password.js <username>\nThe password is read from FURVICE_NEW_PASSWORD or typed.');
  const { dbPath } = readConfig({ rootDir: ROOT, args: [] });
  if (!fs.existsSync(dbPath)) throw new Error(`No database was found at ${dbPath}.`);
  const db = createDb(dbPath);
  try {
    const user = db.prepare('SELECT id, username, role, password_hash FROM users WHERE LOWER(username) = ?').get(name.toLowerCase());
    if (!user) throw new Error(`There is no account named ${name}.`);
    if (!user.password_hash) throw new Error('This account signs in with Google and has no password.');
    const password = await readPassword('FURVICE_NEW_PASSWORD');
    const problem = passwordProblem(password, user.role);
    if (problem) throw new Error(problem);
    const hash = hashPassword(password);
    withTransaction(db, () => {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    });
    console.log(`The password of ${user.username} was changed, and they are signed out everywhere.`);
  } finally {
    db.close();
  }
});
