import type { Actor } from '../model/actor.js';
import type { UnitOfWork } from '../ports/repository.js';
import type { DealView } from './mappers/deal.js';
import { toDealView } from './mappers/deal.js';
import type { InboxEventView } from './mappers/inbox.js';
import { toInboxEventView } from './mappers/inbox.js';
import type { ListingView } from './mappers/listing.js';
import { toListingView } from './mappers/listing.js';
import type { NegotiationView } from './mappers/negotiation.js';
import { toNegotiationView } from './mappers/negotiation.js';
import type { PolicyView } from './policy.js';
import { toPolicyView } from './policy.js';
import type { UseCaseContext } from './support/context.js';
import { audit, handleOf, iso, memberIdOf } from './support/context.js';

export const MEMBER_EXPORT_FORMAT = 'a2a-ccn.member-export';
export const MEMBER_EXPORT_FORMAT_VERSION = 1;

/** The contracts `MemberExport` shape. */
export interface MemberExportView {
  format: typeof MEMBER_EXPORT_FORMAT;
  format_version: typeof MEMBER_EXPORT_FORMAT_VERSION;
  exported_at: string;
  community_id: string;
  member: { handle: string; admission_source: string; contact_after_deal: string | null };
  listings: Array<ListingView & { policy: PolicyView | null }>;
  negotiations: NegotiationView[];
  deals: DealView[];
  inbox_events: InboxEventView[];
}

/**
 * Member self-export (FR-043; research R12; tasks T097): one consistent snapshot of the member's
 * own listings with their own policies, the negotiations they took part in (participant view, so
 * counterparties appear by handle and their text inside `untrusted`), their deals (counterparty
 * contact under the FR-029a rule) and their inbox events. Nothing of another member beyond what
 * the participant view already shows: no other policy, identity or contact. Audited as
 * `member.export` (visibility `owner`); the audit row is the only write, so the caller runs this in
 * a transaction that may write.
 */
export function exportMember(
  uow: UnitOfWork,
  actor: Actor,
  communityId: string,
  ctx: UseCaseContext,
): MemberExportView {
  const memberId = memberIdOf(actor);
  const member = uow.auth.findMemberById(memberId);
  if (!member) throw new Error(`member ${memberId} is missing`);
  const handle = handleOf(uow, memberId);

  const policies = new Map(uow.export.listPoliciesByMember(memberId).map((p) => [p.listingId, p]));
  const listings = uow.export.listListingsByOwner(memberId).map((listing) => {
    const policy = policies.get(listing.id);
    return { ...toListingView(listing, handle), policy: policy ? toPolicyView(policy) : null };
  });
  const negotiations = uow.negotiations
    .listForMember(memberId)
    .map((n) => toNegotiationView(uow, n, memberId, ctx.now));
  const deals = uow.deals.listForMember(memberId).map((d) => toDealView(uow, d, memberId));
  const inboxEvents = uow.export.listInboxEvents(memberId).map(toInboxEventView);

  audit(uow, ctx, {
    actor,
    action: 'member.export',
    subjectKind: 'member',
    subjectId: memberId,
    visibility: 'owner',
    detail: {
      listings: listings.length,
      negotiations: negotiations.length,
      deals: deals.length,
      inbox_events: inboxEvents.length,
    },
  });

  return {
    format: MEMBER_EXPORT_FORMAT,
    format_version: MEMBER_EXPORT_FORMAT_VERSION,
    exported_at: iso(ctx.now),
    community_id: communityId,
    member: {
      handle,
      admission_source: member.admissionSource,
      contact_after_deal: member.contactAfterDeal,
    },
    listings,
    negotiations,
    deals,
    inbox_events: inboxEvents,
  };
}
