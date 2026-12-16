import type { DomainError } from '../errors.js';
import {
  duplicateNegotiation,
  insufficientScope,
  listingNotActive,
  notFound,
  selfNegotiation,
} from '../errors.js';
import type { Actor } from '../model/actor.js';
import { isTerminalStatus } from '../model/negotiation.js';
import type { Negotiation } from '../model/negotiation.js';
import { isUniqueConflict } from '../ports/negotiations.js';
import type { UnitOfWork } from '../ports/repository.js';
import { checkMemberText } from '../rules/textHygiene.js';
import { transition } from '../rules/transitions.js';
import type { NegotiationView } from './mappers/negotiation.js';
import { toNegotiationView } from './mappers/negotiation.js';
import type { NegotiationSettings, UseCaseContext } from './support/context.js';
import { audit, DAY_MS, handleOf, memberIdOf } from './support/context.js';
import { applyDeadline } from './support/negotiationGuards.js';
import { notify } from './support/notify.js';
import { emitProposalCreated } from './support/proposalEvents.js';
import { runProposalStage } from './support/proposalStage.js';
import type { TermsBody } from './support/versionWriter.js';
import { toTermsInput, writeVersion } from './support/versionWriter.js';

/** The contracts `NegotiationOpen` body. */
export interface OpenNegotiationInput {
  listing_id: string;
  terms?: TermsBody;
  message?: string;
}

/**
 * Opens a private negotiation (T1, and T2 when terms are given; FR-016). Refusals, before any
 * write: 404 for a listing outside the community, 409 `listing_not_active`, 422 `self_negotiation`,
 * 409 `duplicate_negotiation` (a new one may follow a terminal outcome; an overdue one is expired
 * first), then the guard stage on the terms (422), then the opening message's text (422). `negotiation.opened` goes to the listing owner on every open (owner
 * ruling 2026-11-09); with terms, version 1 is written in the same transaction and
 * `proposal.created` follows; an optional message is stored and sent as `message.posted`.
 */
export function openNegotiation(
  uow: UnitOfWork,
  actor: Actor,
  input: OpenNegotiationInput,
  settings: NegotiationSettings,
  ctx: UseCaseContext,
): NegotiationView | DomainError {
  if (!actor.scopes.includes('negotiate')) {
    return insufficientScope('This operation requires the negotiate scope');
  }
  const memberId = memberIdOf(actor);
  const listing = uow.listings.getById(input.listing_id);
  if (!listing) return notFound('No such listing');
  if (listing.status !== 'active') return listingNotActive('The listing is not active');
  if (listing.ownerMemberId === memberId) {
    return selfNegotiation('You cannot negotiate on your own listing');
  }
  const existing = uow.negotiations.findActive(listing.id, memberId);
  if (existing) {
    const after = applyDeadline(uow, existing, ctx);
    if (!isTerminalStatus(after.status)) {
      return duplicateNegotiation('You already have an active negotiation on this listing');
    }
  }
  const terms = input.terms ? toTermsInput(input.terms) : null;
  if (terms) {
    // The guard stage (feature 003): shape and availability, the opener's own hard limits (FR-013),
    // currency, price movement, text; nothing exists yet, so the audit row is the only write.
    const refused = runProposalStage(
      uow,
      actor,
      { negotiation: null, listing, terms, checkAvailability: true },
      settings,
      ctx,
    );
    if (refused) return refused;
  }
  const openingText = checkMemberText([['message', input.message, 'multi_line']]);
  if (openingText) return openingText;

  const t1 = transition({ status: null, op: 'open', ctx: {} });
  if (!t1.ok) throw new Error('T1 must apply to a new negotiation');
  let n: Negotiation;
  try {
    n = uow.negotiations.insert({
      id: ctx.deps.ids.ulid(),
      listingId: listing.id,
      ownerMemberId: listing.ownerMemberId,
      counterpartyMemberId: memberId,
      status: t1.to,
      previousStatus: null,
      guidanceRequestedBy: null,
      guidanceQuestion: null,
      guidanceRequestedAt: null,
      deadlineAt: ctx.now + settings.deadlineDays * DAY_MS,
      maxVersions: settings.maxVersions,
      currentVersionNo: 0,
      lastTurnAt: ctx.now,
      stalledFlag: false,
      stalledAt: null,
      outcomeReason: null,
      outcomeNote: null,
      endedAt: null,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    });
  } catch (error) {
    if (isUniqueConflict(error)) {
      throw duplicateNegotiation('You already have an active negotiation on this listing');
    }
    throw error;
  }
  notify(uow, n, n.ownerMemberId, { kind: 'negotiation.opened' }, ctx);
  audit(uow, ctx, {
    actor,
    action: 'negotiation.open',
    subjectKind: 'negotiation',
    subjectId: n.id,
    negotiationId: n.id,
    visibility: t1.auditVisibility,
    detail: { transition: t1.row, listing_id: listing.id, with_terms: terms !== null },
  });

  if (terms) {
    const t2 = transition({ status: n.status, op: 'propose', ctx: { firstProposal: true } });
    if (!t2.ok) throw new Error('T2 must apply to a negotiation opened with terms');
    const written = writeVersion(uow, actor, n, listing, terms, t2.to, ctx);
    if (written instanceof Error) throw written; // validated above; unreachable
    n = written.negotiation;
    emitProposalCreated(uow, n, written.version, memberId, ctx);
    audit(uow, ctx, {
      actor,
      action: 'proposal.propose',
      subjectKind: 'proposal_version',
      subjectId: written.version.id,
      negotiationId: n.id,
      visibility: t2.auditVisibility,
      detail: { transition: t2.row, version_no: written.version.versionNo },
    });
  }

  if (input.message !== undefined) {
    const message = uow.negotiations.insertMessage({
      id: ctx.deps.ids.ulid(),
      negotiationId: n.id,
      authorMemberId: memberId,
      credentialId: actor.credentialId ?? '',
      kind: 'message',
      body: input.message,
      createdAt: ctx.now,
    });
    notify(
      uow,
      n,
      n.ownerMemberId,
      {
        kind: 'message.posted',
        service: { message_id: message.id, message_kind: 'message' },
        untrusted: { author_handle: handleOf(uow, memberId), body: message.body },
      },
      ctx,
    );
    audit(uow, ctx, {
      actor,
      action: 'message.post',
      subjectKind: 'message',
      subjectId: message.id,
      negotiationId: n.id,
      visibility: 'participants',
      detail: { kind: 'message' },
    });
  }
  return toNegotiationView(uow, n, memberId, ctx.now);
}
