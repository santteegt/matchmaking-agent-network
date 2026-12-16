import { and, eq, gte, inArray, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import type { DecisionLatencyRow, EpochMs, ReportRepository } from '@mm/core';
import {
  auditEntries,
  credentials,
  deals,
  decisions,
  inboxEvents,
  listings,
  members,
  negotiations,
  TERMINAL_NEGOTIATION_STATUSES,
} from '../schema.js';
import type { Tx } from '../transaction.js';

/**
 * Pilot metrics (research R14), SQL over the audit trail, events, decisions, deals and credentials.
 * With `since` (task T132, inclusive, epoch ms) each figure counts only what happened at or after it:
 * audit `at`, listing `created_at`, deal `approved_at`, a terminal negotiation's `ended_at` (falling
 * back to `updated_at`), decision `created_at`, credential `created_at` or `last_checkin_at`.
 */
export function createReportRepository(tx: Tx, communityId: string): ReportRepository {
  const count = (row: { n: number } | undefined): number => row?.n ?? 0;
  const from = (since: EpochMs | null, column: Parameters<typeof gte>[0]): SQL | undefined =>
    since === null ? undefined : gte(column, since);
  const endedFrom = (since: EpochMs | null): SQL | undefined =>
    since === null
      ? undefined
      : sql`COALESCE(${negotiations.endedAt}, ${negotiations.updatedAt}) >= ${since}`;
  return {
    countActiveMembers(since): number {
      return count(
        tx
          .select({ n: sql<number>`count(DISTINCT ${auditEntries.actorMemberId})` })
          .from(auditEntries)
          .where(
            and(
              eq(auditEntries.communityId, communityId),
              isNotNull(auditEntries.actorMemberId),
              from(since, auditEntries.at),
            ),
          )
          .get(),
      );
    },

    countListings(since): number {
      return count(
        tx
          .select({ n: sql<number>`count(*)` })
          .from(listings)
          .where(and(eq(listings.communityId, communityId), from(since, listings.createdAt)))
          .get(),
      );
    },

    countDeals(since): number {
      return count(
        tx
          .select({ n: sql<number>`count(*)` })
          .from(deals)
          .where(and(eq(deals.communityId, communityId), from(since, deals.approvedAt)))
          .get(),
      );
    },

    outcomes(since): Record<string, number> {
      const rows = tx
        .select({ status: negotiations.status, n: sql<number>`count(*)` })
        .from(negotiations)
        .where(
          and(
            eq(negotiations.communityId, communityId),
            inArray(negotiations.status, [...TERMINAL_NEGOTIATION_STATUSES]),
            endedFrom(since),
          ),
        )
        .groupBy(negotiations.status)
        .all();
      return Object.fromEntries(rows.map((r) => [r.status, r.n]));
    },

    decisionLatencies(since): DecisionLatencyRow[] {
      // The member's own earliest `decision.requested` event for the decided version (requeue copies
      // share the match; min() keeps the original). A join, not a correlated subquery: unqualified
      // column references inside a subquery would bind to the inner table.
      const rows = tx
        .select({
          decidedAt: decisions.createdAt,
          requestedAt: sql<number>`min(${inboxEvents.createdAt})`,
        })
        .from(decisions)
        .innerJoin(
          inboxEvents,
          and(
            eq(inboxEvents.communityId, communityId),
            eq(inboxEvents.memberId, decisions.memberId),
            eq(inboxEvents.negotiationId, decisions.negotiationId),
            eq(inboxEvents.versionNo, decisions.versionNo),
            eq(inboxEvents.kind, 'decision.requested'),
          ),
        )
        .where(
          and(
            eq(decisions.communityId, communityId),
            inArray(decisions.kind, ['approve', 'reject']),
            from(since, decisions.createdAt),
          ),
        )
        .groupBy(decisions.id)
        .all();
      return rows.map((r) => ({ latencyMs: Math.max(0, r.decidedAt - r.requestedAt) }));
    },

    versionsOfAgreements(since): number[] {
      return tx
        .select({ v: negotiations.currentVersionNo })
        .from(negotiations)
        .where(
          and(
            eq(negotiations.communityId, communityId),
            eq(negotiations.status, 'approved'),
            endedFrom(since),
          ),
        )
        .all()
        .map((r) => r.v);
    },

    credentialsByLabel(since): Record<string, number> {
      const rows = tx
        .select({ label: credentials.label, n: sql<number>`count(*)` })
        .from(credentials)
        .where(
          and(
            eq(credentials.communityId, communityId),
            eq(credentials.kind, 'agent'),
            since === null
              ? undefined
              : or(gte(credentials.createdAt, since), gte(credentials.lastCheckinAt, since)),
          ),
        )
        .groupBy(credentials.label)
        .all();
      const out: Record<string, number> = {};
      for (const r of rows) {
        const key = r.label === null || r.label === '' ? 'unlabelled' : r.label;
        out[key] = (out[key] ?? 0) + r.n;
      }
      return out;
    },

    countWebOnlyMembers(since): number {
      return count(
        tx
          .select({ n: sql<number>`count(*)` })
          .from(members)
          .where(
            and(
              eq(members.communityId, communityId),
              sql`EXISTS (SELECT 1 FROM ${credentials} WHERE ${credentials.memberId} = ${members.id} AND ${credentials.kind} = 'web_session')`,
              sql`NOT EXISTS (SELECT 1 FROM ${credentials} WHERE ${credentials.memberId} = ${members.id} AND ${credentials.kind} = 'agent')`,
              since === null
                ? undefined
                : sql`EXISTS (SELECT 1 FROM ${auditEntries} WHERE ${auditEntries.actorMemberId} = ${members.id} AND ${auditEntries.at} >= ${since})`,
            ),
          )
          .get(),
      );
    },
  };
}
