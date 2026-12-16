import type { Amount, Currency, EpochMs } from './money.js';

export type HardLimitKey = 'min_amount' | 'max_amount' | 'max_quantity' | 'currency';

export interface HardLimits {
  minAmount?: Amount;
  maxAmount?: Amount;
  maxQuantity?: number;
  currency?: Currency;
}

/** Private policy of one member on one listing (unique per listing and member); readable by its owner only (FR-012). */
export interface Policy {
  id: string;
  communityId: string;
  listingId: string;
  memberId: string;
  hardLimits: HardLimits;
  softPreferences: string | null;
  createdAt: EpochMs;
  updatedAt: EpochMs;
}
