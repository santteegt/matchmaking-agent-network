import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { serve } from '@hono/node-server';
import { createRepository, migrate, openDatabase } from '@mm/db';
import { createIdGenerator, sha256Hasher, systemClock } from './adapters/index.js';
import { ConfigError, loadConfig } from './config.js';
import { createApp, createLogger } from './http/app.js';
import { startMaintenanceJob } from './jobs/maintenance.js';
import { createMailer } from './mail/index.js';

function main(): void {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);

  mkdirSync(dirname(config.databasePath), { recursive: true });
  const db = openDatabase(config.databasePath);
  migrate(db, { communityId: config.communityId, communityName: config.communityName });
  const repository = createRepository(db, config.communityId);

  const deps = {
    config,
    db,
    clock: systemClock,
    ids: createIdGenerator(),
    hasher: sha256Hasher,
    repository,
    mailer: createMailer(config),
    logger,
  };
  const app = createApp(deps);
  const maintenance = startMaintenanceJob(deps);

  const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
    logger.info(
      { port: info.port, base_path: config.basePath, community: config.communityId },
      'agent matchmaker listening',
    );
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutting down');
    maintenance.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

try {
  main();
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
