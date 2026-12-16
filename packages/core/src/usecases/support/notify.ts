import type { InboxAction, InboxEvent, InboxEventKind } from '../../model/events.js';
import type { Negotiation } from '../../model/negotiation.js';
import type { UnitOfWork } from '../../ports/repository.js';
import type { UseCaseContext } from './context.js';
import { handleOf } from './context.js';
import { emitEvent } from './events.js';

export interface NotifySpec {
  kind: InboxEventKind;
  action?: InboxAction | null;
  versionNo?: number | null;
  /** Service-authored fields added to the standard ones. */
  service?: Record<string, unknown>;
  /** Member-authored text; must carry `author_handle` when given (research R9). */
  untrusted?: Record<string, string>;
}

/** The participant who is not `memberId`. */
export function otherParticipant(n: Negotiation, memberId: string): string {
  return memberId === n.ownerMemberId ? n.counterpartyMemberId : n.ownerMemberId;
}

/**
 * Appends one negotiation event for `memberId` with the standard service fields: `listing_id`,
 * `status` (the negotiation status after the operation) and `counterparty_handle` (the other
 * participant, from the recipient's side).
 */
export function notify(
  uow: UnitOfWork,
  n: Negotiation,
  memberId: string,
  spec: NotifySpec,
  ctx: UseCaseContext,
): InboxEvent {
  return emitEvent(
    uow,
    {
      memberId,
      kind: spec.kind,
      negotiationId: n.id,
      listingId: n.listingId,
      versionNo: spec.versionNo ?? null,
      action: spec.action ?? null,
      service: {
        listing_id: n.listingId,
        status: n.status,
        counterparty_handle: handleOf(uow, otherParticipant(n, memberId)),
        ...(spec.versionNo != null ? { version_no: spec.versionNo } : {}),
        ...(spec.service ?? {}),
      },
      ...(spec.untrusted ? { untrusted: spec.untrusted } : {}),
    },
    ctx.deps,
  );
}

/** The same event to both participants, listing owner first. */
export function notifyBoth(
  uow: UnitOfWork,
  n: Negotiation,
  spec: NotifySpec,
  ctx: UseCaseContext,
): InboxEvent[] {
  return [n.ownerMemberId, n.counterpartyMemberId].map((m) => notify(uow, n, m, spec, ctx));
}
