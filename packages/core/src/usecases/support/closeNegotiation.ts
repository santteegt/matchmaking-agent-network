import type { Actor } from '../../model/actor.js';
import type { Negotiation, OutcomeReason } from '../../model/negotiation.js';
import type { UnitOfWork } from '../../ports/repository.js';
import type { TransitionOp } from '../../rules/transitions.js';
import { transition } from '../../rules/transitions.js';
import type { SystemActorLabel } from './audit.js';
import type { UseCaseContext } from './context.js';
import { audit, handleOf } from './context.js';
import { applyDeadline } from './negotiationGuards.js';
import { notifyBoth } from './notify.js';

export type CloseReason = Extract<
  OutcomeReason,
  'admin_close' | 'listing_withdrawn' | 'no_longer_available'
>;

const OP: Record<CloseReason, TransitionOp> = {
  admin_close: 'admin_close',
  listing_withdrawn: 'listing_withdrawn',
  no_longer_available: 'sold_out_elsewhere',
};

const AUDIT_ACTION: Record<CloseReason, string> = {
  admin_close: 'admin.close',
  listing_withdrawn: 'negotiation.close_listing_withdrawn',
  no_longer_available: 'negotiation.close_no_longer_available',
};

export interface CloseOptions {
  /** Admin note (T19), stored as `outcome_note` and audited in `untrusted` only. */
  note?: string | null;
}

/**
 * Closes a non-terminal negotiation (T19, T20, T21): status `closed` with the outcome reason,
 * `ended_at`, `negotiation.closed` to both, and an audit entry (caller for T20, admin for T19,
 * `system:sold_out` for T21). One update, because terminal rows are immutable (FR-024). Returns the
 * stored row unchanged when the negotiation is already terminal, and the expired row when the
 * deadline had passed (T15 applied instead of the close).
 */
export function closeNegotiation(
  uow: UnitOfWork,
  n: Negotiation,
  reason: CloseReason,
  actor: Actor | SystemActorLabel,
  ctx: UseCaseContext,
  options: CloseOptions = {},
): Negotiation {
  // A negotiation already past its deadline expires as `deadline` first (T15), so a sell-out (T21),
  // a withdrawal (T20) or an admin close (T19) never rewrites that outcome (review D13).
  const current = applyDeadline(uow, n, ctx);
  if (current.status !== n.status) return current;
  const t = transition({ status: n.status, op: OP[reason], ctx: {} });
  if (!t.ok) return n;
  const note = options.note ?? null;
  const closed = uow.negotiations.updateState(n.id, {
    status: 'closed',
    outcomeReason: reason,
    ...(note !== null ? { outcomeNote: note } : {}),
    endedAt: ctx.now,
    updatedAt: ctx.now,
  });
  notifyBoth(
    uow,
    closed,
    {
      kind: 'negotiation.closed',
      service: { outcome_reason: reason },
      ...(note !== null && typeof actor !== 'string' && actor.memberId
        ? { untrusted: { author_handle: handleOf(uow, actor.memberId), outcome_note: note } }
        : {}),
    },
    ctx,
  );
  audit(uow, ctx, {
    actor,
    action: AUDIT_ACTION[reason],
    subjectKind: 'negotiation',
    subjectId: n.id,
    negotiationId: n.id,
    visibility: t.auditVisibility,
    detail: { transition: t.row, from: n.status, to: 'closed', outcome_reason: reason },
    ...(note !== null ? { untrusted: { reason: note } } : {}),
  });
  return closed;
}
