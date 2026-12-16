import type { DomainError } from '../errors.js';
import {
  awaitingGuidance,
  err,
  insufficientScope,
  versionExpired,
  versionNotCurrent,
  versionRejected,
} from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { UnitOfWork } from '../ports/repository.js';
import { isVersionLive } from '../rules/versions.js';
import { transition } from '../rules/transitions.js';
import type { NegotiationView } from './mappers/negotiation.js';
import { toNegotiationView } from './mappers/negotiation.js';
import type { UseCaseContext } from './support/context.js';
import { audit, memberIdOf } from './support/context.js';
import { enforceHardLimits, termsOfVersion } from './support/hardLimits.js';
import { guardParticipantOp } from './support/negotiationGuards.js';
import { notify, notifyBoth, otherParticipant } from './support/notify.js';
import { versionService, versionUntrusted } from './support/proposalEvents.js';

/** The contracts `VersionRef` body. */
export interface EndorseInput {
  version_no: number;
}

/**
 * Endorses the current version (T7, T8; FR-021). Order: guards; 409 `awaiting_guidance`; 409
 * `version_not_current` (also for a rejected current version, analysis D12); 409 `version_expired` (the expiry itself is committed by the guards); a
 * repeat by the same member returns the view with no new event (research R3); status must be
 * `negotiating` (409 `invalid_state`). The first endorsement sends `endorsement.recorded` to the
 * other side; the second distinct one moves to `provisional` and sends `decision.requested` to both
 * with `action: ask_owner_decision`, the numeric terms in `service` and the text in `untrusted`.
 */
export function endorse(
  uow: UnitOfWork,
  actor: Actor,
  negotiationId: string,
  input: EndorseInput,
  ctx: UseCaseContext,
): NegotiationView | DomainError {
  if (!actor.scopes.includes('negotiate')) {
    return insufficientScope('This operation requires the negotiate scope');
  }
  const memberId = memberIdOf(actor);
  const guarded = guardParticipantOp(uow, actor, negotiationId, 'endorse', ctx);
  if (guarded instanceof Error) return guarded;
  let n = guarded;
  if (n.status === 'needs_guidance') {
    return awaitingGuidance('Waiting for an owner to answer a guidance question');
  }
  if (input.version_no !== n.currentVersionNo || n.currentVersionNo === 0) {
    return versionNotCurrent(`Version ${input.version_no} is not the current version`);
  }
  const version = uow.negotiations.getVersion(n.id, n.currentVersionNo);
  if (!version) throw new Error(`current version of ${n.id} is missing`);
  if (version.status === 'rejected') {
    // Analysis D12, owner decision 2026-11-10: a rejected version is never endorsed again.
    return versionRejected(version.versionNo);
  }
  if (!isVersionLive(version, ctx.now)) {
    return versionExpired(`Version ${version.versionNo} has expired`);
  }

  const active = uow.negotiations.listActiveEndorsements(version.id);
  if (active.some((e) => e.memberId === memberId)) {
    return toNegotiationView(uow, n, memberId, ctx.now);
  }
  // FR-013: the endorser's own hard limits against the endorsed version's terms (T096).
  const listing = uow.listings.getById(n.listingId);
  if (!listing) throw new Error(`listing ${n.listingId} of negotiation ${n.id} is missing`);
  const limited = enforceHardLimits(uow, actor, listing, termsOfVersion(version), 'endorse', ctx, {
    negotiationId: n.id,
    versionNo: version.versionNo,
  });
  if (limited) return limited;
  const other = otherParticipant(n, memberId);
  const t = transition({
    status: n.status,
    op: 'endorse',
    ctx: {
      otherEndorsed: active.some((e) => e.memberId === other),
      currentVersionRejected: false, // refused above
    },
  });
  if (!t.ok) return err(t.code, undefined, { status: t.status });

  const endorsement = uow.negotiations.insertEndorsement({
    id: ctx.deps.ids.ulid(),
    negotiationId: n.id,
    versionId: version.id,
    versionNo: version.versionNo,
    memberId,
    credentialId: actor.credentialId ?? '',
    createdAt: ctx.now,
    clearedAt: null,
  });
  n = uow.negotiations.updateState(n.id, { status: t.to, lastTurnAt: ctx.now, updatedAt: ctx.now });

  if (t.row === 'T8') {
    notifyBoth(
      uow,
      n,
      {
        kind: 'decision.requested',
        action: 'ask_owner_decision',
        versionNo: version.versionNo,
        service: versionService(version),
        untrusted: versionUntrusted(uow, version),
      },
      ctx,
    );
  } else {
    notify(uow, n, other, { kind: 'endorsement.recorded', versionNo: version.versionNo }, ctx);
  }
  audit(uow, ctx, {
    actor,
    action: 'endorse',
    subjectKind: 'endorsement',
    subjectId: endorsement.id,
    negotiationId: n.id,
    visibility: t.auditVisibility,
    detail: { transition: t.row, version_no: version.versionNo, to: t.to },
  });
  return toNegotiationView(uow, n, memberId, ctx.now);
}
