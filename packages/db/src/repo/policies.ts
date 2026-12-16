import { and, eq } from 'drizzle-orm';
import type { NewPolicy, Policy, PolicyRepository } from '@mm/core';
import { privatePolicies } from '../schema.js';
import type { Tx } from '../transaction.js';

type PolicyRow = typeof privatePolicies.$inferSelect;

export function toPolicy(row: PolicyRow): Policy {
  return {
    id: row.id,
    communityId: row.communityId,
    listingId: row.listingId,
    memberId: row.memberId,
    hardLimits: row.hardLimits,
    softPreferences: row.softPreferences,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Private policies (FR-012), one row per (listing, member), always inside one community. */
export function createPolicyRepository(tx: Tx, communityId: string): PolicyRepository {
  return {
    getByListingAndMember(listingId: string, memberId: string): Policy | null {
      const row = tx
        .select()
        .from(privatePolicies)
        .where(
          and(
            eq(privatePolicies.communityId, communityId),
            eq(privatePolicies.listingId, listingId),
            eq(privatePolicies.memberId, memberId),
          ),
        )
        .get();
      return row ? toPolicy(row) : null;
    },

    upsert(policy: NewPolicy): Policy {
      const row = tx
        .insert(privatePolicies)
        .values({
          id: policy.id,
          communityId,
          listingId: policy.listingId,
          memberId: policy.memberId,
          hardLimits: policy.hardLimits,
          softPreferences: policy.softPreferences,
          createdAt: policy.createdAt,
          updatedAt: policy.updatedAt,
        })
        .onConflictDoUpdate({
          target: [privatePolicies.listingId, privatePolicies.memberId],
          set: {
            hardLimits: policy.hardLimits,
            softPreferences: policy.softPreferences,
            updatedAt: policy.updatedAt,
          },
        })
        .returning()
        .get();
      return toPolicy(row);
    },
  };
}
