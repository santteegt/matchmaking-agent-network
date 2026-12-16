import type { EpochMs } from './money.js';

export type MemberStatus = 'pending_handle' | 'active';
export type MemberRole = 'member' | 'admin';
export type AdmissionSource = 'portal' | 'invite';

export interface Member {
  id: string;
  communityId: string;
  /** Null only while status is `pending_handle`. */
  handle: string | null;
  status: MemberStatus;
  role: MemberRole;
  admissionSource: AdmissionSource;
  portalIssuer: string | null;
  portalSubject: string | null;
  portalUserId: string | null;
  portalProfileId: string | null;
  portalDisplayName: string | null;
  portalHandle: string | null;
  discordHandle: string | null;
  email: string | null;
  emailVerifiedAt: EpochMs | null;
  contactAfterDeal: string | null;
  maxCredentials: number;
  /** Last allocated inbox sequence (research R4). */
  inboxSeq: number;
  inviteId: string | null;
  createdAt: EpochMs;
  updatedAt: EpochMs;
}

export interface Invite {
  id: string;
  communityId: string;
  codeHash: string;
  codePrefix: string;
  discordHandle: string;
  expiresAt: EpochMs;
  maxCredentials: number;
  createdByMemberId: string;
  redeemedAt: EpochMs | null;
  redeemedByMemberId: string | null;
  revokedAt: EpochMs | null;
  createdAt: EpochMs;
}
