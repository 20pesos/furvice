// Backs up, checks and restores a whole Furvice installation. See "Backups" in README.md.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig } from '../src/config.js';
import { checkBackup, createBackup, restoreBackup } from '../src/services/backup.js';
import { loadEnv, run } from './common.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const USAGE = `Usage:
  node scripts/backup.js create <new folder>
  node scripts/backup.js check <backup folder>
  node scripts/backup.js restore <backup folder> --db <new database file> --uploads <new folder>`;

const describe = (m) => `Version ${m.schema_version}, ${m.counts.transactions} entries, ${m.counts.cats} cats, ${m.counts.reservations} reservations, ${m.files.length} files, made ${m.made_at}.`;
const listed = (problems) => problems.map((p) => `  - ${p}`).join('\n');

run(async () => {
  const [command, folder, ...rest] = process.argv.slice(2);
  if (!folder || !['create', 'check', 'restore'].includes(command)) throw new Error(USAGE);
  const target = path.resolve(folder);

  if (command === 'create') {
    loadEnv(ROOT);
    const { dbPath, uploadsDir } = readConfig({ rootDir: ROOT, args: [] });
    const manifest = await createBackup({ dbPath, uploadsDir, target });
    console.log(`Backup made in ${target}\n${describe(manifest)}`);
    if (manifest.missing_files.length > 0) console.error(`${manifest.missing_files.length} files were already missing from the uploads folder:\n${listed(manifest.missing_files)}`);
    if (manifest.problems.length > 0) console.error(`The database had these problems when it was copied:\n${listed(manifest.problems)}`);
    if (manifest.missing_files.length + manifest.problems.length > 0) process.exitCode = 2;
    return;
  }
  if (command === 'check') {
    const { manifest, problems } = checkBackup(target);
    if (problems.length > 0) throw new Error(`This backup has problems:\n${listed(problems)}`);
    console.log(`The backup is complete and matches its manifest.\n${describe(manifest)}`);
    return;
  }
  const option = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : null);
  if (!option('--db') || !option('--uploads')) throw new Error(USAGE);
  const place = { dbPath: path.resolve(option('--db')), uploadsDir: path.resolve(option('--uploads')) };
  const { manifest, problems } = restoreBackup({ folder: target, ...place });
  if (problems.length > 0) throw new Error(`Restored, but it does not match the backup:\n${listed(problems)}`);
  console.log(`Restored and checked: record counts, each owner's totals, cat shares, reservation links and files all match.\n${describe(manifest)}`);
  console.log(`To use it, start Furvice with FURVICE_DB=${place.dbPath} and FURVICE_UPLOADS=${place.uploadsDir}.`);
});
