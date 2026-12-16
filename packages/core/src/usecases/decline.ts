import type { DomainError } from '../errors.js';
import { err, insufficientScope, validationFailed } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { UnitOfWork } from '../ports/repository.js';
import { checkMemberText } from '../rules/textHygiene.js';
import { transition } from '../rules/transitions.js';
import type { NegotiationView } from './mappers/negotiation.js';
import { toNegotiationView } from './mappers/negotiation.js';
import type { UseCaseContext } from './support/context.js';
import { audit, handleOf, memberIdOf } from './support/context.js';
import { guardParticipantOp } from './support/negotiationGuards.js';
import { notifyBoth } from './support/notify.js';

/** The contracts `DeclineCreate` body. */
export interface DeclineInput {
  reason: string;
}

export const DECLINE_REASON_MAX = 500;

/**
 * Ends the negotiation as no deal (T14, FR-023) from `open`, `negotiating`, `needs_guidance` or
 * `provisional`: a reason of 1 to 500 characters is required; status `no_deal`, `outcome_reason:
 * declined`, `outcome_note` (returned as `untrusted.outcome_note`), `ended_at`;
 * `negotiation.no_deal` to both.
 */
export function decline(
  uow: UnitOfWork,
  actor: Actor,
  negotiationId: string,
  input: DeclineInput,
  ctx: UseCaseContext,
): NegotiationView | DomainError {
  if (!actor.scopes.includes('negotiate')) {
    return insufficientScope('This operation requires the negotiate scope');
  }
  const memberId = memberIdOf(actor);
  const guarded = guardParticipantOp(uow, actor, negotiationId, 'decline', ctx);
  if (guarded instanceof Error) return guarded;
  const n = guarded;
  const reason = typeof input.reason === 'string' ? input.reason : '';
  if (reason.length < 1 || reason.length > DECLINE_REASON_MAX) {
    return validationFailed(`reason must be 1 to ${DECLINE_REASON_MAX} characters`);
  }
  const text = checkMemberText([['reason', reason, 'multi_line']]);
  if (text) return text;
  const t = transition({ status: n.status, op: 'decline', ctx: {} });
  if (!t.ok) return err(t.code, undefined, { status: t.status });

  const declined = uow.negotiations.updateState(n.id, {
    status: t.to,
    outcomeReason: 'declined',
    outcomeNote: reason,
    endedAt: ctx.now,
    lastTurnAt: ctx.now,
    updatedAt: ctx.now,
  });
  notifyBoth(
    uow,
    declined,
    {
      kind: 'negotiation.no_deal',
      service: { outcome_reason: 'declined' },
      untrusted: { author_handle: handleOf(uow, memberId), outcome_note: reason },
    },
    ctx,
  );
  audit(uow, ctx, {
    actor,
    action: 'negotiation.decline',
    subjectKind: 'negotiation',
    subjectId: n.id,
    negotiationId: n.id,
    visibility: t.auditVisibility,
    detail: { transition: t.row, from: n.status, to: t.to },
    untrusted: { reason },
  });
  return toNegotiationView(uow, declined, memberId, ctx.now);
}
