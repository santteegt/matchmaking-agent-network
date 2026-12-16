import type { DomainError } from '../../errors.js';
import { negotiationPaused, negotiationTerminal, notFound } from '../../errors.js';
import type { Actor } from '../../model/actor.js';
import type { Negotiation, NegotiationStatus } from '../../model/negotiation.js';
import { isTerminalStatus } from '../../model/negotiation.js';
import type { UnitOfWork } from '../../ports/repository.js';
import { isVersionOverdue } from '../../rules/expiry.js';
import type { TransitionOp } from '../../rules/transitions.js';
import { transition } from '../../rules/transitions.js';
import type { UseCaseContext } from './context.js';
import { audit } from './context.js';
import type { SystemActorLabel } from './audit.js';
import { notifyBoth } from './notify.js';

export function isParticipant(n: Negotiation, memberId: string | null): boolean {
  return memberId !== null && (memberId === n.ownerMemberId || memberId === n.counterpartyMemberId);
}

/**
 * The negotiation, when the actor takes part in it; otherwise 404 `not_found`, never 403, so
 * existence does not leak (FR-016). The repository is bound to the actor's community (FR-041).
 */
export function loadForParticipant(
  uow: UnitOfWork,
  actor: Actor,
  id: string,
): Negotiation | DomainError {
  const n = uow.negotiations.getForUpdate(id);
  if (!n || !isParticipant(n, actor.memberId)) return notFound('No such negotiation');
  return n;
}

/**
 * T15 on the next mutation: a non-terminal negotiation (paused included) at or past `deadline_at`
 * becomes `expired` with `outcome_reason: deadline`, `negotiation.expired` goes to both, and the
 * change is audited as `system:deadline`. Returns the (possibly updated) row.
 */
export function applyDeadline(
  uow: UnitOfWork,
  n: Negotiation,
  ctx: UseCaseContext,
  actor: SystemActorLabel = 'system:deadline',
): Negotiation {
  if (isTerminalStatus(n.status) || ctx.now < n.deadlineAt) return n;
  const t = transition({ status: n.status, op: 'deadline_passed', ctx: {} });
  if (!t.ok) return n;
  const expired = uow.negotiations.updateState(n.id, {
    status: 'expired',
    outcomeReason: 'deadline',
    endedAt: ctx.now,
    updatedAt: ctx.now,
  });
  notifyBoth(
    uow,
    expired,
    { kind: 'negotiation.expired', service: { outcome_reason: 'deadline' } },
    ctx,
  );
  audit(uow, ctx, {
    actor,
    action: 'negotiation.expire',
    subjectKind: 'negotiation',
    subjectId: n.id,
    negotiationId: n.id,
    visibility: t.auditVisibility,
    detail: { transition: t.row, from: n.status, to: 'expired', outcome_reason: 'deadline' },
  });
  return expired;
}

/**
 * Commits T15 when due and refuses with 409 `negotiation_terminal` (the expiry stays committed
 * because the runner commits a returned refusal). Returns null when the deadline has not passed.
 */
export function checkDeadline(
  uow: UnitOfWork,
  n: Negotiation,
  ctx: UseCaseContext,
): DomainError | null {
  const after = applyDeadline(uow, n, ctx);
  return after.status === 'expired' && n.status !== 'expired'
    ? negotiationTerminal('The negotiation passed its deadline and has expired')
    : null;
}

/**
 * T16 on the next mutation. When the current version is stored `current` but past `expires_at`, it
 * becomes `expired` and its endorsements and approvals are cleared through `cleared_at`; from
 * `provisional` the negotiation returns to `negotiating` and `version.expired` goes to both. In
 * `needs_guidance` and `paused` nothing is written: the origin state is restored first, and the
 * next mutation applies the expiry. Returns the (possibly updated) row.
 */
export function checkVersionExpiry(
  uow: UnitOfWork,
  n: Negotiation,
  ctx: UseCaseContext,
  actor: SystemActorLabel = 'system:version_expiry',
): Negotiation {
  if (n.currentVersionNo === 0) return n;
  if (n.status !== 'provisional' && n.status !== 'negotiating' && n.status !== 'open') return n;
  const version = uow.negotiations.getVersion(n.id, n.currentVersionNo);
  if (!version || !isVersionOverdue(version, ctx.now)) return n;

  uow.negotiations.setVersionStatus(version.id, 'expired', ctx.now);
  uow.negotiations.clearEndorsements(version.id, ctx.now);
  uow.negotiations.clearApprovals(version.id, ctx.now);

  if (n.status !== 'provisional') {
    audit(uow, ctx, {
      actor,
      action: 'version.expire',
      subjectKind: 'proposal_version',
      subjectId: version.id,
      negotiationId: n.id,
      visibility: 'participants',
      detail: { version_no: version.versionNo, status: n.status },
    });
    return n;
  }

  const t = transition({ status: n.status, op: 'version_expired', ctx: {} });
  if (!t.ok) return n;
  const updated = uow.negotiations.updateState(n.id, { status: t.to, updatedAt: ctx.now });
  notifyBoth(uow, updated, { kind: 'version.expired', versionNo: version.versionNo }, ctx);
  audit(uow, ctx, {
    actor,
    action: 'version.expire',
    subjectKind: 'proposal_version',
    subjectId: version.id,
    negotiationId: n.id,
    visibility: t.auditVisibility,
    detail: { transition: t.row, version_no: version.versionNo, from: n.status, to: t.to },
  });
  return updated;
}

/**
 * The guards every participant operation on an existing negotiation runs, in order (T046, T22):
 * participant or 404; the deadline (T15, committed, 409 `negotiation_terminal`); terminal (409
 * `negotiation_terminal`) and paused (409 `negotiation_paused`), both refusals audited with
 * visibility `owner`; then the current version's expiry (T16, committed, the operation goes on).
 */
export function guardParticipantOp(
  uow: UnitOfWork,
  actor: Actor,
  id: string,
  op: TransitionOp,
  ctx: UseCaseContext,
): Negotiation | DomainError {
  const loaded = loadForParticipant(uow, actor, id);
  if (loaded instanceof Error) return loaded;
  const deadline = checkDeadline(uow, loaded, ctx);
  if (deadline) return deadline;

  const status: NegotiationStatus = loaded.status;
  if (isTerminalStatus(status) || status === 'paused') {
    const terminal = isTerminalStatus(status);
    audit(uow, ctx, {
      actor,
      action: `${op}.refused_${terminal ? 'terminal' : 'paused'}`,
      subjectKind: 'negotiation',
      subjectId: loaded.id,
      negotiationId: loaded.id,
      visibility: 'owner',
      detail: { op, status },
    });
    return terminal
      ? negotiationTerminal('The negotiation has ended; nothing more can change')
      : negotiationPaused('An admin paused this negotiation');
  }
  return checkVersionExpiry(uow, loaded, ctx);
}
