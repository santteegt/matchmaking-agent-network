import { and, eq, gt, lte } from 'drizzle-orm';
import {
  IDEMPOTENCY_WINDOW_MS,
  type IdempotencyRecord,
  type IdempotencyRepository,
} from '@mm/core';
import { idempotencyRecords } from '../schema.js';
import type { Tx } from '../transaction.js';

/**
 * Replay records keyed by `(credential_id, key)` (research R3, FR-040). The 24-hour window is
 * enforced here, at lookup, not only by the maintenance purge (review D8).
 */
export function createIdempotencyRepository(tx: Tx, communityId: string): IdempotencyRepository {
  return {
    get(credentialId: string, key: string, now: number): IdempotencyRecord | null {
      const row = tx
        .select()
        .from(idempotencyRecords)
        .where(
          and(
            eq(idempotencyRecords.communityId, communityId),
            eq(idempotencyRecords.credentialId, credentialId),
            eq(idempotencyRecords.key, key),
            gt(idempotencyRecords.createdAt, now - IDEMPOTENCY_WINDOW_MS),
          ),
        )
        .get();
      if (!row) return null;
      return {
        credentialId: row.credentialId,
        key: row.key,
        requestFingerprint: row.requestFingerprint,
        responseStatus: row.responseStatus,
        responseBody: row.responseBody,
        responseHash: row.responseHash,
        createdAt: row.createdAt,
      };
    },

    put(record: IdempotencyRecord): void {
      const result = tx
        .insert(idempotencyRecords)
        .values({
          communityId,
          credentialId: record.credentialId,
          key: record.key,
          requestFingerprint: record.requestFingerprint,
          responseStatus: record.responseStatus,
          responseBody: record.responseBody,
          responseHash: record.responseHash,
          createdAt: record.createdAt,
        })
        .onConflictDoUpdate({
          target: [idempotencyRecords.credentialId, idempotencyRecords.key],
          set: {
            requestFingerprint: record.requestFingerprint,
            responseStatus: record.responseStatus,
            responseBody: record.responseBody,
            responseHash: record.responseHash,
            createdAt: record.createdAt,
          },
          // Only a record out of the window is replaced; a live one is a duplicate (thrown below).
          setWhere: lte(idempotencyRecords.createdAt, record.createdAt - IDEMPOTENCY_WINDOW_MS),
        })
        .run();
      if (result.changes === 0) {
        throw new Error(
          `idempotency: a live record exists for (${record.credentialId}, ${record.key})`,
        );
      }
    },
  };
}
