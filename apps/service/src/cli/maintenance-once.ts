import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createRepository, migrate, openDatabase } from '@mm/db';
import { createIdGenerator, sha256Hasher, systemClock } from '../adapters/index.js';
import { ConfigError, loadConfig } from '../config.js';
import { createLogger } from '../http/logger.js';
import { runMaintenanceOnce } from '../jobs/maintenance.js';

/**
 * `pnpm --filter @mm/service maintenance:once` (tasks T121; quickstart "Run maintenance once"): runs
 * the same pass as the in-process job once and prints the counts as JSON.
 */
function run(): void {
  const config = loadConfig();
  mkdirSync(dirname(config.databasePath), { recursive: true });
  const db = openDatabase(config.databasePath);
  migrate(db, { communityId: config.communityId, communityName: config.communityName });
  const repository = createRepository(db, config.communityId);
  const counts = runMaintenanceOnce({
    config,
    db,
    clock: systemClock,
    ids: createIdGenerator(),
    hasher: sha256Hasher,
    repository,
    logger: createLogger('silent'),
  });
  console.log(JSON.stringify(counts));
  db.$client.close();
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
