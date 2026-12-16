import type { Deal } from '../../model/negotiation.js';
import type { UnitOfWork } from '../../ports/repository.js';
import { iso } from '../support/context.js';

export type ContactStatus = 'revealed' | 'missing_on_one_or_both_sides';

/** The contracts `Deal` shape for one of the two parties. */
export interface DealView {
  id: string;
  negotiation_id: string;
  listing_id: string;
  version_no: number;
  seller_handle: string;
  buyer_handle: string;
  price: { amount: string; currency: string };
  quantity: number | null;
  terms_hash: string;
  link_url: string | null;
  seller_decided_at: string;
  buyer_decided_at: string;
  approved_at: string;
  contact_status: ContactStatus;
  untrusted: {
    author_handle: string;
    counterparty_contact: string | null;
    scope: string | null;
    delivery?: string;
    conditions?: string;
  };
}

/**
 * FR-029a: the counterparty's contact is revealed only when both members currently have one set,
 * read live from both members (never from the event or the deal row).
 */
export function contactFor(
  uow: UnitOfWork,
  deal: Pick<Deal, 'sellerMemberId' | 'buyerMemberId'>,
  viewerMemberId: string,
): { status: ContactStatus; counterpartyContact: string | null } {
  const contacts = uow.deals.getContacts([deal.sellerMemberId, deal.buyerMemberId]);
  const seller = contacts[deal.sellerMemberId] ?? null;
  const buyer = contacts[deal.buyerMemberId] ?? null;
  if (!seller || !buyer)
    return { status: 'missing_on_one_or_both_sides', counterpartyContact: null };
  return {
    status: 'revealed',
    counterpartyContact: viewerMemberId === deal.sellerMemberId ? buyer : seller,
  };
}

/** The deal as one party sees it; terms text comes from the approved version, inside `untrusted`. */
export function toDealView(uow: UnitOfWork, deal: Deal, viewerMemberId: string): DealView {
  const contact = contactFor(uow, deal, viewerMemberId);
  const version = uow.negotiations.getVersion(deal.negotiationId, deal.versionNo);
  const counterpartyHandle =
    viewerMemberId === deal.sellerMemberId ? deal.buyerHandle : deal.sellerHandle;
  return {
    id: deal.id,
    negotiation_id: deal.negotiationId,
    listing_id: deal.listingId,
    version_no: deal.versionNo,
    seller_handle: deal.sellerHandle,
    buyer_handle: deal.buyerHandle,
    price: { amount: deal.priceAmount, currency: deal.currency },
    quantity: deal.quantity,
    terms_hash: deal.termsHash,
    link_url: deal.linkUrl,
    seller_decided_at: iso(deal.sellerDecidedAt),
    buyer_decided_at: iso(deal.buyerDecidedAt),
    approved_at: iso(deal.approvedAt),
    contact_status: contact.status,
    untrusted: {
      author_handle: counterpartyHandle,
      counterparty_contact: contact.counterpartyContact,
      scope: version?.scope ?? null,
      ...(version ? { delivery: version.delivery, conditions: version.conditions } : {}),
    },
  };
}
