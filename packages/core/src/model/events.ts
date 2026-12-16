import type { EpochMs } from './money.js';

/** The 18 inbox event kinds (FR-030). */
export const INBOX_EVENT_KINDS = [
  'negotiation.opened',
  'proposal.created',
  'message.posted',
  'question.asked',
  'endorsement.recorded',
  'decision.requested',
  'decision.recorded',
  'guidance.requested',
  'guidance.pending',
  'guidance.answered',
  'deal.approved',
  'negotiation.no_deal',
  'negotiation.expired',
  'version.expired',
  'negotiation.paused',
  'negotiation.resumed',
  'negotiation.closed',
  'listing.sold_out',
] as const;
export type InboxEventKind = (typeof INBOX_EVENT_KINDS)[number];

export type InboxAction = 'your_turn' | 'ask_owner_decision' | 'ask_owner_guidance';

/** `{ service, untrusted }`: service-authored validated fields, and member-authored text (FR-035). */
export interface InboxEventPayload {
  service: Record<string, unknown>;
  untrusted?: Record<string, string>;
}

export interface InboxEvent {
  id: string;
  communityId: string;
  memberId: string;
  seq: number;
  kind: InboxEventKind;
  negotiationId: string | null;
  listingId: string | null;
  versionNo: number | null;
  action: InboxAction | null;
  payload: InboxEventPayload;
  createdAt: EpochMs;
  firstDeliveredAt: EpochMs | null;
  receivedAt: EpochMs | null;
  ownerNotifiedAt: EpochMs | null;
  decidedAt: EpochMs | null;
  requeueOf: string | null;
}

/** An event to append; `seq` is allocated by the inbox port (`allocateSeq`); `id` and `createdAt` come from the caller's IdGenerator and Clock. */
export interface NewInboxEvent {
  id: string;
  createdAt: EpochMs;
  memberId: string;
  kind: InboxEventKind;
  negotiationId?: string | null;
  listingId?: string | null;
  versionNo?: number | null;
  action?: InboxAction | null;
  payload: InboxEventPayload;
  requeueOf?: string | null;
}

export type AuditActorKind = 'agent' | 'web' | 'admin' | 'system';
/**
 * participants: both participants and admins. owner: the acting side only (admins see it only for
 * negotiations they do not take part in). admin: admins only.
 */
export type AuditVisibility = 'participants' | 'owner' | 'admin';

export interface AuditEntry {
  id: string;
  communityId: string;
  at: EpochMs;
  actorKind: AuditActorKind;
  actorMemberId: string | null;
  actorCredentialId: string | null;
  action: string;
  subjectKind: string;
  subjectId: string;
  negotiationId: string | null;
  visibility: AuditVisibility;
  /** Service-authored fields only: never tokens, policy or limit values, or member text. */
  detail: Record<string, unknown>;
  /** Member- or admin-authored text relevant to the entry; returned only inside `untrusted`. */
  untrusted: Record<string, string> | null;
  requestId: string | null;
}

/** An audit entry to append; `id` and `at` come from the caller's IdGenerator and Clock; `communityId` is added by the repository. */
export type NewAuditEntry = Omit<AuditEntry, 'communityId'>;
