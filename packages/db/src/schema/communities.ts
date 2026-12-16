import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** One row, seeded by the first migration; the only table without `community_id`. */
export const communities = sqliteTable('communities', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: integer('created_at').notNull(),
});
