import type { Deal } from '../model/negotiation.js';

export type NewDeal = Omit<Deal, 'communityId'>;

export interface DealRepository {
  insert(deal: NewDeal): Deal;
  getByNegotiation(negotiationId: string): Deal | null;
  /** Deals where the member is seller or buyer, newest first. */
  listForMember(memberId: string): Deal[];
  /** Current `contact_after_deal` of each member (FR-029a), read live; null when unset. */
  getContacts(memberIds: string[]): Record<string, string | null>;
}
