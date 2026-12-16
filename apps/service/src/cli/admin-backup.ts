import { chmodSync, existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openDatabase } from '@mm/db';
import { ConfigError, loadStorageConfig } from '../config.js';

/**
 * `pnpm --filter @mm/service admin:backup` (task T124, research R15): writes a consistent snapshot of
 * the database with `VACUUM INTO` to `backup-<YYYYMMDD-HHmmss>.db` in the directory of DATABASE_PATH
 * (the volume), prints the path and the size, and refuses to overwrite an existing file. The operator
 * copies the file off the volume.
 */
const pad = (n: number): string => String(n).padStart(2, '0');

function timestamp(d: Date): string {
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

function run(): void {
  const { databasePath } = loadStorageConfig();
  if (databasePath === ':memory:') {
    console.error('admin:backup needs a file database, DATABASE_PATH is :memory:');
    process.exit(1);
  }
  if (!existsSync(databasePath)) {
    console.error(`admin:backup: no database at ${databasePath}`);
    process.exit(1);
  }
  const target = resolve(join(dirname(databasePath), `backup-${timestamp(new Date())}.db`));
  if (existsSync(target)) {
    console.error(`admin:backup refuses to overwrite ${target}; retry in a second`);
    process.exit(1);
  }
  const db = openDatabase(databasePath);
  try {
    db.$client.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  } finally {
    db.$client.close();
  }
  chmodSync(target, 0o600); // member data and credential hashes
  console.log(`Backup written: ${target} (${statSync(target).size} bytes)`);
}

try {
  run();
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
