// Lists receipt files that no entry refers to any more, left by an interrupted upload or removal.
// Nothing is removed without --remove, and files younger than a day are never touched.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig } from '../src/config.js';
import { createDb } from '../src/db.js';
import { cleanReceiptFolder } from '../src/services/attachments.js';
import { loadEnv, run } from './common.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

run(async () => {
  loadEnv(ROOT);
  const { dbPath, uploadsDir } = readConfig({ rootDir: ROOT, args: [] });
  const remove = process.argv.includes('--remove');
  const db = createDb(dbPath);
  const { removed } = cleanReceiptFolder(db, uploadsDir, { dryRun: !remove });
  db.close();
  removed.forEach((name) => console.log(name));
  console.log(remove ? `${removed.length} files removed.` : `${removed.length} files are not used. Run again with --remove to remove them.`);
});
