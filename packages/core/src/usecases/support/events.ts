import type { InboxAction, InboxEvent, InboxEventKind } from '../../model/events.js';
import type { Negotiation } from '../../model/negotiation.js';
import type { UnitOfWork } from '../../ports/repository.js';
import type { WriterDeps } from './deps.js';
import { assertNoSecretOrPolicyKeys, assertUntrustedStrings } from './guards.js';

export interface EventSpec {
  memberId: string;
  kind: InboxEventKind;
  negotiationId?: string | null;
  listingId?: string | null;
  versionNo?: number | null;
  action?: InboxAction | null;
  /**
   * Service-authored, validated values: ids, states, prices, currencies, quantities, timestamps.
   * Never member-authored text, never policy or limit values (key guard).
   */
  service: Record<string, unknown>;
  /** Member-authored text, the only place it may appear in a payload (research R9, FR-035). */
  untrusted?: Record<string, string>;
}

/**
 * Appends one inbox event for `spec.memberId` through `uow.inbox.append`, which allocates
 * `seq = members.inbox_seq + 1` in the same unit of work (research R4), and stores
 * `payload = { service, untrusted }` (`untrusted` only when given). Returns the stored event.
 */
export function emitEvent(uow: UnitOfWork, spec: EventSpec, deps: WriterDeps): InboxEvent {
  assertNoSecretOrPolicyKeys(spec.service, 'event service payload');
  assertUntrustedStrings(spec.untrusted, 'event');

  const payload: InboxEvent['payload'] = { service: { ...spec.service } };
  if (spec.untrusted && Object.keys(spec.untrusted).length > 0) {
    payload.untrusted = { ...spec.untrusted };
  }
  return uow.inbox.append({
    id: deps.ids.ulid(),
    createdAt: deps.clock.now(),
    memberId: spec.memberId,
    kind: spec.kind,
    negotiationId: spec.negotiationId ?? null,
    listingId: spec.listingId ?? null,
    versionNo: spec.versionNo ?? null,
    action: spec.action ?? null,
    payload,
  });
}

/** Recipients relative to a negotiation; `other` and `actor` need `actorMemberId`. */
export type ParticipantRecipient = 'both' | 'owner' | 'counterparty' | 'other' | 'actor';

export type ParticipantEventSpec = Omit<EventSpec, 'memberId'> & {
  to: ParticipantRecipient;
  /** The member performing the operation; required for `other` and `actor`. */
  actorMemberId?: string | null;
};

export type ParticipantsOf = Pick<
  Negotiation,
  'id' | 'listingId' | 'ownerMemberId' | 'counterpartyMemberId'
>;

/** Resolves a recipient to member ids; `both` is the listing owner first, then the counterparty. */
export function resolveRecipients(
  negotiation: ParticipantsOf,
  to: ParticipantRecipient,
  actorMemberId?: string | null,
): string[] {
  const { ownerMemberId: owner, counterpartyMemberId: counterparty } = negotiation;
  switch (to) {
    case 'both':
      return [owner, counterparty];
    case 'owner':
      return [owner];
    case 'counterparty':
      return [counterparty];
    case 'actor':
    case 'other': {
      if (actorMemberId !== owner && actorMemberId !== counterparty) {
        throw new TypeError(
          `"${to}" needs the acting member to be a participant of the negotiation`,
        );
      }
      return to === 'actor' ? [actorMemberId] : [actorMemberId === owner ? counterparty : owner];
    }
  }
}

/**
 * Emits one event per resolved recipient with the same payload, defaulting `negotiationId` and
 * `listingId` from the negotiation. Returns the stored events in recipient order.
 */
export function emitToParticipants(
  uow: UnitOfWork,
  negotiation: ParticipantsOf,
  spec: ParticipantEventSpec,
  deps: WriterDeps,
): InboxEvent[] {
  const { to, actorMemberId, ...rest } = spec;
  return resolveRecipients(negotiation, to, actorMemberId).map((memberId) =>
    emitEvent(
      uow,
      {
        ...rest,
        memberId,
        negotiationId: rest.negotiationId ?? negotiation.id,
        listingId: rest.listingId ?? negotiation.listingId,
      },
      deps,
    ),
  );
}
