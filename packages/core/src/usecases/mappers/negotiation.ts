import type { InboxAction } from '../../model/events.js';
import type {
  Message,
  MessageKind,
  Negotiation,
  NegotiationStatus,
  OutcomeReason,
  ProposalStatus,
  ProposalVersion,
} from '../../model/negotiation.js';
import type { UnitOfWork } from '../../ports/repository.js';
import { awaitingAction } from '../../rules/awaiting.js';
import { effectiveStatus, effectiveVersionStatus } from '../../rules/expiry.js';
import { handleOf, iso } from '../support/context.js';

/** The contracts `ProposalVersion` shape. */
export interface ProposalVersionView {
  version_no: number;
  status: ProposalStatus;
  author_handle: string;
  price: { amount: string; currency: string };
  quantity: number | null;
  expires_at: string;
  terms_hash: string;
  created_at: string;
  endorsed_by: string[];
  approved_by: string[];
  untrusted: { author_handle: string; scope: string | null; delivery: string; conditions: string };
}

/** The contracts `Message` shape. */
export interface MessageView {
  id: string;
  kind: MessageKind;
  created_at: string;
  untrusted: { author_handle: string; body: string };
}

/** The contracts `NegotiationSummary` shape. */
export interface NegotiationSummaryView {
  id: string;
  listing_id: string;
  status: NegotiationStatus;
  your_role: 'listing_owner' | 'counterparty';
  counterparty_handle: string;
  current_version_no: number;
  deadline_at: string;
  action: InboxAction | null;
}

/** The contracts `Negotiation` shape: the participant view (FR-016). */
export interface NegotiationView extends NegotiationSummaryView {
  max_versions: number;
  outcome_reason: OutcomeReason | null;
  versions: ProposalVersionView[];
  messages: MessageView[];
  guidance: {
    requested_at: string;
    untrusted: { author_handle: string; question: string };
  } | null;
  deal_id: string | null;
  untrusted?: { author_handle: string; outcome_note: string };
}

/** A small per-call cache so a view does not look the same member up repeatedly. */
function handles(uow: UnitOfWork): (memberId: string) => string {
  const cache = new Map<string, string>();
  return (memberId) => {
    let handle = cache.get(memberId);
    if (handle === undefined) {
      handle = handleOf(uow, memberId);
      cache.set(memberId, handle);
    }
    return handle;
  };
}

export function toMessageView(message: Message, authorHandle: string): MessageView {
  return {
    id: message.id,
    kind: message.kind,
    created_at: iso(message.createdAt),
    untrusted: { author_handle: authorHandle, body: message.body },
  };
}

function versionView(
  uow: UnitOfWork,
  v: ProposalVersion,
  handle: (memberId: string) => string,
  now: number,
): ProposalVersionView {
  const author = handle(v.authorMemberId);
  const status = effectiveVersionStatus(v, now);
  // An expired version's endorsements and approvals no longer count; T16 clears them on the next
  // mutation, and a read shows them cleared already (review D10).
  const live = status !== 'expired';
  return {
    version_no: v.versionNo,
    status,
    author_handle: author,
    price: { amount: v.priceAmount, currency: v.currency },
    quantity: v.quantity,
    expires_at: iso(v.expiresAt),
    terms_hash: v.termsHash,
    created_at: iso(v.createdAt),
    endorsed_by: live
      ? uow.negotiations.listActiveEndorsements(v.id).map((e) => handle(e.memberId))
      : [],
    approved_by: live
      ? uow.negotiations
          .listActiveDecisions(v.id)
          .filter((d) => d.kind === 'approve')
          .map((d) => handle(d.memberId))
      : [],
    untrusted: {
      author_handle: author,
      scope: v.scope,
      delivery: v.delivery,
      conditions: v.conditions,
    },
  };
}

/**
 * The summary a participant sees. Status is the effective status (reads never write, owner ruling
 * 2026-11-09) and `action` comes from `awaitingAction` on it.
 */
export function toNegotiationSummary(
  uow: UnitOfWork,
  n: Negotiation,
  viewerMemberId: string,
  now: number,
): NegotiationSummaryView {
  const current =
    n.currentVersionNo > 0 ? uow.negotiations.getVersion(n.id, n.currentVersionNo) : null;
  const effective = effectiveStatus(n, current, now);
  const approvedBy =
    current && effectiveVersionStatus(current, now) !== 'expired'
      ? uow.negotiations
          .listActiveDecisions(current.id)
          .filter((d) => d.kind === 'approve')
          .map((d) => d.memberId)
      : [];
  const isOwner = viewerMemberId === n.ownerMemberId;
  return {
    id: n.id,
    listing_id: n.listingId,
    status: effective.status,
    your_role: isOwner ? 'listing_owner' : 'counterparty',
    counterparty_handle: handleOf(uow, isOwner ? n.counterpartyMemberId : n.ownerMemberId),
    current_version_no: n.currentVersionNo,
    deadline_at: iso(n.deadlineAt),
    action: awaitingAction(
      { ...n, status: effective.status },
      current
        ? {
            authorMemberId: current.authorMemberId,
            approvedBy,
            rejected: current.status === 'rejected',
          }
        : null,
      viewerMemberId,
    ),
  };
}

/**
 * The participant view: versions newest first with `endorsed_by` and `approved_by` from uncleared
 * rows only, messages oldest first, text in `untrusted`, `guidance` for the requesting side only,
 * and never any policy, hard-limit refusal or `owner`-visibility audit entry.
 */
export function toNegotiationView(
  uow: UnitOfWork,
  n: Negotiation,
  viewerMemberId: string,
  now: number,
): NegotiationView {
  const handle = handles(uow);
  const summary = toNegotiationSummary(uow, n, viewerMemberId, now);
  const current =
    n.currentVersionNo > 0 ? uow.negotiations.getVersion(n.id, n.currentVersionNo) : null;
  const effective = effectiveStatus(n, current, now);
  const deal = uow.deals.getByNegotiation(n.id);

  const view: NegotiationView = {
    ...summary,
    max_versions: n.maxVersions,
    outcome_reason: effective.outcomeReason,
    versions: uow.negotiations.listVersions(n.id).map((v) => versionView(uow, v, handle, now)),
    messages: uow.negotiations
      .listMessages(n.id)
      .map((m) => toMessageView(m, handle(m.authorMemberId))),
    guidance:
      n.guidanceRequestedBy === viewerMemberId &&
      n.guidanceQuestion !== null &&
      n.guidanceRequestedAt !== null
        ? {
            requested_at: iso(n.guidanceRequestedAt),
            untrusted: {
              author_handle: handle(n.guidanceRequestedBy),
              question: n.guidanceQuestion,
            },
          }
        : null,
    deal_id: deal?.id ?? null,
  };
  if (n.outcomeNote !== null) {
    const author = uow.negotiations.findOutcomeAuthor(n.id);
    view.untrusted = {
      author_handle: author ? handle(author) : summary.counterparty_handle,
      outcome_note: n.outcomeNote,
    };
  }
  return view;
}
