import { existsSync } from 'node:fs';
import { parseSince } from '@mm/core';
import { openDatabase } from '@mm/db';
import { ConfigError, loadStorageConfig } from '../config.js';
import { checkUnreadEvents } from '../pilot/pilotCheck.js';

/**
 * `pnpm --filter @mm/service pilot:check [--since <value>]` (SC-005, the pilot's close-out):
 * prints one JSON document on stdout with the inbox events still unacknowledged although their
 * member's agent checked in after they were created. Opens the database read-only and writes
 * nothing; it also runs in the image: `node --import tsx src/cli/pilot-check.ts --since <instant>`.
 * `--since` takes the pilot report's forms (`YYYY-MM-DD` or an ISO 8601 date-time with a zone).
 * Exit codes: 0 criterion met, 1 not met, 2 usage or configuration error.
 */
function fail(message: string): never {
  console.error(`pilot:check: ${message}`);
  process.exit(2);
}

function parseArgs(argv: string[]): { since: number | null } {
  let since: number | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;
    let value: string | undefined;
    if (arg === '--since') {
      value = argv[i + 1];
      i += 1;
      if (value === undefined) fail('--since needs a value, for example 2026-11-14T00:00:00Z');
    } else if (arg.startsWith('--since=')) value = arg.slice('--since='.length);
    else fail(`unknown argument ${arg}; usage: pilot-check [--since <value>]`);
    const parsed = parseSince(value.trim());
    if (parsed === null)
      fail('--since must be a date (YYYY-MM-DD) or an ISO 8601 date-time with a time zone');
    since = parsed;
  }
  return { since };
}

function run(): void {
  const { since } = parseArgs(process.argv.slice(2));
  const { databasePath } = loadStorageConfig();
  if (databasePath === ':memory:' || !existsSync(databasePath))
    fail(`no database file at ${databasePath}`);
  const db = openDatabase(databasePath, { readonly: true });
  try {
    const result = checkUnreadEvents(db, since, Date.now());
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.sc_005_met ? 0 : 1;
  } finally {
    db.$client.close();
  }
}

try {
  run();
} catch (error) {
  if (error instanceof ConfigError) fail(error.message);
  throw error;
}
