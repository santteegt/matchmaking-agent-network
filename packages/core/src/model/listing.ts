import type { Amount, Currency, EpochMs } from './money.js';

export type ListingSide = 'offer' | 'want';
export type ListingKind = 'product' | 'service';
export type ListingStatus = 'active' | 'paused' | 'sold_out' | 'withdrawn';

export interface Listing {
  id: string;
  communityId: string;
  ownerMemberId: string;
  side: ListingSide;
  kind: ListingKind;
  title: string;
  description: string;
  tags: string[];
  priceAmount: Amount | null;
  currency: Currency | null;
  priceNote: string | null;
  /** null = unlimited */
  availabilityRemaining: number | null;
  status: ListingStatus;
  linkUrl: string | null;
  /** Reserved for proxy posting; always null in v0.1 (FR-015). */
  onBehalfOf: null;
  createdByCredentialId: string;
  createdAt: EpochMs;
  updatedAt: EpochMs;
}
