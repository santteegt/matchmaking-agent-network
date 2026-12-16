import type { EpochMs } from './money.js';

export type Scope = 'read' | 'listings:write' | 'negotiate' | 'decide' | 'admin';
export type CredentialKind = 'agent' | 'web_session';

export interface Credential {
  id: string;
  communityId: string;
  memberId: string;
  kind: CredentialKind;
  label: string | null;
  tokenHash: string;
  tokenPrefix: string;
  scopes: Scope[];
  expiresAt: EpochMs | null;
  revokedAt: EpochMs | null;
  disabledAt: EpochMs | null;
  disabledByMemberId: string | null;
  disabledReason: string | null;
  lastCheckinAt: EpochMs | null;
  previousCheckinAt: EpochMs | null;
  createdAt: EpochMs;
}
