import { fileURLToPath } from 'node:url';
import { migrate as applyMigrations } from 'drizzle-orm/better-sqlite3/migrator';
import { communities } from './schema.js';
import { runImmediate, type Db } from './transaction.js';

/** `packages/db/migrations`, resolved from this file so it works under tsx, vitest and a build. */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../migrations', import.meta.url));

export interface MigrateOptions {
  /** Slug from `COMMUNITY_ID`, e.g. `raidguild`. */
  communityId: string;
  /** Display name from `COMMUNITY_NAME`. */
  communityName: string;
  /** Epoch ms stamped on a newly created community row; defaults to the wall clock. */
  now?: number;
  /** Another migrations folder (upgrade tests from an older schema); default the package's. */
  migrationsFolder?: string;
}

/**
 * Applies every pending migration (including the hand-written triggers) and upserts the single
 * `communities` row (spec Assumptions; constitution VI). Safe to run on every start. A database
 * belongs to one community: seeding a different id into an already seeded file is refused.
 */
export function migrate(
  db: Db,
  { communityId, communityName, now, migrationsFolder = MIGRATIONS_FOLDER }: MigrateOptions,
): void {
  applyMigrations(db, { migrationsFolder });
  runImmediate(db, (tx) => {
    const foreign = tx
      .select({ id: communities.id })
      .from(communities)
      .all()
      .filter((row) => row.id !== communityId);
    if (foreign.length > 0) {
      throw new Error(
        `This database already belongs to community "${foreign[0]?.id}"; refusing to seed "${communityId}" (one community per database).`,
      );
    }
    tx.insert(communities)
      .values({ id: communityId, name: communityName, createdAt: now ?? Date.now() })
      .onConflictDoUpdate({ target: communities.id, set: { name: communityName } })
      .run();
  });
}
