import fs from 'node:fs';
import path from 'node:path';
import { googleConfigFromEnv } from './google.js';

const isOn = (value) => ['1', 'true', 'yes'].includes(String(value || '').toLowerCase());

function writableFolder(folder) {
  try {
    if (!fs.statSync(folder).isDirectory()) return false;
    fs.accessSync(folder, fs.constants.R_OK | fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Settings from the environment and command line. In production nothing is assumed: a missing
 * database or folder stops the start with a reason, instead of quietly beginning with an empty one.
 */
export function readConfig({ env = process.env, args = process.argv.slice(2), rootDir }) {
  const isProduction = env.NODE_ENV === 'production';
  const demo = args.includes('--demo') || isOn(env.FURVICE_DEMO);
  const init = args.includes('--init') || isOn(env.FURVICE_INIT);
  const dbPath = path.resolve(rootDir, env.FURVICE_DB || path.join('data', demo ? 'demo.db' : 'furvice.db'));
  const uploadsDir = path.resolve(rootDir, env.FURVICE_UPLOADS || 'uploads');
  const google = googleConfigFromEnv(env);
  const port = Number(env.PORT || 3000);
  const problems = [];

  if (!Number.isInteger(port) || port < 0 || port > 65535) problems.push('PORT must be a number from 0 to 65535.');
  if (google.publicBaseUrl && !/^https?:\/\/[^/]+$/.test(google.publicBaseUrl)) problems.push('PUBLIC_BASE_URL must look like https://example.com, without a path.');
  if (isProduction) {
    if (demo) problems.push('Demo mode cannot run in production. Remove --demo and FURVICE_DEMO.');
    if (!env.FURVICE_DB) problems.push('Set FURVICE_DB to the database file on permanent storage.');
    if (!env.FURVICE_UPLOADS) problems.push('Set FURVICE_UPLOADS to the uploads folder on permanent storage.');
    if (!google.publicBaseUrl.startsWith('https://')) problems.push('Set PUBLIC_BASE_URL to the https:// address people open.');
    if (env.FURVICE_DB && !writableFolder(path.dirname(dbPath))) problems.push(`The database folder does not exist or cannot be written: ${path.dirname(dbPath)}`);
    else if (env.FURVICE_DB && !init && !fs.existsSync(dbPath)) {
      problems.push(`No database was found at ${dbPath}. Check that the storage is attached. To start a new, empty one on purpose, run once with --init.`);
    }
    if (env.FURVICE_UPLOADS && !writableFolder(uploadsDir)) problems.push(`The uploads folder does not exist or cannot be written: ${uploadsDir}`);
  }
  if (problems.length > 0) throw new Error(`Furvice cannot start:\n${problems.map((p) => `  - ${p}`).join('\n')}`);

  return {
    isProduction, demo, dbPath, uploadsDir, google, port,
    host: env.HOST || '127.0.0.1',
    trustProxy: isOn(env.TRUST_PROXY),
    secureCookies: isProduction || google.publicBaseUrl.startsWith('https://')
  };
}
