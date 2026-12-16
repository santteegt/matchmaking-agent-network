import type { DomainError } from '../../errors.js';
import { quantityUnavailable, staleVersion } from '../../errors.js';
import type { Actor } from '../../model/actor.js';
import type { Listing } from '../../model/listing.js';
import type { Negotiation, NegotiationStatus, ProposalVersion } from '../../model/negotiation.js';
import type { Terms, TermsInput } from '../../model/terms.js';
import { isUniqueConflict } from '../../ports/negotiations.js';
import type { UnitOfWork } from '../../ports/repository.js';
import { canTake } from '../../rules/availability.js';
import { canonicalTerms, termsHash } from '../../rules/terms.js';
import { resolveExpiresAt, validateTermsShape } from '../../rules/versions.js';
import type { UseCaseContext } from './context.js';
import { memberIdOf } from './context.js';

/** Terms as the API sends them (contracts `TermsIn`). */
export interface TermsBody {
  price: { amount: string; currency: string };
  quantity?: number | null;
  scope?: string | null;
  delivery: string;
  conditions: string;
  /** ISO 8601. */
  expires_at?: string;
}

/** API terms to the core input; an unparseable `expires_at` becomes NaN and fails validation. */
export function toTermsInput(body: TermsBody): TermsInput {
  const input: TermsInput = {
    price: { amount: body.price.amount, currency: body.price.currency },
    quantity: body.quantity ?? null,
    scope: body.scope ?? null,
    delivery: body.delivery,
    conditions: body.conditions,
  };
  if (body.expires_at !== undefined) input.expiresAt = Date.parse(body.expires_at);
  return input;
}

/**
 * Validates new terms before anything is written: shape (FR-018, 422 `validation_failed`) and
 * quantity against the listing's remaining availability (FR-029b, 422 `quantity_unavailable`).
 * A version without quantity (a service by scope) takes one unit of a finite stock
 * (`rules/availability.ts`; MVP review 2026-11-09, D2): a "3 slots" service closes three deals.
 */
export function validateNewTerms(
  listing: Pick<Listing, 'kind' | 'availabilityRemaining'>,
  input: TermsInput,
  now: number,
): DomainError | null {
  const shape = validateTermsShape(listing.kind, input, now);
  if (shape) return shape;
  if (!canTake(listing.availabilityRemaining, input.quantity ?? null)) {
    return quantityUnavailable(422, 'The listing does not have that many units left');
  }
  return null;
}

/** Stored terms: the amount kept as sent, `expires_at` defaulted to and capped at the deadline. */
export function buildStoredTerms(input: TermsInput, deadlineAt: number): Terms {
  return {
    price: { amount: input.price.amount, currency: input.price.currency },
    quantity: input.quantity ?? null,
    scope: input.scope ?? null,
    delivery: input.delivery,
    conditions: input.conditions,
    expiresAt: resolveExpiresAt(input.expiresAt, deadlineAt),
  };
}

export interface WrittenVersion {
  negotiation: Negotiation;
  version: ProposalVersion;
  previous: ProposalVersion | null;
}

/**
 * Writes version `current_version_no + 1` (T2 to T4): validates the terms (refusals come before any
 * write), marks the previous current version `superseded`, clears every uncleared endorsement and
 * approve or reject decision of it (FR-020, constitution I), inserts the new `current` version with
 * `terms_canonical` and `terms_hash`, and updates `current_version_no`, `last_turn_at` and the
 * status in one row update. A unique-index conflict (research R2) is thrown as 409
 * `stale_version`, rolling the transaction back.
 */
export function writeVersion(
  uow: UnitOfWork,
  actor: Actor,
  n: Negotiation,
  listing: Pick<Listing, 'kind' | 'availabilityRemaining'>,
  input: TermsInput,
  nextStatus: NegotiationStatus,
  ctx: UseCaseContext,
): WrittenVersion | DomainError {
  const refused = validateNewTerms(listing, input, ctx.now);
  if (refused) return refused;

  const terms = buildStoredTerms(input, n.deadlineAt);
  const canonical = canonicalTerms(terms);
  const hash = termsHash(ctx.deps.hasher, canonical);
  const versionNo = n.currentVersionNo + 1;

  const previous =
    n.currentVersionNo > 0 ? uow.negotiations.getVersion(n.id, n.currentVersionNo) : null;
  if (previous) {
    if (previous.status === 'current') {
      uow.negotiations.setVersionStatus(previous.id, 'superseded', ctx.now);
    }
    uow.negotiations.clearEndorsements(previous.id, ctx.now);
    uow.negotiations.clearApprovals(previous.id, ctx.now);
  }

  let version: ProposalVersion;
  try {
    version = uow.negotiations.insertVersion({
      id: ctx.deps.ids.ulid(),
      negotiationId: n.id,
      versionNo,
      authorMemberId: memberIdOf(actor),
      credentialId: actor.credentialId ?? '',
      priceAmount: terms.price.amount,
      currency: terms.price.currency,
      quantity: terms.quantity,
      scope: terms.scope,
      delivery: terms.delivery,
      conditions: terms.conditions,
      expiresAt: terms.expiresAt,
      termsCanonical: canonical,
      termsHash: hash,
      status: 'current',
      supersedesVersionNo: previous?.versionNo ?? null,
      createdAt: ctx.now,
      statusChangedAt: null,
    });
  } catch (error) {
    if (isUniqueConflict(error)) throw staleVersion(n.currentVersionNo);
    throw error;
  }

  const negotiation = uow.negotiations.updateState(n.id, {
    status: nextStatus,
    currentVersionNo: versionNo,
    lastTurnAt: ctx.now,
    updatedAt: ctx.now,
  });
  return { negotiation, version, previous };
}
