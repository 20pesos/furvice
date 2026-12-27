import path from 'node:path';

export function loadEnv(rootDir) {
  try {
    process.loadEnvFile(path.join(rootDir, '.env'));
  } catch {
    // .env is optional
  }
}

/** Runs a command and reports a refusal as one readable message. */
export function run(main) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}

/** From the named variable or standard input, never from the command line. */
export async function readPassword(variable) {
  if (process.env[variable]) return process.env[variable];
  if (process.stdin.isTTY) console.log('Type the password and press Enter. It is shown while you type.');
  let text = '';
  for await (const chunk of process.stdin) {
    text += chunk;
    if (text.includes('\n')) break;
  }
  return text.split(/\r?\n/)[0];
}
