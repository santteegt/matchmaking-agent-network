import type { Credential } from '../model/credential.js';
import type { EpochMs } from '../model/money.js';
import type { Invite, Member, MemberRole } from '../model/member.js';
import type { UnitOfWork } from './repository.js';

/**
 * Identity ports (tasks T068): invites, members, credentials, launch `jti`s and magic links. Like
 * every repository, an implementation is bound to one community and one transaction (FR-041), so a
 * record of another community is simply not found. Methods are synchronous (better-sqlite3).
 */

/** An invite to insert; `communityId` is added by the repository. */
export type NewInvite = Omit<Invite, 'communityId'>;

/** An invite with the handle of the member who redeemed it (admin list, `GET /v1/admin/invites`). */
export interface InviteWithRedeemer extends Invite {
  redeemedByHandle: string | null;
}

export interface InviteRepository {
  insert(invite: NewInvite): Invite;
  findByCodeHash(codeHash: string): Invite | null;
  /**
   * Sets `redeemed_at` and `redeemed_by_member_id` only while the invite is still unredeemed and
   * unrevoked; returns whether the row changed.
   */
  markRedeemed(inviteId: string, memberId: string, at: EpochMs): boolean;
  /** Sets `revoked_at` on an unredeemed, unrevoked invite; returns whether the row changed. */
  revoke(inviteId: string, at: EpochMs): boolean;
  /** Newest first. */
  list(): InviteWithRedeemer[];
}

/** A member to insert; `communityId` and `inboxSeq` (0) are set by the repository. */
export type NewMember = Omit<Member, 'communityId' | 'inboxSeq'>;

export interface PortalIdentity {
  issuer: string;
  subject: string;
  userId: string | null;
  profileId: string | null;
  displayName: string | null;
  /** The `handle` claim; prefills the handle chooser only (owner decision 2026-11-09). */
  handle: string | null;
}

export interface InviteAttachment {
  inviteId: string;
  discordHandle: string;
  maxCredentials: number;
  /** Set only when the member has no email yet. */
  email: string | null;
}

export interface MemberRepository {
  insert(member: NewMember): Member;
  findById(memberId: string): Member | null;
  findByPortal(issuer: string, subject: string): Member | null;
  /** Case-insensitive: pass the lower-cased address. */
  findByEmail(emailLower: string): Member | null;
  findByHandle(handle: string): Member | null;
  /** True when any member holds the admin role (guards `createFirstAdmin`). */
  hasAdmin(): boolean;
  /** Sets the handle and `status = active`. The unique index backs up the caller's check. */
  setHandle(memberId: string, handle: string, at: EpochMs): void;
  setRole(memberId: string, role: MemberRole, at: EpochMs): void;
  /** Writes every `portal_*` column of the member (attach, or refresh at a later launch). */
  attachPortalIdentity(memberId: string, portal: PortalIdentity, at: EpochMs): void;
  /** Clears every `portal_*` column (the pending Portal member merged into an invite member). */
  detachPortalIdentity(memberId: string, at: EpochMs): void;
  /** Attaches an invite (Discord handle, credential limit, invite id, email when none) to a member. */
  attachInvite(memberId: string, invite: InviteAttachment, at: EpochMs): void;
  /** `null` clears the contact after deal (FR-029a). */
  setContact(memberId: string, contact: string | null, at: EpochMs): void;
  setEmailVerified(memberId: string, at: EpochMs): void;
}

/** A credential to insert; `communityId` is added by the repository. */
export type NewCredential = Omit<Credential, 'communityId'>;

export interface CredentialRepository {
  insert(credential: NewCredential): Credential;
  findById(credentialId: string): Credential | null;
  /** Credentials of `kind = agent` with `revoked_at IS NULL` (the `max_credentials` guard, FR-005). */
  countActiveAgents(memberId: string): number;
  /** Agent credentials of the member, newest first, revoked ones included. */
  listAgentsForMember(memberId: string): Credential[];
  /** Sets `revoked_at` on a credential that is not yet revoked; returns whether the row changed. */
  revoke(credentialId: string, at: EpochMs): boolean;
  /** Revokes every unrevoked `web_session` credential of the member (merge of a pending member). */
  revokeSessionsOf(memberId: string, at: EpochMs): void;
}

export interface LaunchJtiRepository {
  /**
   * Inserts `(issuer, jti)`. A primary-key conflict means the launch token was already used: the
   * method returns `false` and writes nothing (research R5, FR-002a).
   */
  insert(row: { issuer: string; jti: string; expiresAt: EpochMs; createdAt: EpochMs }): boolean;
}

export type MagicLinkPurpose = 'verify_email' | 'sign_in';

export interface MagicLinkToken {
  communityId: string;
  /** SHA-256 hex of the token; the token itself is never stored. */
  tokenHash: string;
  memberId: string;
  purpose: MagicLinkPurpose;
  expiresAt: EpochMs;
  usedAt: EpochMs | null;
  createdAt: EpochMs;
}

export interface MagicLinkRepository {
  insert(token: Omit<MagicLinkToken, 'communityId' | 'usedAt'>): MagicLinkToken;
  findByHash(tokenHash: string): MagicLinkToken | null;
  /** Sets `used_at` while it is null; returns whether the row changed (single use). */
  markUsed(tokenHash: string, at: EpochMs): boolean;
}

/** Everything the identity use cases read and write; `UnitOfWork` extends this. */
export interface IdentityPorts {
  invites: InviteRepository;
  members: MemberRepository;
  credentials: CredentialRepository;
  launchJtis: LaunchJtiRepository;
  magicLinks: MagicLinkRepository;
}

/**
 * A unit of work that carries the identity ports. Identical to `UnitOfWork` once `IdentityPorts` is
 * part of it; identity use cases are typed against this so they compile in either state.
 */
export type IdentityUnitOfWork = UnitOfWork & IdentityPorts;
