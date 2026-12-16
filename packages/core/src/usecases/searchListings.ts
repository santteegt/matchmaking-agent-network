import type { DomainError } from '../errors.js';
import { notFound, validationFailed } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { ListingKind, ListingSide } from '../model/listing.js';
import type { ListingCursor, ListingFilter } from '../ports/listings.js';
import type { UnitOfWork } from '../ports/repository.js';
import type { ListingView } from './mappers/listing.js';
import { toListingView } from './mappers/listing.js';
import { handleOf, memberIdOf } from './support/context.js';

export const LISTING_PAGE_DEFAULT = 20;
export const LISTING_PAGE_MAX = 50;

export interface SearchListingsInput {
  side?: ListingSide;
  kind?: ListingKind;
  tags?: string[];
  min?: string;
  max?: string;
  currency?: string;
  available?: boolean;
  mine?: boolean;
  cursor?: string;
  limit?: number;
}

export interface ListingPageView {
  items: ListingView[];
  next_cursor: string | null;
}

const CURSOR = /^(\d{1,16})\.([0-9A-Za-z]{1,64})$/;

/** Opaque cursor over `(created_at, id)`; the text is not part of the contract. */
export function encodeCursor(cursor: ListingCursor): string {
  return `${cursor.createdAt}.${cursor.id}`;
}

export function decodeCursor(raw: string): ListingCursor | null {
  const m = CURSOR.exec(raw);
  return m ? { createdAt: Number(m[1]), id: m[2] as string } : null;
}

/**
 * Searches the community's listings (FR-011, FR-014): filters `side`, `kind`, `tags` (all-of),
 * `min`, `max`, `currency`, `available`, `mine`; newest first; limit 20 by default, 50 at most;
 * an opaque cursor over `(created_at, id)`. Members of the community only (the repository is
 * bound to the actor's community).
 */
export function searchListings(
  uow: UnitOfWork,
  actor: Actor,
  input: SearchListingsInput,
): ListingPageView | DomainError {
  const memberId = memberIdOf(actor);
  const limit = input.limit ?? LISTING_PAGE_DEFAULT;
  if (!Number.isInteger(limit) || limit < 1 || limit > LISTING_PAGE_MAX) {
    return validationFailed(`limit must be between 1 and ${LISTING_PAGE_MAX}`);
  }
  let after: ListingCursor | null = null;
  if (input.cursor !== undefined) {
    after = decodeCursor(input.cursor);
    if (!after) return validationFailed('cursor is not valid');
  }
  const filter: ListingFilter = { limit: limit + 1, after };
  if (input.side) filter.side = input.side;
  if (input.kind) filter.kind = input.kind;
  if (input.tags && input.tags.length > 0) filter.tags = input.tags;
  if (input.min !== undefined) filter.min = input.min;
  if (input.max !== undefined) filter.max = input.max;
  if (input.currency !== undefined) filter.currency = input.currency;
  if (input.available !== undefined) filter.available = input.available;
  if (input.mine === true) filter.ownerMemberId = memberId;
  if (input.mine === false) filter.notOwnerMemberId = memberId;

  const rows = uow.listings.search(filter);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const handles = new Map<string, string>();
  const handle = (id: string): string => {
    let h = handles.get(id);
    if (h === undefined) {
      h = handleOf(uow, id);
      handles.set(id, h);
    }
    return h;
  };
  return {
    items: page.map((l) => toListingView(l, handle(l.ownerMemberId))),
    next_cursor:
      rows.length > limit && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null,
  };
}

/** One listing of the community; 404 when it does not exist here. */
export function getListing(
  uow: UnitOfWork,
  _actor: Actor,
  listingId: string,
): ListingView | DomainError {
  const listing = uow.listings.getById(listingId);
  if (!listing) return notFound('No such listing');
  return toListingView(listing, handleOf(uow, listing.ownerMemberId));
}
