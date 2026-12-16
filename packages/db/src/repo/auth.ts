import { and, eq } from 'drizzle-orm';
import type { AuthRepository, Credential, Member } from '@mm/core';
import { credentials, members } from '../schema.js';
import type { Tx } from '../transaction.js';

/** Credential and member lookup, always inside one community (FR-041). */
export function createAuthRepository(tx: Tx, communityId: string): AuthRepository {
  return {
    findCredentialByTokenHash(tokenHash: string): Credential | null {
      return (
        tx
          .select()
          .from(credentials)
          .where(
            and(eq(credentials.communityId, communityId), eq(credentials.tokenHash, tokenHash)),
          )
          .get() ?? null
      );
    },

    findCredentialById(credentialId: string): Credential | null {
      return (
        tx
          .select()
          .from(credentials)
          .where(and(eq(credentials.communityId, communityId), eq(credentials.id, credentialId)))
          .get() ?? null
      );
    },

    findMemberById(memberId: string): Member | null {
      return (
        tx
          .select()
          .from(members)
          .where(and(eq(members.communityId, communityId), eq(members.id, memberId)))
          .get() ?? null
      );
    },

    findMemberByHandle(handle: string): Member | null {
      return (
        tx
          .select()
          .from(members)
          .where(and(eq(members.communityId, communityId), eq(members.handle, handle)))
          .get() ?? null
      );
    },

    touchCheckin(credentialId: string, now: number): number | null {
      const where = and(eq(credentials.communityId, communityId), eq(credentials.id, credentialId));
      const before = tx
        .select({ last: credentials.lastCheckinAt })
        .from(credentials)
        .where(where)
        .get();
      if (!before) throw new Error(`auth: unknown credential ${credentialId}`);
      tx.update(credentials)
        .set({ previousCheckinAt: before.last, lastCheckinAt: now })
        .where(where)
        .run();
      return before.last;
    },
  };
}
