import type { Credential } from '../model/credential.js';
import type { Member } from '../model/member.js';

/**
 * Credential and member lookup. The repository is bound to one community (FR-041), so every method
 * filters by it: a token hash or member id from another community is simply not found.
 */
export interface AuthRepository {
  /** Looks a credential up by the SHA-256 hex of its bearer token or session cookie (research R7). */
  findCredentialByTokenHash(tokenHash: string): Credential | null;
  /**
   * The credential by id, read again inside a mutation's transaction so a revocation or a disable
   * committed after authentication still refuses the mutation (review D14).
   */
  findCredentialById(credentialId: string): Credential | null;
  findMemberById(memberId: string): Member | null;
  findMemberByHandle(handle: string): Member | null;
  /**
   * Records a check-in (FR-031): `previous_checkin_at` takes the old `last_checkin_at` and
   * `last_checkin_at` becomes `now`. Returns the old `last_checkin_at` (null on the first check-in).
   */
  touchCheckin(credentialId: string, now: number): number | null;
}
