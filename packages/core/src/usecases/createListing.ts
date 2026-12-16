import type { DomainError } from '../errors.js';
import { insufficientScope } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { ListingKind, ListingSide } from '../model/listing.js';
import type { UnitOfWork } from '../ports/repository.js';
import { checkMemberText } from '../rules/textHygiene.js';
import type { ListingView } from './mappers/listing.js';
import { toListingView } from './mappers/listing.js';
import type { UseCaseContext } from './support/context.js';
import { audit, handleOf, memberIdOf } from './support/context.js';

/** The contracts `ListingCreate` body (validated by the adapter). */
export interface CreateListingInput {
  side: ListingSide;
  kind: ListingKind;
  title: string;
  description: string;
  tags?: string[];
  price?: { amount: string; currency: string };
  price_note?: string;
  /** null or absent = unlimited. */
  availability?: number | null;
  link_url?: string | null;
}

/**
 * Creates a listing (FR-010, FR-015): status `active`, `on_behalf_of` null, availability null for
 * unlimited, audit `listing.create`. Scope `listings:write`.
 */
export function createListing(
  uow: UnitOfWork,
  actor: Actor,
  input: CreateListingInput,
  ctx: UseCaseContext,
): ListingView | DomainError {
  if (!actor.scopes.includes('listings:write')) {
    return insufficientScope('This operation requires the listings:write scope');
  }
  const text = checkMemberText([
    ['title', input.title, 'single_line'],
    ['description', input.description, 'multi_line'],
    ['price_note', input.price_note, 'single_line'],
  ]);
  if (text) return text;
  const ownerMemberId = memberIdOf(actor);
  const listing = uow.listings.insert({
    id: ctx.deps.ids.ulid(),
    ownerMemberId,
    side: input.side,
    kind: input.kind,
    title: input.title,
    description: input.description,
    tags: input.tags ?? [],
    priceAmount: input.price?.amount ?? null,
    currency: input.price?.currency ?? null,
    priceNote: input.price_note ?? null,
    availabilityRemaining: input.availability ?? null,
    status: 'active',
    linkUrl: input.link_url ?? null,
    onBehalfOf: null,
    createdByCredentialId: actor.credentialId ?? '',
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });
  audit(uow, ctx, {
    actor,
    action: 'listing.create',
    subjectKind: 'listing',
    subjectId: listing.id,
    visibility: 'participants',
    detail: { side: listing.side, kind: listing.kind },
  });
  return toListingView(listing, handleOf(uow, ownerMemberId));
}
