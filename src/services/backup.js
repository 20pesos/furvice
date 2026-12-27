import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { sqlCentavos } from '../money.js';
import { listAccounts, totalCash } from './accounts.js';

// A backup is one folder: the database, every photo and receipt the database refers to, and a
// manifest with the size and checksum of each file and the figures to compare after a restore.
// It holds every cattery's records, so only the person who runs the server can make or read one.

const MANIFEST = 'manifest.json';
const DB_FILE = 'furvice.db';
const FILES = 'uploads';

const checksum = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const isEmpty = (folder) => !fs.existsSync(folder) || fs.readdirSync(folder).length === 0;

function openReadOnly(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  db.exec('PRAGMA busy_timeout = 5000;');
  return db;
}

/** Every file the database refers to, as a path inside the uploads folder. */
function referencedFiles(db) {
  const photos = db.prepare("SELECT photo_path FROM cats WHERE photo_path LIKE '/uploads/%'").all().map((c) => path.basename(c.photo_path));
  const receipts = db.prepare('SELECT stored_name, preview_name FROM transaction_attachments').all()
    .flatMap((a) => [a.stored_name, a.preview_name]).filter(Boolean).map((name) => path.join('receipts', path.basename(name)));
  return [...new Set([...photos, ...receipts])].sort();
}

