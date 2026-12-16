import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { createFirstAdmin, isDomainError } from '@mm/core';
import { createRepository, migrate, openDatabase } from '@mm/db';
import { createIdGenerator, sha256Hasher, systemClock } from '../adapters/index.js';
import { ConfigError, loadConfig } from '../config.js';
import { identityContext } from '../identityContext.js';

/**
 * `pnpm --filter @mm/service admin:create --handle <handle> --email <address>`: creates the first
 * admin of a community and prints a one-time sign-in link (15 minutes). Works in production; in the
 * container run `node --import tsx src/cli/admin-create.ts ...`. Refused once an admin exists.
 */
const USAGE = 'Usage: admin:create --handle <handle> --email <address>';

function run(): void {
  let values: { handle?: string; email?: string };
  try {
    ({ values } = parseArgs({
      options: { handle: { type: 'string' }, email: { type: 'string' } },
    }));
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    process.exit(2);
  }
  const { handle, email } = values;
  if (!handle || !email) {
    console.error(USAGE);
    process.exit(2);
  }
  const config = loadConfig();
  mkdirSync(dirname(config.databasePath), { recursive: true });
  const db = openDatabase(config.databasePath);
  try {
    migrate(db, { communityId: config.communityId, communityName: config.communityName });
    const deps = { config, clock: systemClock, ids: createIdGenerator(), hasher: sha256Hasher };
    const result = createRepository(db, config.communityId).transactions.immediate((uow) =>
      createFirstAdmin(uow, { handle, email }, identityContext(deps)),
    );
    if (isDomainError(result)) {
      console.error(result.message);
      process.exitCode = 1;
      return;
    }
    console.log(`Created the admin @${result.member.handle}. Open this link within 15 minutes:`);
    console.log(result.link);
  } finally {
    db.$client.close();
  }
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
