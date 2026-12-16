import type { DomainError } from '../errors.js';
import {
  awaitingGuidance,
  err,
  insufficientScope,
  invalidState,
  validationFailed,
  versionExpired,
  versionNotCurrent,
  versionRejected,
} from '../errors.js';
import type { Actor } from '../model/actor.js';
import { checkMemberText } from '../rules/textHygiene.js';
import type {
  Decision,
  DecisionKind,
  Negotiation,
  NegotiationStatus,
} from '../model/negotiation.js';
import type { UnitOfWork } from '../ports/repository.js';
import { canTake, unitsTaken } from '../rules/availability.js';
import { transition } from '../rules/transitions.js';
import { isVersionLive } from '../rules/versions.js';
import type { DealView } from './mappers/deal.js';
import { contactFor, toDealView } from './mappers/deal.js';
import type { NegotiationView } from './mappers/negotiation.js';
import { toNegotiationView } from './mappers/negotiation.js';
import { closeNegotiation } from './support/closeNegotiation.js';
import type { UseCaseContext } from './support/context.js';
import { audit, handleOf, iso, memberIdOf, viaFor } from './support/context.js';
import { enforceHardLimits, termsOfVersion } from './support/hardLimits.js';
import {
  checkVersionExpiry,
  guardParticipantOp,
  isParticipant,
} from './support/negotiationGuards.js';
import { notify, notifyBoth, otherParticipant } from './support/notify.js';
import { emitEvent } from './support/events.js';

/** The contracts `DecisionCreate` body. */
export interface ReportDecisionInput {
  kind: DecisionKind;
  version_no?: number;
  reason?: string;
  answer?: string;
}

/** The contracts `DecisionResult` shape. */
export interface DecisionResultView {
  decision: { id: string; kind: DecisionKind; version_no: number | null; created_at: string };
  already_recorded: boolean;
  negotiation: NegotiationView;
  deal: DealView | null;
}

function decisionView(d: Decision): DecisionResultView['decision'] {
  return { id: d.id, kind: d.kind, version_no: d.versionNo, created_at: iso(d.createdAt) };
}

/**
 * Reports an owner's decision (T10 to T13, T21; FR-025 to FR-029b, FR-034). Scope `decide`.
 *
 * `guidance_answer` (T10): only `guidance_requested_by` in `needs_guidance` (409 `invalid_state`),
 * `answer` required; restores the origin state and sends `guidance.answered` to the requester (with
 * the answer in `untrusted`) and to the other side (no text, clearing its `guidance.pending`); the
 * state change is audited for both participants, the answer with visibility `owner` only.
 *
 * `approve` and `reject` (`version_no` required, 422): guards (deadline, terminal, paused, version
 * expiry committed); 409 `awaiting_guidance`; 409 `version_not_current` (checked before the
 * status); 409 `version_expired`; status `provisional` (409 `invalid_state`); the caller's
 * uncleared endorsement of the version (409 `invalid_state`); a repeat returns the existing decision
 * with `already_recorded: true` and no event. The first approval (T11) sends `decision.recorded`;
 * the second (T12) re-checks availability (409 `quantity_unavailable`, state stays `provisional`),
 * records the deal, decrements availability, sells the listing out at zero (closing every sibling
 * negotiation, T21) and sends `deal.approved` to both with `contact_status` only. `reject` (T13)
 * marks the version `rejected`, returns to `negotiating` and clears the version's endorsements and
 * decisions; a later approval or rejection naming that version is 409 `version_not_current`
 * (analysis D12, owner decision 2026-11-10) and the next move is a counter. `decided_at` is set
 * on the caller's `decision.requested` events for the version. Refusals `version_not_current`,
 * `version_expired`, `invalid_state`, `awaiting_guidance` and `quantity_unavailable` write one
 * `decision.refused` entry (visibility `owner`), which the runner commits with the refusal.
 */
