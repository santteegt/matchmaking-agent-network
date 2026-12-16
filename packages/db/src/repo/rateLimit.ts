import { and, eq, sql } from 'drizzle-orm';
import type { RateCounterKey, RateLimitRepository } from '@mm/core';
import { rateLimitCounters } from '../schema.js';
import type { Tx } from '../transaction.js';

/** Fixed-window counters (research R8, FR-006a). */
export function createRateLimitRepository(tx: Tx, communityId: string): RateLimitRepository {
  const keyMatch = (key: RateCounterKey) =>
    and(
      eq(rateLimitCounters.communityId, communityId),
      eq(rateLimitCounters.credentialId, key.credentialId),
      eq(rateLimitCounters.limitKey, key.limitKey),
      eq(rateLimitCounters.scopeId, key.scopeId),
      eq(rateLimitCounters.windowStart, key.windowStart),
    );

  return {
    get(key: RateCounterKey): number {
      return (
        tx
          .select({ count: rateLimitCounters.count })
          .from(rateLimitCounters)
          .where(keyMatch(key))
          .get()?.count ?? 0
      );
    },

    increment(key: RateCounterKey): number {
      // The port carries no clock, so a counter row is stamped with the start of its window.
      const row = tx
        .insert(rateLimitCounters)
        .values({
          communityId,
          credentialId: key.credentialId,
          limitKey: key.limitKey,
          scopeId: key.scopeId,
          windowStart: key.windowStart,
          count: 1,
          createdAt: key.windowStart,
        })
        .onConflictDoUpdate({
          target: [
            rateLimitCounters.credentialId,
            rateLimitCounters.limitKey,
            rateLimitCounters.scopeId,
            rateLimitCounters.windowStart,
          ],
          set: { count: sql`${rateLimitCounters.count} + 1` },
        })
        .returning({ count: rateLimitCounters.count })
        .get();
      return row.count;
    },
  };
}
