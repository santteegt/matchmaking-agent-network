import type { Policy } from '../model/policy.js';

export type NewPolicy = Omit<Policy, 'communityId'>;

/** Private policies, unique per (listing, member); read only by their owner (FR-012). */
export interface PolicyRepository {
  getByListingAndMember(listingId: string, memberId: string): Policy | null;
  /** Inserts, or replaces the hard limits, soft preferences and `updated_at` of the existing row. */
  upsert(policy: NewPolicy): Policy;
}