export function reportDecision(
  uow: UnitOfWork,
  actor: Actor,
  negotiationId: string,
  input: ReportDecisionInput,
  ctx: UseCaseContext,
): DecisionResultView | DomainError {
  if (!actor.scopes.includes('decide')) {
    return insufficientScope('This operation requires the decide scope');
  }
  const op = input.kind;
  // An approval repeated after the deal (new Idempotency-Key, lost response) is a harmless repeat,
  // not a terminal refusal: answer with the recorded decision and the deal (MVP review D4).
  if (op === 'approve') {
    const repeat = repeatedApprovalAfterDeal(uow, actor, negotiationId, input, ctx);
    if (repeat) return repeat;
  }
  const guarded = guardParticipantOp(uow, actor, negotiationId, op, ctx);
  if (guarded instanceof Error) return guarded;
  if (op === 'guidance_answer') return answerGuidance(uow, actor, guarded, input, ctx);
  const result = approveOrReject(uow, actor, guarded, input, ctx);
  if (result instanceof Error && AUDITED_DECISION_REFUSALS.has(result.code)) {
    auditDecisionRefusal(uow, actor, guarded, input, result, ctx);
  }
  return result;
}

/**
 * Refusals of an owner's `approve` or `reject` that leave evidence (review D5): a human said yes or
 * no, the agent reported it, and the service refused. Terminal, paused and hard-limit refusals are
 * audited where they are decided; a missing `version_no` is a client error and is not.
 */
const AUDITED_DECISION_REFUSALS: ReadonlySet<string> = new Set([
  'version_not_current',
  'version_expired',
  'invalid_state',
  'awaiting_guidance',
  'quantity_unavailable',
]);

/** One `decision.refused` entry, visibility `owner`, naming the code and the cited version. */
function auditDecisionRefusal(
  uow: UnitOfWork,
  actor: Actor,
  n: Negotiation,
  input: ReportDecisionInput,
  refusal: DomainError,
  ctx: UseCaseContext,
): void {
  audit(uow, ctx, {
    actor,
    action: 'decision.refused',
    subjectKind: 'negotiation',
    subjectId: n.id,
    negotiationId: n.id,
    visibility: 'owner',
    detail: {
      kind: input.kind,
      code: refusal.code,
      version_no: input.version_no ?? null,
      current_version_no: n.currentVersionNo,
      status: n.status,
    },
  });
}

function repeatedApprovalAfterDeal(
  uow: UnitOfWork,
  actor: Actor,
  negotiationId: string,
  input: ReportDecisionInput,
  ctx: UseCaseContext,
): DecisionResultView | null {
  const n = uow.negotiations.getForUpdate(negotiationId);
  if (!n || n.status !== 'approved' || !isParticipant(n, actor.memberId)) return null;
  if (input.version_no === undefined || input.version_no !== n.currentVersionNo) return null;
  const version = uow.negotiations.getVersion(n.id, n.currentVersionNo);
  if (!version) return null;
  const memberId = memberIdOf(actor);
  const existing = uow.negotiations.findActiveDecision(version.id, memberId, 'approve');
  if (!existing) return null;
  const deal = uow.deals.getByNegotiation(n.id);
  return {
    decision: decisionView(existing),
    already_recorded: true,
    negotiation: toNegotiationView(uow, n, memberId, ctx.now),
    deal: deal ? toDealView(uow, deal, memberId) : null,
  };
}

/**
 * The state to return to from `needs_guidance`. The single `previous_status` column cannot hold
 * both a guidance origin and a pause origin, so the origin is re-derived: `provisional` when both
 * participants hold an uncleared endorsement of the current version, else `negotiating`.
 */
function guidanceOrigin(uow: UnitOfWork, n: Negotiation): NegotiationStatus {
  if (n.currentVersionNo === 0) return 'negotiating';
  const version = uow.negotiations.getVersion(n.id, n.currentVersionNo);
  if (!version) return 'negotiating';
  const endorsers = new Set(
    uow.negotiations.listActiveEndorsements(version.id).map((e) => e.memberId),
  );
  return endorsers.has(n.ownerMemberId) && endorsers.has(n.counterpartyMemberId)
    ? 'provisional'
    : 'negotiating';
}

