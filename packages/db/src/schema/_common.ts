import { sql, type SQL } from 'drizzle-orm';
import { check, integer, text, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import { communities } from './communities.js';

/** `id TEXT PRIMARY KEY` holding a ULID (data-model "Conventions"). */
export const idColumn = () => text('id').primaryKey();

/** `community_id TEXT NOT NULL REFERENCES communities(id)`: on every table but `communities` (FR-001). */
export const communityIdColumn = () =>
  text('community_id')
    .notNull()
    .references((): AnySQLiteColumn => communities.id);

/** INTEGER epoch milliseconds UTC. */
export const epochMs = (name: string) => integer(name);

export const createdAtColumn = () => epochMs('created_at').notNull();

/** SQL literal list: `'a', 'b'`. Values are code constants, never user input. */
function literals(values: readonly string[]): SQL {
  return sql.join(
    values.map((v) => sql.raw(`'${v.replace(/'/g, "''")}'`)),
    sql.raw(', '),
  );
}

/** `check(name, col IN (...))`; NULL passes (SQL CHECK semantics), so nullable enums need no extra clause. */
export const oneOf = (name: string, column: AnySQLiteColumn, values: readonly string[]) =>
  check(name, sql`${column} IN (${literals(values)})`);

/** `check(name, json_valid(col))` for JSON stored as TEXT. NULL passes. */
export const validJson = (name: string, column: AnySQLiteColumn) =>
  check(name, sql`json_valid(${column})`);
