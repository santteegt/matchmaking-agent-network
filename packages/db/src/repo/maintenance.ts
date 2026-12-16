import { and, eq, inArray, isNotNull, isNull, lt, lte, not, or, sql } from 'drizzle-orm';
import type { MaintenanceRepository, Negotiation } from '@mm/core';
import {
  idempotencyRecords,
  launchJtis,
  magicLinkTokens,
  negotiations,
  proposalVersions,
  rateLimitCounters,
  TERMINAL_NEGOTIATION_STATUSES,
} from '../schema.js';
import type { Tx } from '../transaction.js';
import { toNegotiation } from './negotiations.js';

/** Maintenance queries and purges (research R13), filtered by `community_id`. */
export function createMaintenanceRepository(tx: Tx, communityId: string): MaintenanceRepository {
  const nonTerminal = not(inArray(negotiations.status, [...TERMINAL_NEGOTIATION_STATUSES]));
  return {
    listOverdueNegotiations(now): Negotiation[] {
      return tx
        .select()
        .from(negotiations)
        .where(
          and(
            eq(negotiations.communityId, communityId),
            nonTerminal,
            lte(negotiations.deadlineAt, now),
          ),
        )
        .orderBy(negotiations.deadlineAt, negotiations.id)
        .all()
        .map(toNegotiation);
    },

    listNegotiationsWithOverdueVersion(now): Negotiation[] {
      const rows = tx
        .select({ n: negotiations })
        .from(negotiations)
        .innerJoin(
          proposalVersions,
          and(
            eq(proposalVersions.negotiationId, negotiations.id),
            eq(proposalVersions.versionNo, negotiations.currentVersionNo),
          ),
        )
        .where(
          and(
            eq(negotiations.communityId, communityId),
            inArray(negotiations.status, ['open', 'negotiating', 'provisional']),
            eq(proposalVersions.status, 'current'),
            lte(proposalVersions.expiresAt, now),
          ),
        )
        .orderBy(negotiations.id)
        .all();
      return rows.map((r) => toNegotiation(r.n));
    },

    listStalledCandidates(before): Negotiation[] {
      return tx
        .select()
        .from(negotiations)
        .where(
          and(
            eq(negotiations.communityId, communityId),
            nonTerminal,
            eq(negotiations.stalledFlag, false),
            lt(negotiations.lastTurnAt, before),
          ),
        )
        .orderBy(negotiations.lastTurnAt, negotiations.id)
        .all()
        .map(toNegotiation);
    },

    setStalled(negotiationId, at): void {
      tx.update(negotiations)
        .set({ stalledFlag: true, stalledAt: at, updatedAt: at })
        .where(and(eq(negotiations.communityId, communityId), eq(negotiations.id, negotiationId)))
        .run();
    },

    purgeIdempotencyBefore(createdBefore): number {
      return tx
        .delete(idempotencyRecords)
        .where(
          and(
            eq(idempotencyRecords.communityId, communityId),
            lt(idempotencyRecords.createdAt, createdBefore),
          ),
        )
        .run().changes;
    },

    purgeLaunchJtisBefore(expiresBefore): number {
      return tx
        .delete(launchJtis)
        .where(
          and(eq(launchJtis.communityId, communityId), lt(launchJtis.expiresAt, expiresBefore)),
        )
        .run().changes;
    },

    purgeMagicLinks(now): number {
      return tx
        .delete(magicLinkTokens)
        .where(
          and(
            eq(magicLinkTokens.communityId, communityId),
            or(isNotNull(magicLinkTokens.usedAt), lte(magicLinkTokens.expiresAt, now)),
          ),
        )
        .run().changes;
    },

    purgeRateWindowsBefore(windowStartBefore): number {
      return tx
        .delete(rateLimitCounters)
        .where(
          and(
            eq(rateLimitCounters.communityId, communityId),
            lt(rateLimitCounters.windowStart, windowStartBefore),
          ),
        )
        .run().changes;
    },
  };
}

// Keep the helpers used only by type-narrowed branches referenced so eslint sees them as used.
void isNull;
void sql;
