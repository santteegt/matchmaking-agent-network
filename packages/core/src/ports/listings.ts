import type { Listing, ListingKind, ListingSide } from '../model/listing.js';
import type { Negotiation } from '../model/negotiation.js';

/** A listing to insert; `communityId` is added by the repository (FR-041). */
export type NewListing = Omit<Listing, 'communityId'>;

/** Editable listing columns (FR-010); `side` and `kind` are immutable. */
export type ListingUpdate = Partial<
  Pick<
    Listing,
    | 'title'
    | 'description'
    | 'tags'
    | 'priceAmount'
    | 'currency'
    | 'priceNote'
    | 'availabilityRemaining'
    | 'status'
    | 'linkUrl'
  >
>;

/** Paging position over `(created_at, id)`, newest first. */
export interface ListingCursor {
  createdAt: number;
  id: string;
}

/**
 * Search filters (FR-014). Booleans: `true` keeps matching rows, `false` keeps the complement,
 * `undefined` does not filter. `min` and `max` are validated amount strings compared numerically
 * (listings without a price never match a price bound).
 */
export interface ListingFilter {
  side?: ListingSide;
  kind?: ListingKind;
  /** Every tag must be present (all-of). */
  tags?: string[];
  min?: string;
  max?: string;
  currency?: string;
  /** `status = active` and availability null or above 0. */
  available?: boolean;
  /** Listings owned by this member (`mine`). */
  ownerMemberId?: string;
  /** Listings not owned by this member (`mine=false`). */
  notOwnerMemberId?: string;
  after?: ListingCursor | null;
  limit: number;
}

export interface ListingRepository {
  insert(listing: NewListing): Listing;
  update(id: string, patch: ListingUpdate, now: number): Listing;
  getById(id: string): Listing | null;
  /** Newest first by `(created_at, id)`, strictly after `filter.after`, at most `filter.limit` rows. */
  search(filter: ListingFilter): Listing[];
  /**
   * Subtracts `quantity` from a finite `availability_remaining` and marks the listing `sold_out`
   * when it reaches 0 (FR-029b). Callers check availability first.
   */
  decrementAvailability(id: string, quantity: number, now: number): Listing;
  /** Negotiations on the listing whose stored status is not terminal. */
  listNonTerminalNegotiations(listingId: string): Negotiation[];
}
