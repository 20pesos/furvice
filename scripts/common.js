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
