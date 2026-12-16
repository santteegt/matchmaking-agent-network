import { and, desc, eq, inArray, or } from 'drizzle-orm';
import type { Deal, DealRepository, NewDeal } from '@mm/core';
import { deals, members } from '../schema.js';
import type { Tx } from '../transaction.js';

/** Deals of one community; the table is append-only (constitution V). */
export function createDealRepository(tx: Tx, communityId: string): DealRepository {
  return {
    insert(deal: NewDeal): Deal {
      return tx
        .insert(deals)
        .values({ ...deal, communityId })
        .returning()
        .get();
    },

    getByNegotiation(negotiationId: string): Deal | null {
      return (
        tx
          .select()
          .from(deals)
          .where(and(eq(deals.communityId, communityId), eq(deals.negotiationId, negotiationId)))
          .get() ?? null
      );
    },

    listForMember(memberId: string): Deal[] {
      return tx
        .select()
        .from(deals)
        .where(
          and(
            eq(deals.communityId, communityId),
            or(eq(deals.sellerMemberId, memberId), eq(deals.buyerMemberId, memberId)),
          ),
        )
        .orderBy(desc(deals.approvedAt), desc(deals.id))
        .all();
    },

    getContacts(memberIds: string[]): Record<string, string | null> {
      const out: Record<string, string | null> = {};
      for (const id of memberIds) out[id] = null;
      if (memberIds.length === 0) return out;
      const rows = tx
        .select({ id: members.id, contact: members.contactAfterDeal })
        .from(members)
        .where(and(eq(members.communityId, communityId), inArray(members.id, memberIds)))
        .all();
      for (const row of rows) {
        out[row.id] = row.contact !== null && row.contact.trim() !== '' ? row.contact : null;
      }
      return out;
    },
  };
}
