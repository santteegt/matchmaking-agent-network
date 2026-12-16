import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { migrate, openDatabase } from '@mm/db';
import { ConfigError, loadStorageConfig } from '../config.js';

/** `pnpm db:migrate`: applies the migrations to DATABASE_PATH and seeds the community row (T015). */
try {
  const { databasePath, communityId, communityName } = loadStorageConfig();
  mkdirSync(dirname(databasePath), { recursive: true });
  const db = openDatabase(databasePath);
  migrate(db, { communityId, communityName });
  console.log(`Migrated ${databasePath} for community ${communityId}`);
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
