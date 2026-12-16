import type { DomainError } from '../errors.js';
import { err, insufficientScope } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { UnitOfWork } from '../ports/repository.js';
import { checkMemberText } from '../rules/textHygiene.js';
import { transition } from '../rules/transitions.js';
import type { NegotiationView } from './mappers/negotiation.js';
import { toNegotiationView } from './mappers/negotiation.js';
import type { UseCaseContext } from './support/context.js';
import { audit, handleOf, memberIdOf } from './support/context.js';
import { guardParticipantOp } from './support/negotiationGuards.js';
import { notify, otherParticipant } from './support/notify.js';

/** The contracts `GuidanceCreate` body. */
export interface RequestGuidanceInput {
  question: string;
}

/**
 * Asks the caller's own owner a concrete question (T9, FR-023): from `negotiating` or
 * `provisional` with no guidance pending (else 409 `invalid_state`); saves `previous_status`,
 * stores the question in `negotiations.guidance_question`, keeps `deadline_at`; the requester gets
 * `guidance.requested` (question in `untrusted`, `action: ask_owner_guidance`) and the other side
 * `guidance.pending` with no text. Two audit entries: the state change with visibility
 * `participants` and no text, and `guidance.request` with visibility `owner` carrying the question
 * in `untrusted` only (guidance is hidden from the counterparty).
 */
export function requestGuidance(
  uow: UnitOfWork,
  actor: Actor,
  negotiationId: string,
  input: RequestGuidanceInput,
  ctx: UseCaseContext,
): NegotiationView | DomainError {
  if (!actor.scopes.includes('negotiate')) {
    return insufficientScope('This operation requires the negotiate scope');
  }
  const memberId = memberIdOf(actor);
  const guarded = guardParticipantOp(uow, actor, negotiationId, 'request_guidance', ctx);
  if (guarded instanceof Error) return guarded;
  const n = guarded;
  const text = checkMemberText([['question', input.question, 'multi_line']]);
  if (text) return text;
  const t = transition({
    status: n.status,
    op: 'request_guidance',
    ctx: { guidancePending: n.guidanceRequestedBy !== null },
  });
  if (!t.ok) return err(t.code, undefined, { status: t.status });

  const updated = uow.negotiations.updateState(n.id, {
    status: t.to,
    previousStatus: n.status,
    guidanceRequestedBy: memberId,
    guidanceQuestion: input.question,
    guidanceRequestedAt: ctx.now,
    lastTurnAt: ctx.now,
    updatedAt: ctx.now,
  });
  const authorHandle = handleOf(uow, memberId);
  notify(
    uow,
    updated,
    memberId,
    {
      kind: 'guidance.requested',
      action: 'ask_owner_guidance',
      versionNo: n.currentVersionNo > 0 ? n.currentVersionNo : null,
      untrusted: { author_handle: authorHandle, question: input.question },
    },
    ctx,
  );
  notify(uow, updated, otherParticipant(n, memberId), { kind: 'guidance.pending' }, ctx);
  audit(uow, ctx, {
    actor,
    action: 'guidance.request',
    subjectKind: 'negotiation',
    subjectId: n.id,
    negotiationId: n.id,
    visibility: 'owner',
    detail: { transition: t.row, from: n.status, to: t.to },
    untrusted: { question: input.question },
  });
  // The state change is visible to both participants without text; the question stays with the
  // asking side (review D6).
  audit(uow, ctx, {
    actor,
    action: 'negotiation.guidance_requested',
    subjectKind: 'negotiation',
    subjectId: n.id,
    negotiationId: n.id,
    visibility: t.auditVisibility,
    detail: { transition: t.row, from: n.status, to: t.to },
  });
  return toNegotiationView(uow, updated, memberId, ctx.now);
}
