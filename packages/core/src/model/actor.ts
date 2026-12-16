import type { MemberRole } from './member.js';
import type { Scope } from './credential.js';

export type ActorKind = 'agent' | 'web' | 'admin' | 'system';

/** Who is performing an operation; built by the adapter from the authenticated credential. */
export interface Actor {
  kind: ActorKind;
  /** Null only for `system` (maintenance). */
  memberId: string | null;
  /** Null only for `system`. */
  credentialId: string | null;
  scopes: Scope[];
  /** Null only for `system`. */
  role: MemberRole | null;
  communityId: string;
}
