import type { DomainError } from '../../errors.js';
import { guardViolation } from '../../errors.js';
import type { Actor } from '../../model/actor.js';
import type { Listing } from '../../model/listing.js';
import type { Negotiation } from '../../model/negotiation.js';
import type { TermsInput } from '../../model/terms.js';
import type { UnitOfWork } from '../../ports/repository.js';
import type { ProposalGuardFacts } from '../../rules/proposalGuards.js';
import { checkProposalGuards } from '../../rules/proposalGuards.js';
import { checkMemberText } from '../../rules/textHygiene.js';
import { canonicalTerms } from '../../rules/terms.js';
import { isVersionLive, validateTermsShape } from '../../rules/versions.js';
import type { ProposalGuardSettings, UseCaseContext } from './context.js';
import { audit } from './context.js';
import { enforceHardLimits, termsOfInput } from './hardLimits.js';
import { buildStoredTerms, validateNewTerms } from './versionWriter.js';

/** Stage order, for readers and the order test (FR-201). */
export const PROPOSAL_STAGE = [
  'terms_shape',
  'hard_limits',
  'currency',
  'unchanged_terms',
  'price_movement',
  'text_hygiene',
] as const;

export interface ProposalStageArgs {
  /** null when opening a negotiation with terms (nothing exists yet). */
  negotiation: Negotiation | null;
  listing: Listing;
  terms: TermsInput;
  /**
   * true on open: `terms_shape` is `validateNewTerms` (shape, then availability), as openNegotiation
   * does today; false on propose, where availability stays in writeVersion after the version-limit
   * transition (today's order, kept).
   */
  checkAvailability: boolean;
}

/**
 * The ordered guard stage for proposed terms (feature 003, FR-201): `terms_shape`, `hard_limits`,
 * `currency`, `unchanged_terms`, `price_movement`, `text_hygiene`; the first refusal is returned.
 * `terms_shape` differs per entry point (plan decision 2): on open it includes availability, on
 * propose it is the shape check only. Hard limits write their own audit row; rules a to c write one
 * `proposal.refused_guard` row (visibility `owner`, the actor's side only); text hygiene writes
 * nothing. A refusal never writes any other state.
 */
export function runProposalStage(
  uow: UnitOfWork,
  actor: Actor,
  args: ProposalStageArgs,
  settings: ProposalGuardSettings,
  ctx: UseCaseContext,
): DomainError | null {
  const { negotiation, listing, terms } = args;
  const shape = args.checkAvailability
    ? validateNewTerms(listing, terms, ctx.now)
    : validateTermsShape(listing.kind, terms, ctx.now);
  if (shape) return shape;

  const limited = enforceHardLimits(
    uow,
    actor,
    listing,
    termsOfInput(terms),
    'proposal',
    ctx,
    negotiation ? { negotiationId: negotiation.id } : {},
  );
  if (limited) return limited;

  const hasVersion = negotiation !== null && negotiation.currentVersionNo > 0;
  const currentVersion = hasVersion
    ? uow.negotiations.getVersion(negotiation.id, negotiation.currentVersionNo)
    : null;
  const firstVersion = hasVersion ? uow.negotiations.getVersion(negotiation.id, 1) : null;
  const facts: ProposalGuardFacts = {
    proposed: {
      amount: terms.price.amount,
      currency: terms.price.currency,
      quantity: terms.quantity ?? null,
      canonical: hasVersion
        ? canonicalTerms(buildStoredTerms(terms, negotiation.deadlineAt))
        : null,
    },
    listing: { amount: listing.priceAmount, currency: listing.currency },
    firstVersionCurrency: firstVersion?.currency ?? null,
    current: currentVersion
      ? {
          versionNo: currentVersion.versionNo,
          amount: currentVersion.priceAmount,
          quantity: currentVersion.quantity,
          canonical: currentVersion.termsCanonical,
          live: isVersionLive(currentVersion, ctx.now),
        }
      : null,
    priceFactor: settings.priceFactor,
  };
  const violation = checkProposalGuards(facts);
  if (violation) {
    audit(uow, ctx, {
      actor,
      action: 'proposal.refused_guard',
      subjectKind: negotiation ? 'negotiation' : 'listing',
      subjectId: negotiation?.id ?? listing.id,
      negotiationId: negotiation?.id ?? null,
      visibility: 'owner',
      detail: { rule: violation.rule, listing_id: listing.id },
    });
    return guardViolation(violation.rule, violation.message);
  }

  return checkMemberText([
    ['terms.scope', terms.scope, 'multi_line'],
    ['terms.delivery', terms.delivery, 'multi_line'],
    ['terms.conditions', terms.conditions, 'multi_line'],
  ]);
}
