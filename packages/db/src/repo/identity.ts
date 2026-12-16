import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Credential, Invite, Member } from '@mm/core';
// Relative until `@mm/core`'s index re-exports `identity.ts` (the registry wiring); same files.
import type {
  CredentialRepository,
  IdentityPorts,
  InviteRepository,
  InviteWithRedeemer,
  LaunchJtiRepository,
  MagicLinkRepository,
  MagicLinkToken,
  MemberRepository,
} from '@mm/core';
import { credentials, invites, launchJtis, magicLinkTokens, members } from '../schema.js';
import type { Tx } from '../transaction.js';

/**
 * The identity repositories (tasks T075): invites, members, credentials, launch `jti`s and magic
 * links. Every query filters by `communityId` (FR-041), emails are matched through `lower(email)`,
 * and every method runs in the caller's transaction `tx`. `createRepository` spreads the result
 * into the unit of work (`...createIdentityRepos(tx, communityId)`).
 */
export function createIdentityRepos(tx: Tx, communityId: string): IdentityPorts {
  const memberWhere = (memberId: string) =>
    and(eq(members.communityId, communityId), eq(members.id, memberId));

  const inviteRepo: InviteRepository = {
    insert(invite) {
      return tx
        .insert(invites)
        .values({ ...invite, communityId })
        .returning()
        .get() as Invite;
    },
    findByCodeHash(codeHash) {
      return (
        tx
          .select()
          .from(invites)
          .where(and(eq(invites.communityId, communityId), eq(invites.codeHash, codeHash)))
          .get() ?? null
      );
    },
    markRedeemed(inviteId, memberId, at) {
      const result = tx
        .update(invites)
        .set({ redeemedAt: at, redeemedByMemberId: memberId })
        .where(
          and(
            eq(invites.communityId, communityId),
            eq(invites.id, inviteId),
            isNull(invites.redeemedAt),
            isNull(invites.revokedAt),
          ),
        )
        .run();
      return result.changes > 0;
    },
    revoke(inviteId, at) {
      const result = tx
        .update(invites)
        .set({ revokedAt: at })
        .where(
          and(
            eq(invites.communityId, communityId),
            eq(invites.id, inviteId),
            isNull(invites.redeemedAt),
            isNull(invites.revokedAt),
          ),
        )
        .run();
      return result.changes > 0;
    },
    list(): InviteWithRedeemer[] {
      const rows = tx
        .select({ invite: invites, redeemedByHandle: members.handle })
        .from(invites)
        .leftJoin(members, eq(members.id, invites.redeemedByMemberId))
        .where(eq(invites.communityId, communityId))
        .orderBy(desc(invites.createdAt), desc(invites.id))
        .all();
      return rows.map((r) => ({ ...r.invite, redeemedByHandle: r.redeemedByHandle ?? null }));
    },
  };

  const memberRepo: MemberRepository = {
    insert(member) {
      return tx
        .insert(members)
        .values({ ...member, communityId, inboxSeq: 0 })
        .returning()
        .get() as Member;
    },
    findById(memberId) {
      return tx.select().from(members).where(memberWhere(memberId)).get() ?? null;
    },
    findByPortal(issuer, subject) {
      return (
        tx
          .select()
          .from(members)
          .where(
            and(
              eq(members.communityId, communityId),
              eq(members.portalIssuer, issuer),
              eq(members.portalSubject, subject),
            ),
          )
          .get() ?? null
      );
    },
    findByEmail(emailLower) {
      return (
        tx
          .select()
          .from(members)
          .where(
            and(eq(members.communityId, communityId), sql`lower(${members.email}) = ${emailLower}`),
          )
          .get() ?? null
      );
    },
    findByHandle(handle) {
      return (
        tx
          .select()
          .from(members)
          .where(and(eq(members.communityId, communityId), eq(members.handle, handle)))
          .get() ?? null
      );
    },
    hasAdmin() {
      return (
        tx
          .select({ id: members.id })
          .from(members)
          .where(and(eq(members.communityId, communityId), eq(members.role, 'admin')))
          .get() !== undefined
      );
    },
    setHandle(memberId, handle, at) {
      tx.update(members)
        .set({ handle, status: 'active', updatedAt: at })
        .where(memberWhere(memberId))
        .run();
    },
    setRole(memberId, role, at) {
      tx.update(members).set({ role, updatedAt: at }).where(memberWhere(memberId)).run();
    },
    attachPortalIdentity(memberId, portal, at) {
      tx.update(members)
        .set({
          portalIssuer: portal.issuer,
          portalSubject: portal.subject,
          portalUserId: portal.userId,
          portalProfileId: portal.profileId,
          portalDisplayName: portal.displayName,
          portalHandle: portal.handle,
          updatedAt: at,
        })
        .where(memberWhere(memberId))
        .run();
    },
    detachPortalIdentity(memberId, at) {
      tx.update(members)
        .set({
          portalIssuer: null,
          portalSubject: null,
          portalUserId: null,
          portalProfileId: null,
          portalDisplayName: null,
          portalHandle: null,
          updatedAt: at,
        })
        .where(memberWhere(memberId))
        .run();
    },
    attachInvite(memberId, invite, at) {
      tx.update(members)
        .set({
          inviteId: invite.inviteId,
          discordHandle: invite.discordHandle,
          maxCredentials: invite.maxCredentials,
          ...(invite.email !== null ? { email: invite.email } : {}),
          updatedAt: at,
        })
        .where(memberWhere(memberId))
        .run();
    },
    setContact(memberId, contact, at) {
      tx.update(members)
        .set({ contactAfterDeal: contact, updatedAt: at })
        .where(memberWhere(memberId))
        .run();
    },
    setEmailVerified(memberId, at) {
      tx.update(members)
        .set({ emailVerifiedAt: at, updatedAt: at })
        .where(memberWhere(memberId))
        .run();
    },
  };

  const credentialRepo: CredentialRepository = {
    insert(credential) {
      return tx
        .insert(credentials)
        .values({ ...credential, communityId })
        .returning()
        .get() as Credential;
    },
    findById(credentialId) {
      return (
        tx
          .select()
          .from(credentials)
          .where(and(eq(credentials.communityId, communityId), eq(credentials.id, credentialId)))
          .get() ?? null
      );
    },
    countActiveAgents(memberId) {
      const row = tx
        .select({ n: sql<number>`count(*)` })
        .from(credentials)
        .where(
          and(
            eq(credentials.communityId, communityId),
            eq(credentials.memberId, memberId),
            eq(credentials.kind, 'agent'),
            isNull(credentials.revokedAt),
          ),
        )
        .get();
      return Number(row?.n ?? 0);
    },
    listAgentsForMember(memberId) {
      return tx
        .select()
        .from(credentials)
        .where(
          and(
            eq(credentials.communityId, communityId),
            eq(credentials.memberId, memberId),
            eq(credentials.kind, 'agent'),
          ),
        )
        .orderBy(desc(credentials.createdAt), desc(credentials.id))
        .all();
    },
    revoke(credentialId, at) {
      const result = tx
        .update(credentials)
        .set({ revokedAt: at })
        .where(
          and(
            eq(credentials.communityId, communityId),
            eq(credentials.id, credentialId),
            isNull(credentials.revokedAt),
          ),
        )
        .run();
      return result.changes > 0;
    },
    revokeSessionsOf(memberId, at) {
      tx.update(credentials)
        .set({ revokedAt: at })
        .where(
          and(
            eq(credentials.communityId, communityId),
            eq(credentials.memberId, memberId),
            eq(credentials.kind, 'web_session'),
            isNull(credentials.revokedAt),
          ),
        )
        .run();
    },
  };

  const launchJtiRepo: LaunchJtiRepository = {
    insert(row) {
      const result = tx
        .insert(launchJtis)
        .values({ communityId, ...row })
        .onConflictDoNothing()
        .run();
      return result.changes > 0;
    },
  };

  const magicLinkRepo: MagicLinkRepository = {
    insert(token) {
      return tx
        .insert(magicLinkTokens)
        .values({ ...token, communityId })
        .returning()
        .get() as MagicLinkToken;
    },
    findByHash(tokenHash) {
      return (
        (tx
          .select()
          .from(magicLinkTokens)
          .where(
            and(
              eq(magicLinkTokens.communityId, communityId),
              eq(magicLinkTokens.tokenHash, tokenHash),
            ),
          )
          .get() as MagicLinkToken | undefined) ?? null
      );
    },
    markUsed(tokenHash, at) {
      const result = tx
        .update(magicLinkTokens)
        .set({ usedAt: at })
        .where(
          and(
            eq(magicLinkTokens.communityId, communityId),
            eq(magicLinkTokens.tokenHash, tokenHash),
            isNull(magicLinkTokens.usedAt),
          ),
        )
        .run();
      return result.changes > 0;
    },
  };

  return {
    invites: inviteRepo,
    members: memberRepo,
    credentials: credentialRepo,
    launchJtis: launchJtiRepo,
    magicLinks: magicLinkRepo,
  };
}
