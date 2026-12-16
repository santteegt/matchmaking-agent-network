import type { DomainError } from '../errors.js';
import { awaitingGuidance, err, insufficientScope, versionLimitReached } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { UnitOfWork } from '../ports/repository.js';
import { transition } from '../rules/transitions.js';
import { checkExpectedVersion } from '../rules/versions.js';
import type { NegotiationView } from './mappers/negotiation.js';
import { toNegotiationView } from './mappers/negotiation.js';
import type { ProposalGuardSettings, UseCaseContext } from './support/context.js';
import { audit, memberIdOf } from './support/context.js';
import { guardParticipantOp } from './support/negotiationGuards.js';
import { notifyBoth } from './support/notify.js';
import { emitProposalCreated } from './support/proposalEvents.js';
import { runProposalStage } from './support/proposalStage.js';
import type { TermsBody } from './support/versionWriter.js';
import { toTermsInput, writeVersion } from './support/versionWriter.js';

/** The contracts `ProposalCreate` body. */
export interface ProposeInput {
  expected_version: number;
  terms: TermsBody;
}

/**
 * Propose (T2, `expected_version: 0` from `open`) or counter (T3 from `negotiating`, T4 from
 * `provisional`; FR-018 to FR-020, FR-022). Order: guards (T046); 409 `awaiting_guidance` in
 * `needs_guidance`; 409 `stale_version` with `current_version_no`; the guard stage (`proposalStage.ts`: shape,
 * hard limits, currency, unchanged terms, price movement, text; 422); the version
 * limit (T5: the attempt to create version `max_versions + 1` expires the negotiation, committed,
 * then 409 `version_limit_reached`); quantity (422 `quantity_unavailable`); then the new version,
 * which supersedes the previous one and clears its endorsements and approvals.
 * `proposal.created` goes to both with `your_turn` for the other side.
 */
export function propose(
  uow: UnitOfWork,
  actor: Actor,
  negotiationId: string,
  input: ProposeInput,
  guards: ProposalGuardSettings,
  ctx: UseCaseContext,
): NegotiationView | DomainError {
  if (!actor.scopes.includes('negotiate')) {
    return insufficientScope('This operation requires the negotiate scope');
  }
  const memberId = memberIdOf(actor);
  const op = 'propose' as const;
  const guarded = guardParticipantOp(uow, actor, negotiationId, op, ctx);
  if (guarded instanceof Error) return guarded;
  let n = guarded;
  if (n.status === 'needs_guidance') {
    return awaitingGuidance('Waiting for an owner to answer a guidance question');
  }
  const stale = checkExpectedVersion(input.expected_version, n.currentVersionNo);
  if (stale) return stale;

  const listing = uow.listings.getById(n.listingId);
  if (!listing) throw new Error(`listing ${n.listingId} of negotiation ${n.id} is missing`);
  const terms = toTermsInput(input.terms);
  // Shape, the proposer's own hard limits (FR-013), currency, unchanged terms, price movement and
  // text, all refused before the version limit or any write.
  const refused = runProposalStage(
    uow,
    actor,
    { negotiation: n, listing, terms, checkAvailability: false },
    guards,
    ctx,
  );
  if (refused) return refused;

  const first = n.currentVersionNo === 0;
  const t = transition({
    status: n.status,
    op: first ? 'propose' : 'counter',
    ctx: { firstProposal: first, atVersionLimit: n.currentVersionNo >= n.maxVersions },
  });
  if (!t.ok) return err(t.code, undefined, { status: t.status });

  if (t.row === 'T5') {
    const expired = uow.negotiations.updateState(n.id, {
      status: t.to,
      outcomeReason: 'version_limit',
      endedAt: ctx.now,
      updatedAt: ctx.now,
    });
    notifyBoth(
      uow,
      expired,
      { kind: 'negotiation.expired', service: { outcome_reason: 'version_limit' } },
      ctx,
    );
    audit(uow, ctx, {
      actor,
      action: 'negotiation.expire_version_limit',
      subjectKind: 'negotiation',
      subjectId: n.id,
      negotiationId: n.id,
      visibility: t.auditVisibility,
      detail: { transition: t.row, max_versions: n.maxVersions, from: n.status, to: t.to },
    });
    return versionLimitReached(
      `The negotiation reached its limit of ${n.maxVersions} versions and has expired`,
    );
  }

  const written = writeVersion(uow, actor, n, listing, terms, t.to, ctx);
  if (written instanceof Error) return written;
  n = written.negotiation;
  emitProposalCreated(uow, n, written.version, memberId, ctx);
  audit(uow, ctx, {
    actor,
    action: first ? 'proposal.propose' : 'proposal.counter',
    subjectKind: 'proposal_version',
    subjectId: written.version.id,
    negotiationId: n.id,
    visibility: t.auditVisibility,
    detail: {
      transition: t.row,
      version_no: written.version.versionNo,
      supersedes_version_no: written.previous?.versionNo ?? null,
    },
  });
  return toNegotiationView(uow, n, memberId, ctx.now);
}
