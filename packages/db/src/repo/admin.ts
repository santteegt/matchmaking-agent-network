import { and, asc, desc, eq, inArray, isNull, lte, not, or, sql } from 'drizzle-orm';
import type {
  AdminRepository,
  AuditEntry,
  Credential,
  Decision,
  DeliveryRow,
  ExpiredVersionRow,
  InboxEvent,
  Negotiation,
} from '@mm/core';
import {
  auditEntries,
  credentials,
  decisions,
  inboxEvents,
  negotiations,
  proposalVersions,
  TERMINAL_NEGOTIATION_STATUSES,
} from '../schema.js';
import type { Tx } from '../transaction.js';
import { toNegotiation } from './negotiations.js';

/** Admin queries (FR-036, FR-037) and interventions (FR-038), filtered by `community_id`. */
export function createAdminRepository(tx: Tx, communityId: string): AdminRepository {
  return {
    listNonTerminalNegotiations(): Negotiation[] {
      return tx
        .select()
        .from(negotiations)
        .where(
          and(
            eq(negotiations.communityId, communityId),
            not(inArray(negotiations.status, [...TERMINAL_NEGOTIATION_STATUSES])),
          ),
        )
        .orderBy(asc(negotiations.createdAt), asc(negotiations.id))
        .all()
        .map(toNegotiation);
    },

    listExpiredVersions(now): ExpiredVersionRow[] {
      return tx
        .select({
          negotiationId: proposalVersions.negotiationId,
          versionNo: proposalVersions.versionNo,
          status: proposalVersions.status,
          expiresAt: proposalVersions.expiresAt,
          statusChangedAt: proposalVersions.statusChangedAt,
        })
        .from(proposalVersions)
        .where(
          and(
            eq(proposalVersions.communityId, communityId),
            or(
              eq(proposalVersions.status, 'expired'),
              and(eq(proposalVersions.status, 'current'), lte(proposalVersions.expiresAt, now)),
            ),
          ),
        )
        .orderBy(asc(proposalVersions.expiresAt), asc(proposalVersions.negotiationId))
        .all()
        .map((r) => ({
          negotiationId: r.negotiationId,
          versionNo: r.versionNo,
          expiredAt: r.status === 'expired' ? (r.statusChangedAt ?? r.expiresAt) : r.expiresAt,
        }));
    },

    deliveryStats(): DeliveryRow[] {
      return tx
        .select({
          memberId: inboxEvents.memberId,
          unacknowledged: sql<number>`count(CASE WHEN ${inboxEvents.receivedAt} IS NULL THEN 1 END)`,
          oldestUnacknowledgedAt: sql<
            number | null
          >`min(CASE WHEN ${inboxEvents.receivedAt} IS NULL THEN ${inboxEvents.createdAt} END)`,
          undelivered: sql<number>`count(CASE WHEN ${inboxEvents.firstDeliveredAt} IS NULL THEN 1 END)`,
        })
        .from(inboxEvents)
        .where(eq(inboxEvents.communityId, communityId))
        .groupBy(inboxEvents.memberId)
        .all();
    },

    listCredentials(): Credential[] {
      return tx
        .select()
        .from(credentials)
        .where(eq(credentials.communityId, communityId))
        .orderBy(desc(credentials.createdAt), desc(credentials.id))
        .all();
    },

    listDecisions(negotiationId): Decision[] {
      return tx
        .select()
        .from(decisions)
        .where(
          and(eq(decisions.communityId, communityId), eq(decisions.negotiationId, negotiationId)),
        )
        .orderBy(asc(decisions.createdAt), asc(decisions.id))
        .all();
    },

    listAudit(negotiationId): AuditEntry[] {
      return tx
        .select()
        .from(auditEntries)
        .where(
          and(
            eq(auditEntries.communityId, communityId),
            // Refusals about a credential (rate limits) keep the negotiation id in `detail.scope_id`
            // rather than the foreign key, so a refusal can never fail on a missing row.
            or(
              eq(auditEntries.negotiationId, negotiationId),
              sql`json_extract(${auditEntries.detail}, '$.scope_id') = ${negotiationId}`,
            ),
          ),
        )
        .orderBy(asc(auditEntries.at), asc(auditEntries.id))
        .all()
        .map((r) => ({ ...r, untrusted: r.untrusted ?? null }));
    },

    credentialPrefixes(ids): Record<string, string> {
      if (ids.length === 0) return {};
      const rows = tx
        .select({ id: credentials.id, prefix: credentials.tokenPrefix })
        .from(credentials)
        .where(and(eq(credentials.communityId, communityId), inArray(credentials.id, [...ids])))
        .all();
      return Object.fromEntries(rows.map((r) => [r.id, r.prefix]));
    },

    listUnacknowledgedEvents(memberId): InboxEvent[] {
      return tx
        .select()
        .from(inboxEvents)
        .where(
          and(
            eq(inboxEvents.communityId, communityId),
            eq(inboxEvents.memberId, memberId),
            isNull(inboxEvents.receivedAt),
          ),
        )
        .orderBy(asc(inboxEvents.seq))
        .all();
    },

    disableCredential(credentialId, byMemberId, reason, at): boolean {
      return (
        tx
          .update(credentials)
          .set({ disabledAt: at, disabledByMemberId: byMemberId, disabledReason: reason })
          .where(
            and(
              eq(credentials.communityId, communityId),
              eq(credentials.id, credentialId),
              isNull(credentials.disabledAt),
            ),
          )
          .run().changes > 0
      );
    },
  };
}