/** What has to be the same after a restore, and a list of records that contradict each other. */
export function databaseFacts(db) {
  const version = db.prepare('PRAGMA user_version').get().user_version;
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((t) => t.name);
  const counts = Object.fromEntries(tables.map((name) => [name, db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n]));
  const owners = db.prepare("SELECT id FROM users WHERE role = 'owner' ORDER BY id").all().map(({ id }) => ({
    id,
    cash_centavos: totalCash(listAccounts(db, id)),
    ...db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN tx_type = 'Income' THEN ${sqlCentavos('amount_php')} END), 0) AS income_centavos,
        COALESCE(SUM(CASE WHEN tx_type = 'Expense' THEN ${sqlCentavos('amount_php')} END), 0) AS expense_centavos
      FROM transactions WHERE owner_id = ? AND is_void = 0`).get(id),
    shares_centavos: db.prepare(`
      SELECT COALESCE(SUM(${sqlCentavos('s.allocated_amount_php')}), 0) AS n FROM transaction_allocations s
      JOIN transactions t ON t.id = s.transaction_id WHERE t.owner_id = ? AND t.is_void = 0`).get(id).n
  }));

  const problems = [];
  const broken = (sql, message) => {
    const { n } = db.prepare(sql).get();
    if (n > 0) problems.push(`${message}: ${n}`);
  };
  const integrity = db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check);
  if (integrity.join() !== 'ok') problems.push(`Integrity check: ${integrity.slice(0, 3).join('; ')}`);
  const orphans = db.prepare('PRAGMA foreign_key_check').all().length;
  if (orphans > 0) problems.push(`Links to records that do not exist: ${orphans}`);
  broken(`
    SELECT COUNT(*) AS n FROM (
      SELECT t.id FROM transactions t JOIN transaction_allocations s ON s.transaction_id = t.id
      GROUP BY t.id HAVING SUM(${sqlCentavos('s.allocated_amount_php')}) != ${sqlCentavos('MAX(t.amount_php)')}
    )`, 'Shared expenses whose cat shares do not add up');
  broken(`
    SELECT COUNT(*) AS n FROM reservation_payments p LEFT JOIN transactions t ON t.id = p.linked_transaction_id
    WHERE p.verified = 1 AND p.is_void = 0 AND (t.id IS NULL OR t.is_void = 1 OR ${sqlCentavos('t.amount_php')} != ${sqlCentavos('p.amount_php')})`, 'Verified buyer payments without matching income');
  broken(`
    SELECT COUNT(*) AS n FROM reservation_refunds r LEFT JOIN transactions t ON t.id = r.linked_transaction_id
    WHERE t.id IS NULL OR t.is_void = 1`, 'Refunds without their expense');
  return { version, counts, owners, problems };
}

/**
 * Makes a backup in `target`, a folder that does not exist yet or is empty. It can run while Furvice
 * is in use: SQLite takes the snapshot, and only files that snapshot refers to are copied.
 */
export async function createBackup({ dbPath, uploadsDir, target }) {
  if (!fs.existsSync(dbPath)) throw new Error(`No database was found at ${dbPath}.`);
  if (!isEmpty(target)) throw new Error(`${target} is not empty. Choose a new folder for each backup.`);
  fs.mkdirSync(path.join(target, FILES, 'receipts'), { recursive: true, mode: 0o700 }); // private records: only this system user reads them
  const copy = path.join(target, DB_FILE);
  const source = openReadOnly(dbPath);
  try {
    await backup(source, copy);
  } finally {
    source.close();
  }
  // One plain file, without a separate write-ahead log beside it
  const settled = new DatabaseSync(copy);
  settled.exec('PRAGMA journal_mode = DELETE;');
  settled.close();

  const db = openReadOnly(copy);
  let facts;
  let wanted;
  try {
    facts = databaseFacts(db);
    wanted = referencedFiles(db);
  } finally {
    db.close();
  }
  const missing = [];
  const files = [];
  for (const name of wanted) {
    const to = path.join(target, FILES, name);
    try {
      fs.copyFileSync(path.join(uploadsDir, name), to);
      files.push({ name: name.split(path.sep).join('/'), size: fs.statSync(to).size, sha256: checksum(to) });
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      missing.push(name);
    }
  }
  const manifest = {
    made_at: new Date().toISOString(), schema_version: facts.version,
    database: { size: fs.statSync(copy).size, sha256: checksum(copy) },
    counts: facts.counts, owners: facts.owners, problems: facts.problems, files, missing_files: missing
  };
  fs.writeFileSync(path.join(target, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/** Compares a database and an uploads folder with the manifest. Returns everything that differs. */
function compare(manifest, dbPath, uploadsDir) {
  const problems = [];
  const db = openReadOnly(dbPath);
  try {
    const facts = databaseFacts(db);
    if (facts.version !== manifest.schema_version) problems.push(`The database is version ${facts.version}, the backup was version ${manifest.schema_version}.`);
    if (JSON.stringify(facts.counts) !== JSON.stringify(manifest.counts)) problems.push('The number of records differs.');
    if (JSON.stringify(facts.owners) !== JSON.stringify(manifest.owners)) problems.push('The cash, income, expense or cat share totals differ.');
    problems.push(...facts.problems.filter((p) => !manifest.problems.includes(p)));
  } finally {
    db.close();
  }
  for (const f of manifest.files) {
    const file = path.join(uploadsDir, f.name);
    if (!fs.existsSync(file)) problems.push(`Missing file: ${f.name}`);
    else if (checksum(file) !== f.sha256) problems.push(`Changed file: ${f.name}`);
  }
  return problems;
}

const readManifest = (folder) => {
  const file = path.join(folder, MANIFEST);
  if (!fs.existsSync(file)) throw new Error(`${folder} is not a finished backup: it has no ${MANIFEST}.`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
};

export function checkBackup(folder) {
  const manifest = readManifest(folder);
  const copy = path.join(folder, DB_FILE);
  if (!fs.existsSync(copy)) return { manifest, problems: [`Missing file: ${DB_FILE}`] };
  if (checksum(copy) !== manifest.database.sha256) return { manifest, problems: ['The database file was changed or damaged.'] };
  return { manifest, problems: compare(manifest, copy, path.join(folder, FILES)) };
}

/** Restores into new places only, so a running or damaged installation is never overwritten. */
export function restoreBackup({ folder, dbPath, uploadsDir }) {
  const { manifest, problems } = checkBackup(folder);
  if (problems.length > 0) throw new Error(`This backup cannot be trusted:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  if ([dbPath, `${dbPath}-wal`, `${dbPath}-shm`].some((f) => fs.existsSync(f))) throw new Error(`${dbPath} already exists. Restore to a new path, check it, then point Furvice at it.`);
  if (!isEmpty(uploadsDir)) throw new Error(`${uploadsDir} is not empty. Restore to a new folder.`);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.mkdirSync(path.join(uploadsDir, 'receipts'), { recursive: true });
  fs.copyFileSync(path.join(folder, DB_FILE), dbPath, fs.constants.COPYFILE_EXCL);
  for (const f of manifest.files) fs.copyFileSync(path.join(folder, FILES, f.name), path.join(uploadsDir, f.name));
  return { manifest, problems: compare(manifest, dbPath, uploadsDir) };
}
