import type { DomainError } from '../errors.js';
import { insufficientScope, invalidState, notFound } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { ListingStatus } from '../model/listing.js';
import type { ListingUpdate } from '../ports/listings.js';
import type { UnitOfWork } from '../ports/repository.js';
import { checkMemberText } from '../rules/textHygiene.js';
import type { ListingView } from './mappers/listing.js';
import { toListingView } from './mappers/listing.js';
import { closeNegotiation } from './support/closeNegotiation.js';
import type { UseCaseContext } from './support/context.js';
import { audit, handleOf, memberIdOf } from './support/context.js';

/** The contracts `ListingPatch` body; `side` and `kind` are immutable and absent. */
export interface UpdateListingInput {
  title?: string;
  description?: string;
  tags?: string[];
  price?: { amount: string; currency: string } | null;
  price_note?: string | null;
  availability?: number | null;
  link_url?: string | null;
  status?: 'active' | 'paused' | 'withdrawn';
}

/**
 * Edits an own listing (FR-010): 404 for anyone but the owner; a `withdrawn` listing is final (409
 * `invalid_state`); raising availability above 0 returns a `sold_out` listing to `active`;
 * reactivating a listing that is still sold out is 409 `invalid_state`; withdrawing closes every
 * non-terminal negotiation on it with `listing_withdrawn` in the same transaction (T20). Existing
 * proposal versions are never touched.
 */
export function updateListing(
  uow: UnitOfWork,
  actor: Actor,
  listingId: string,
  input: UpdateListingInput,
  ctx: UseCaseContext,
): ListingView | DomainError {
  if (!actor.scopes.includes('listings:write')) {
    return insufficientScope('This operation requires the listings:write scope');
  }
  const memberId = memberIdOf(actor);
  const listing = uow.listings.getById(listingId);
  if (!listing || listing.ownerMemberId !== memberId) return notFound('No such listing');
  const text = checkMemberText([
    ['title', input.title, 'single_line'],
    ['description', input.description, 'multi_line'],
    ['price_note', input.price_note, 'single_line'],
  ]);
  if (text) return text;
  if (listing.status === 'withdrawn') {
    return invalidState('A withdrawn listing cannot be changed');
  }

  const patch: ListingUpdate = {};
  if (input.title !== undefined) patch.title = input.title;
  if (input.description !== undefined) patch.description = input.description;
  if (input.tags !== undefined) patch.tags = input.tags;
  if (input.price !== undefined) {
    patch.priceAmount = input.price?.amount ?? null;
    patch.currency = input.price?.currency ?? null;
  }
  if (input.price_note !== undefined) patch.priceNote = input.price_note;
  if (input.link_url !== undefined) patch.linkUrl = input.link_url;
  if (input.availability !== undefined) patch.availabilityRemaining = input.availability;

  const availability =
    input.availability !== undefined ? input.availability : listing.availabilityRemaining;
  let status: ListingStatus = listing.status;
  if (input.status !== undefined) {
    status = input.status;
  } else if (listing.status === 'sold_out' && (availability === null || availability > 0)) {
    status = 'active';
  }
  if (status === 'active' && availability === 0 && listing.status === 'sold_out') {
    return invalidState('The listing is sold out; raise its availability to reactivate it');
  }
  if (status !== listing.status) patch.status = status;

  const updated = uow.listings.update(listing.id, patch, ctx.now);
  audit(uow, ctx, {
    actor,
    action: status === 'withdrawn' ? 'listing.withdraw' : 'listing.update',
    subjectKind: 'listing',
    subjectId: listing.id,
    visibility: 'participants',
    detail: {
      fields: Object.keys(patch).sort(),
      from: listing.status,
      to: updated.status,
    },
  });

  if (status === 'withdrawn') {
    for (const n of uow.listings.listNonTerminalNegotiations(listing.id)) {
      closeNegotiation(uow, n, 'listing_withdrawn', actor, ctx);
    }
  }
  return toListingView(updated, handleOf(uow, memberId));
}