function answerGuidance(
  uow: UnitOfWork,
  actor: Actor,
  n: Negotiation,
  input: ReportDecisionInput,
  ctx: UseCaseContext,
): DecisionResultView | DomainError {
  const memberId = memberIdOf(actor);
  const t = transition({
    status: n.status,
    op: 'guidance_answer',
    ctx: {
      callerIsGuidanceRequester: n.guidanceRequestedBy === memberId,
      previousStatus: n.status === 'needs_guidance' ? guidanceOrigin(uow, n) : n.previousStatus,
    },
  });
  if (!t.ok) {
    return t.code === 'awaiting_guidance' || t.code === 'invalid_state'
      ? invalidState('Only the member who asked for guidance can report the answer')
      : err(t.code, undefined, { status: t.status });
  }
  const answer = typeof input.answer === 'string' ? input.answer : '';
  if (answer.trim() === '') return validationFailed('answer is required for guidance_answer');
  const answerText = checkMemberText([['answer', answer, 'multi_line']]);
  if (answerText) return answerText;

  const current =
    n.currentVersionNo > 0 ? uow.negotiations.getVersion(n.id, n.currentVersionNo) : null;
  const decision = uow.negotiations.insertDecision({
    id: ctx.deps.ids.ulid(),
    negotiationId: n.id,
    versionId: current?.id ?? null,
    versionNo: current?.versionNo ?? null,
    memberId,
    kind: 'guidance_answer',
    answer,
    reason: null,
    reportedByCredentialId: actor.credentialId ?? '',
    via: viaFor(actor),
    createdAt: ctx.now,
    clearedAt: null,
  });
  let restored = uow.negotiations.updateState(n.id, {
    status: t.to,
    previousStatus: null,
    guidanceRequestedBy: null,
    guidanceQuestion: null,
    guidanceRequestedAt: null,
    lastTurnAt: ctx.now,
    updatedAt: ctx.now,
  });
  notify(
    uow,
    restored,
    memberId,
    {
      kind: 'guidance.answered',
      untrusted: { author_handle: handleOf(uow, memberId), answer },
    },
    ctx,
  );
  // The other side got `guidance.pending` (T9); this clears it explicitly, without the answer
  // (review D7): the negotiation moves again.
  notify(uow, restored, otherParticipant(n, memberId), { kind: 'guidance.answered' }, ctx);
  audit(uow, ctx, {
    actor,
    action: 'decision.guidance_answer',
    subjectKind: 'decision',
    subjectId: decision.id,
    negotiationId: n.id,
    visibility: 'owner',
    detail: { transition: t.row, from: n.status, to: t.to },
    untrusted: { answer },
  });
  // The state change is visible to both participants without text; the answer stays with the
  // answering side (review D6).
  audit(uow, ctx, {
    actor,
    action: 'negotiation.guidance_answered',
    subjectKind: 'negotiation',
    subjectId: n.id,
    negotiationId: n.id,
    visibility: t.auditVisibility,
    detail: { transition: t.row, from: n.status, to: t.to },
  });
  // A version that expired while guidance was pending expires now (T16), after the restore.
  restored = checkVersionExpiry(uow, restored, ctx);
  return {
    decision: decisionView(decision),
    already_recorded: false,
    negotiation: toNegotiationView(uow, restored, memberId, ctx.now),
    deal: null,
  };
}

