// Optional: records automatic planned payments when they are due, without anyone opening Furvice.
// Run one beside the server, against the same database. See "Automatic entries" in README.md.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig } from '../src/config.js';
import { createDb } from '../src/db.js';
import { runWorkerRound } from '../src/services/worker.js';
import { loadEnv, run } from './common.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

run(async () => {
  loadEnv(ROOT);
  const minutes = Number(process.env.WORKER_MINUTES || 15);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new Error('WORKER_MINUTES must be a whole number from 1 to 1440.');
  const { dbPath } = readConfig({ rootDir: ROOT, args: [] });
  const db = createDb(dbPath);
  const once = process.argv.includes('--once');
  const round = () => {
    try {
      const r = runWorkerRound(db, minutes * 60);
      if (r.processed > 0 || r.failed > 0 || r.error) console.log(`${new Date().toISOString()} ${r.processed} recorded, ${r.failed} need attention${r.error ? `, problem: ${r.error}` : ''}`);
      return !r.error;
    } catch (err) {
      console.error(`${new Date().toISOString()} ${err.message}`);
      return false;
    }
  };
  const worked = round();
  if (once) {
    db.close();
    if (!worked) process.exitCode = 1;
    return;
  }
  console.log(`Checking for due entries every ${minutes} minutes. Stop with Ctrl+C.`);
  const timer = setInterval(round, minutes * 60_000);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      clearInterval(timer);
      db.close();
    });
  }
});
