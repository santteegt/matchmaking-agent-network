import { and, desc, eq, inArray, lt, ne, not, or, sql, type SQL } from 'drizzle-orm';
import type {
  Listing,
  ListingFilter,
  ListingRepository,
  ListingUpdate,
  Negotiation,
  NewListing,
} from '@mm/core';
import { listings, negotiations, TERMINAL_NEGOTIATION_STATUSES } from '../schema.js';
import type { Tx } from '../transaction.js';
import { toNegotiation } from './negotiations.js';

type ListingRow = typeof listings.$inferSelect;

export function toListing(row: ListingRow): Listing {
  return { ...row, tags: [...row.tags], onBehalfOf: null };
}

/** `(integer part, 8-digit fraction)` of a validated amount string, for exact SQL comparison. */
function splitAmount(amount: string): { whole: number; fraction: number } {
  const [whole, fraction = ''] = amount.split('.');
  return { whole: Number(whole), fraction: Number(fraction.padEnd(8, '0')) };
}

/**
 * The listing price as the pair (integer part, fraction scaled to 8 digits) in SQL. Amounts have at
 * most 12 integer digits, so each half fits a 64-bit integer and the comparison is exact (R10).
 */
const WHOLE = sql`CAST(CASE WHEN instr(${listings.priceAmount}, '.') > 0 THEN substr(${listings.priceAmount}, 1, instr(${listings.priceAmount}, '.') - 1) ELSE ${listings.priceAmount} END AS INTEGER)`;
const FRACTION = sql`CAST(substr(CASE WHEN instr(${listings.priceAmount}, '.') > 0 THEN substr(${listings.priceAmount}, instr(${listings.priceAmount}, '.') + 1) ELSE '' END || '00000000', 1, 8) AS INTEGER)`;

function priceAtLeast(amount: string): SQL {
  const { whole, fraction } = splitAmount(amount);
  return sql`(${listings.priceAmount} IS NOT NULL AND (${WHOLE} > ${whole} OR (${WHOLE} = ${whole} AND ${FRACTION} >= ${fraction})))`;
}

function priceAtMost(amount: string): SQL {
  const { whole, fraction } = splitAmount(amount);
  return sql`(${listings.priceAmount} IS NOT NULL AND (${WHOLE} < ${whole} OR (${WHOLE} = ${whole} AND ${FRACTION} <= ${fraction})))`;
}

const AVAILABLE = sql`(${listings.status} = 'active' AND (${listings.availabilityRemaining} IS NULL OR ${listings.availabilityRemaining} > 0))`;

/** Listings of one community (FR-011, FR-041). */
export function createListingRepository(tx: Tx, communityId: string): ListingRepository {
  const byId = (id: string) => and(eq(listings.communityId, communityId), eq(listings.id, id));
  const getById = (id: string): Listing | null => {
    const row = tx.select().from(listings).where(byId(id)).get();
    return row ? toListing(row) : null;
  };
  const mustGet = (id: string): Listing => {
    const listing = getById(id);
    if (!listing) throw new Error(`listing ${id} not found in community ${communityId}`);
    return listing;
  };

  return {
    insert(listing: NewListing): Listing {
      const row = tx
        .insert(listings)
        .values({ ...listing, communityId })
        .returning()
        .get();
      return toListing(row);
    },

    update(id: string, patch: ListingUpdate, now: number): Listing {
      tx.update(listings)
        .set({ ...patch, updatedAt: now })
        .where(byId(id))
        .run();
      return mustGet(id);
    },

    getById,

    search(filter: ListingFilter): Listing[] {
      const where: SQL[] = [eq(listings.communityId, communityId)];
      if (filter.side) where.push(eq(listings.side, filter.side));
      if (filter.kind) where.push(eq(listings.kind, filter.kind));
      for (const tag of filter.tags ?? []) {
        where.push(
          sql`EXISTS (SELECT 1 FROM json_each(${listings.tags}) WHERE json_each.value = ${tag})`,
        );
      }
      if (filter.min !== undefined) where.push(priceAtLeast(filter.min));
      if (filter.max !== undefined) where.push(priceAtMost(filter.max));
      if (filter.currency !== undefined) where.push(eq(listings.currency, filter.currency));
      if (filter.available === true) where.push(AVAILABLE);
      if (filter.available === false) where.push(not(AVAILABLE));
      if (filter.ownerMemberId) where.push(eq(listings.ownerMemberId, filter.ownerMemberId));
      if (filter.notOwnerMemberId) where.push(ne(listings.ownerMemberId, filter.notOwnerMemberId));
      if (filter.after) {
        const after = or(
          lt(listings.createdAt, filter.after.createdAt),
          and(eq(listings.createdAt, filter.after.createdAt), lt(listings.id, filter.after.id)),
        );
        if (after) where.push(after);
      }
      return tx
        .select()
        .from(listings)
        .where(and(...where))
        .orderBy(desc(listings.createdAt), desc(listings.id))
        .limit(filter.limit)
        .all()
        .map(toListing);
    },

    decrementAvailability(id: string, quantity: number, now: number): Listing {
      tx.update(listings)
        .set({
          availabilityRemaining: sql`${listings.availabilityRemaining} - ${quantity}`,
          status: sql`CASE WHEN ${listings.availabilityRemaining} - ${quantity} = 0 THEN 'sold_out' ELSE ${listings.status} END`,
          updatedAt: now,
        })
        .where(and(byId(id), sql`${listings.availabilityRemaining} IS NOT NULL`))
        .run();
      return mustGet(id);
    },

    listNonTerminalNegotiations(listingId: string): Negotiation[] {
      return tx
        .select()
        .from(negotiations)
        .where(
          and(
            eq(negotiations.communityId, communityId),
            eq(negotiations.listingId, listingId),
            not(inArray(negotiations.status, [...TERMINAL_NEGOTIATION_STATUSES])),
          ),
        )
        .orderBy(negotiations.createdAt, negotiations.id)
        .all()
        .map(toNegotiation);
    },
  };
}