function approveOrReject(
  uow: UnitOfWork,
  actor: Actor,
  n: Negotiation,
  input: ReportDecisionInput,
  ctx: UseCaseContext,
): DecisionResultView | DomainError {
  const memberId = memberIdOf(actor);
  const kind = input.kind as 'approve' | 'reject';
  if (input.version_no === undefined) {
    return validationFailed(`version_no is required for ${kind}`);
  }
  if (kind === 'reject') {
    const text = checkMemberText([['reason', input.reason, 'multi_line']]);
    if (text) return text;
  }
  if (n.status === 'needs_guidance') {
    return awaitingGuidance('Waiting for an owner to answer a guidance question');
  }
  if (n.currentVersionNo === 0 || input.version_no !== n.currentVersionNo) {
    return versionNotCurrent(`Version ${input.version_no} is not the current version`);
  }
  const version = uow.negotiations.getVersion(n.id, n.currentVersionNo);
  if (!version) throw new Error(`current version of ${n.id} is missing`);
  if (version.status === 'rejected') {
    // Analysis D12, owner decision 2026-11-10: a rejected version is never approved again.
    return versionRejected(version.versionNo);
  }
  if (!isVersionLive(version, ctx.now)) {
    return versionExpired(`Version ${version.versionNo} has expired`);
  }
  if (n.status !== 'provisional') {
    return invalidState('Decisions are reported only when both sides endorsed the current version');
  }
  const endorsements = uow.negotiations.listActiveEndorsements(version.id);
  if (!endorsements.some((e) => e.memberId === memberId)) {
    return invalidState('Endorse the current version before reporting a decision on it');
  }
  const existing = uow.negotiations.findActiveDecision(version.id, memberId, kind);
  if (existing) {
    return {
      decision: decisionView(existing),
      already_recorded: true,
      negotiation: toNegotiationView(uow, n, memberId, ctx.now),
      deal: null,
    };
  }

  const other = otherParticipant(n, memberId);
  const otherApproval = uow.negotiations.findActiveDecision(version.id, other, 'approve');
  const listing = uow.listings.getById(n.listingId);
  if (!listing) throw new Error(`listing ${n.listingId} of negotiation ${n.id} is missing`);
  if (kind === 'approve') {
    // FR-013, owner ruling 2026-11-09: the approver's limits in force now, against the cited
    // version's terms; the negotiation stays provisional and the other side learns nothing (T096).
    const limited = enforceHardLimits(
      uow,
      actor,
      listing,
      termsOfVersion(version),
      'decision',
      ctx,
      {
        negotiationId: n.id,
        versionNo: version.versionNo,
      },
    );
    if (limited) return limited;
  }
  // A version without quantity takes one unit of a finite stock (rules/availability.ts, review D2).
  const quantityAvailable = canTake(listing.availabilityRemaining, version.quantity);

  const t = transition({
    status: n.status,
    op: kind,
    ctx: { otherApproved: otherApproval !== null, quantityAvailable },
  });
  if (!t.ok) return err(t.code, undefined, { status: t.status });

  const decision = uow.negotiations.insertDecision({
    id: ctx.deps.ids.ulid(),
    negotiationId: n.id,
    versionId: version.id,
    versionNo: version.versionNo,
    memberId,
    kind,
    answer: null,
    reason: kind === 'reject' ? (input.reason ?? null) : null,
    reportedByCredentialId: actor.credentialId ?? '',
    via: viaFor(actor),
    createdAt: ctx.now,
    clearedAt: null,
  });
  uow.inbox.setDecidedAt(memberId, n.id, version.versionNo, ctx.now);
  const actorHandle = handleOf(uow, memberId);

  if (t.row === 'T13') {
    // The rejected version is dead (D12): its status becomes `rejected`, `current_version_no` keeps
    // naming it for the next counter's `expected_version`, and the rejection clears the version's
    // endorsements and decisions, itself included.
    uow.negotiations.setVersionStatus(version.id, t.versionStatus ?? 'rejected', ctx.now);
    uow.negotiations.clearEndorsements(version.id, ctx.now);
    uow.negotiations.clearApprovals(version.id, ctx.now);
    const updated = uow.negotiations.updateState(n.id, {
      status: t.to,
      lastTurnAt: ctx.now,
      updatedAt: ctx.now,
    });
    const reason = input.reason ?? null;
    notify(
      uow,
      updated,
      other,
      {
        kind: 'decision.recorded',
        versionNo: version.versionNo,
        service: { decision: 'rejected' },
        ...(reason ? { untrusted: { author_handle: actorHandle, reason } } : {}),
      },
      ctx,
    );
    audit(uow, ctx, {
      actor,
      action: 'decision.reject',
      subjectKind: 'decision',
      subjectId: decision.id,
      negotiationId: n.id,
      visibility: t.auditVisibility,
      detail: { transition: t.row, version_no: version.versionNo, via: decision.via },
      ...(reason ? { untrusted: { reason } } : {}),
    });
    return {
      decision: decisionView(decision),
      already_recorded: false,
      negotiation: toNegotiationView(uow, updated, memberId, ctx.now),
      deal: null,
    };
  }

  if (t.row === 'T11') {
    const updated = uow.negotiations.updateState(n.id, { lastTurnAt: ctx.now, updatedAt: ctx.now });
    notify(
      uow,
      updated,
      other,
      {
        kind: 'decision.recorded',
        versionNo: version.versionNo,
        service: { decision: 'approved' },
      },
      ctx,
    );
    audit(uow, ctx, {
      actor,
      action: 'decision.approve',
      subjectKind: 'decision',
      subjectId: decision.id,
      negotiationId: n.id,
      visibility: t.auditVisibility,
      detail: { transition: t.row, version_no: version.versionNo, via: decision.via },
    });
    return {
      decision: decisionView(decision),
      already_recorded: false,
      negotiation: toNegotiationView(uow, updated, memberId, ctx.now),
      deal: null,
    };
  }

  // T12: the second approval of the same current version records the deal (constitution I).
  if (!otherApproval) throw new Error('T12 needs the other approval');
  const ownerIsSeller = listing.side === 'offer';
  const sellerMemberId = ownerIsSeller ? n.ownerMemberId : n.counterpartyMemberId;
  const buyerMemberId = ownerIsSeller ? n.counterpartyMemberId : n.ownerMemberId;
  const decidedAt = (m: string): number =>
    m === memberId ? decision.createdAt : otherApproval.createdAt;
  const deal = uow.deals.insert({
    id: ctx.deps.ids.ulid(),
    negotiationId: n.id,
    listingId: listing.id,
    versionId: version.id,
    versionNo: version.versionNo,
    sellerMemberId,
    buyerMemberId,
    sellerHandle: handleOf(uow, sellerMemberId),
    buyerHandle: handleOf(uow, buyerMemberId),
    priceAmount: version.priceAmount,
    currency: version.currency,
    quantity: version.quantity,
    termsCanonical: version.termsCanonical,
    termsHash: version.termsHash,
    linkUrl: listing.linkUrl,
    sellerDecidedAt: decidedAt(sellerMemberId),
    buyerDecidedAt: decidedAt(buyerMemberId),
    approvedAt: ctx.now,
    createdAt: ctx.now,
  });
  const approved = uow.negotiations.updateState(n.id, {
    status: t.to,
    outcomeReason: 'deal',
    endedAt: ctx.now,
    lastTurnAt: ctx.now,
    updatedAt: ctx.now,
  });
  const contactStatus = contactFor(uow, deal, memberId).status;
  notifyBoth(
    uow,
    approved,
    {
      kind: 'deal.approved',
      versionNo: version.versionNo,
      service: {
        deal_id: deal.id,
        price: { amount: deal.priceAmount, currency: deal.currency },
        quantity: deal.quantity,
        contact_status: contactStatus,
      },
    },
    ctx,
  );
  audit(uow, ctx, {
    actor,
    action: 'decision.approve',
    subjectKind: 'decision',
    subjectId: decision.id,
    negotiationId: n.id,
    visibility: t.auditVisibility,
    detail: {
      transition: t.row,
      version_no: version.versionNo,
      via: decision.via,
      deal_id: deal.id,
    },
  });

  // FR-029b: availability is reduced by the agreed quantity (one unit for a version without
  // quantity); a listing with unlimited availability does not decrement.
  if (listing.availabilityRemaining !== null) {
    const after = uow.listings.decrementAvailability(
      listing.id,
      unitsTaken(version.quantity),
      ctx.now,
    );
    if (after.availabilityRemaining === 0) {
      emitEvent(
        uow,
        {
          memberId: listing.ownerMemberId,
          kind: 'listing.sold_out',
          listingId: listing.id,
          service: { listing_id: listing.id, status: after.status, deal_id: deal.id },
        },
        ctx.deps,
      );
      audit(uow, ctx, {
        actor: 'system:sold_out',
        action: 'listing.sold_out',
        subjectKind: 'listing',
        subjectId: listing.id,
        visibility: 'participants',
        detail: { deal_id: deal.id },
      });
      for (const sibling of uow.listings.listNonTerminalNegotiations(listing.id)) {
        closeNegotiation(uow, sibling, 'no_longer_available', 'system:sold_out', ctx);
      }
    }
  }

  return {
    decision: decisionView(decision),
    already_recorded: false,
    negotiation: toNegotiationView(uow, approved, memberId, ctx.now),
    deal: toDealView(uow, deal, memberId),
  };
}
