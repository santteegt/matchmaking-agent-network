import type { DomainError } from '../errors.js';
import { err, invalidState, negotiationTerminal, validationFailed } from '../errors.js';
import type { Actor } from '../model/actor.js';
import { isTerminalStatus, type Negotiation } from '../model/negotiation.js';
import type { UnitOfWork } from '../ports/repository.js';
import { transition } from '../rules/transitions.js';
import type { AdminNegotiationView } from './adminViews.js';
import { buildAdminDetail } from './adminViews.js';
import { asAdminActor, loadForAdmin, requireAdmin } from './support/adminGuard.js';
import { closeNegotiation } from './support/closeNegotiation.js';
import type { UseCaseContext } from './support/context.js';
import { audit } from './support/context.js';
import { checkDeadline } from './support/negotiationGuards.js';
import { notifyBoth } from './support/notify.js';

export const ADMIN_REASON_MAX = 500;

export interface AdminReasonInput {
  reason: string;
}

function validReason(input: AdminReasonInput): DomainError | string {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length === 0) return validationFailed('reason is required');
  if (reason.length > ADMIN_REASON_MAX) {
    return validationFailed(`reason must be at most ${ADMIN_REASON_MAX} characters`);
  }
  return reason;
}

/**
 * Common entry of the three interventions (FR-038; tasks T110): admin scope, a reason of 1 to 500
 * characters, the negotiation (404), no participation by the admin (403), and the deadline applied
 * first (deadlines keep running during a pause, owner interpretation): a negotiation past its
 * deadline expires here and the intervention is refused as `negotiation_terminal`.
 */
function prepare(
  uow: UnitOfWork,
  actor: Actor,
  negotiationId: string,
  input: AdminReasonInput,
  ctx: UseCaseContext,
): { n: Negotiation; reason: string } | DomainError {
  const refused = requireAdmin(actor);
  if (refused) return refused;
  const reason = validReason(input);
  if (reason instanceof Error) return reason;
  const loaded = loadForAdmin(uow, actor, negotiationId);
  if (loaded instanceof Error) return loaded;
  if (isTerminalStatus(loaded.status)) {
    return negotiationTerminal('The negotiation has ended; nothing can change it');
  }
  const expired = checkDeadline(uow, loaded, ctx);
  if (expired) return expired;
  return { n: loaded, reason };
}

/** T17: any active status to `paused`, `previous_status` saved, `negotiation.paused` to both. */
export function adminPause(
  uow: UnitOfWork,
  actor: Actor,
  negotiationId: string,
  input: AdminReasonInput,
  ctx: UseCaseContext,
): AdminNegotiationView | DomainError {
  const ready = prepare(uow, actor, negotiationId, input, ctx);
  if (ready instanceof Error) return ready;
  const { n, reason } = ready;
  const t = transition({ status: n.status, op: 'admin_pause', ctx: {} });
  if (!t.ok) return err(t.code, undefined, { status: t.status });
  const paused = uow.negotiations.updateState(n.id, {
    status: 'paused',
    previousStatus: n.status,
    updatedAt: ctx.now,
  });
  notifyBoth(
    uow,
    paused,
    { kind: 'negotiation.paused', service: { previous_status: n.status } },
    ctx,
  );
  audit(uow, ctx, {
    actor: asAdminActor(actor),
    action: 'admin.pause',
    subjectKind: 'negotiation',
    subjectId: n.id,
    negotiationId: n.id,
    visibility: t.auditVisibility,
    detail: { transition: t.row, from: n.status, to: 'paused' },
    untrusted: { reason },
  });
  return buildAdminDetail(uow, paused, ctx.now);
}

/** T18: `paused` back to `previous_status`, `negotiation.resumed` to both; 409 `invalid_state` otherwise. */
export function adminResume(
  uow: UnitOfWork,
  actor: Actor,
  negotiationId: string,
  input: AdminReasonInput,
  ctx: UseCaseContext,
): AdminNegotiationView | DomainError {
  const ready = prepare(uow, actor, negotiationId, input, ctx);
  if (ready instanceof Error) return ready;
  const { n, reason } = ready;
  if (n.status !== 'paused') return invalidState('The negotiation is not paused');
  const t = transition({
    status: n.status,
    op: 'admin_resume',
    ctx: { previousStatus: n.previousStatus ?? 'negotiating' },
  });
  if (!t.ok) return err(t.code, undefined, { status: t.status });
  const restored = t.to;
  const resumed = uow.negotiations.updateState(n.id, {
    status: restored,
    previousStatus: null,
    updatedAt: ctx.now,
  });
  notifyBoth(uow, resumed, { kind: 'negotiation.resumed', service: {} }, ctx);
  audit(uow, ctx, {
    actor: asAdminActor(actor),
    action: 'admin.resume',
    subjectKind: 'negotiation',
    subjectId: n.id,
    negotiationId: n.id,
    visibility: t.auditVisibility,
    detail: { transition: t.row, from: 'paused', to: restored },
    untrusted: { reason },
  });
  return buildAdminDetail(uow, resumed, ctx.now);
}

/** T19: any non-terminal status to `closed` with `admin_close`, through `closeNegotiation`. */
export function adminClose(
  uow: UnitOfWork,
  actor: Actor,
  negotiationId: string,
  input: AdminReasonInput,
  ctx: UseCaseContext,
): AdminNegotiationView | DomainError {
  const ready = prepare(uow, actor, negotiationId, input, ctx);
  if (ready instanceof Error) return ready;
  const { n, reason } = ready;
  const closed = closeNegotiation(uow, n, 'admin_close', asAdminActor(actor), ctx, {
    note: reason,
  });
  return buildAdminDetail(uow, closed, ctx.now);
}
