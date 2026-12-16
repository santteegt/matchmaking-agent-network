import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema.js';

/** The typed Drizzle handle over one better-sqlite3 connection. `db.$client` is the raw connection. */
export type Db = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

/** The handle passed to a transaction function; it has the same query builders as `Db`. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Opens (creating if needed) the SQLite file at `path` with the pragmas the service relies on:
 * WAL (readers do not block the writer), a 5 s busy timeout, enforced foreign keys and
 * `synchronous=NORMAL` (safe with WAL). Pass `:memory:` for a throwaway database. With
 * `readonly: true` the file must exist, nothing can be written and the pragmas that change the
 * database file (journal mode, synchronous) are skipped.
 */
export function openDatabase(path: string, options: { readonly?: boolean } = {}): Db {
  const readonly = options.readonly === true;
  const client = new Database(path, readonly ? { readonly: true, fileMustExist: true } : {});
  if (!readonly) client.pragma('journal_mode = WAL');
  client.pragma('busy_timeout = 5000');
  client.pragma('foreign_keys = ON');
  if (!readonly) client.pragma('synchronous = NORMAL');
  return drizzle(client, { schema });
}

function assertSynchronous<T>(result: T): T {
  if (
    result !== null &&
    typeof result === 'object' &&
    typeof (result as { then?: unknown }).then === 'function'
  ) {
    // Throwing inside the transaction callback rolls it back. An async function would otherwise
    // commit before its awaited work ran (research R2: no network or timer may interleave).
    throw new TypeError('transaction functions must be synchronous');
  }
  return result;
}

/**
 * Runs `fn` in one `BEGIN IMMEDIATE` transaction: the write lock is taken up front, so concurrent
 * mutations serialise and the second sees the first one's writes (research R2, FR-019, FR-039).
 * `fn` is synchronous by design. A throw rolls everything back; a return commits.
 */
export function runImmediate<T>(db: Db, fn: (tx: Tx) => T): T {
  return db.transaction((tx) => assertSynchronous(fn(tx)), { behavior: 'immediate' });
}

/**
 * Runs `fn` in one deferred transaction: every read inside sees one consistent snapshot (exports,
 * multi-query reads). It takes no write lock, so `fn` must not write.
 */
export function runRead<T>(db: Db, fn: (tx: Tx) => T): T {
  return db.transaction((tx) => assertSynchronous(fn(tx)), { behavior: 'deferred' });
}
