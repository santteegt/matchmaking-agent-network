import { and, asc, desc, eq } from 'drizzle-orm';
import type { ExportRepository, InboxEvent, Listing, Policy } from '@mm/core';
import { inboxEvents, listings, privatePolicies } from '../schema.js';
import type { Tx } from '../transaction.js';
import { toListing } from './listings.js';
import { toPolicy } from './policies.js';

/** Self-export queries (FR-043): only rows the member owns or received, within the community. */
export function createExportRepository(tx: Tx, communityId: string): ExportRepository {
  return {
    listListingsByOwner(memberId: string): Listing[] {
      return tx
        .select()
        .from(listings)
        .where(and(eq(listings.communityId, communityId), eq(listings.ownerMemberId, memberId)))
        .orderBy(desc(listings.createdAt), desc(listings.id))
        .all()
        .map(toListing);
    },

    listPoliciesByMember(memberId: string): Policy[] {
      return tx
        .select()
        .from(privatePolicies)
        .where(
          and(eq(privatePolicies.communityId, communityId), eq(privatePolicies.memberId, memberId)),
        )
        .all()
        .map(toPolicy);
    },

    listInboxEvents(memberId: string): InboxEvent[] {
      return tx
        .select()
        .from(inboxEvents)
        .where(and(eq(inboxEvents.communityId, communityId), eq(inboxEvents.memberId, memberId)))
        .orderBy(asc(inboxEvents.seq))
        .all();
    },
  };
}
