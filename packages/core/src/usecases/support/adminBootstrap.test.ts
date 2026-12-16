import { describe, expect, it } from 'vitest';
import type { Member } from '../../model/member.js';
import type { NewAuditEntry } from '../../model/events.js';
import type { IdentityUnitOfWork } from '../../ports/identity.js';
import { applyAdminBootstrap, isBootstrapAdmin } from './adminBootstrap.js';
import type { WriterDeps } from './deps.js';

function member(over: Partial<Member> = {}): Member {
  return {
    id: 'm1',
    communityId: 'raidguild',
    handle: 'moonfox',
    status: 'active',
    role: 'member',
    admissionSource: 'invite',
    portalIssuer: null,
    portalSubject: null,
    portalUserId: null,
    portalProfileId: null,
    portalDisplayName: null,
    portalHandle: null,
    discordHandle: null,
    email: null,
    emailVerifiedAt: null,
    contactAfterDeal: null,
    maxCredentials: 3,
    inboxSeq: 0,
    inviteId: null,
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

function fixture() {
  const roles: Array<[string, string]> = [];
  const audit: NewAuditEntry[] = [];
  const uow = {
    members: { setRole: (id: string, role: string) => roles.push([id, role]) },
    audit: { append: (e: NewAuditEntry) => audit.push(e) },
  } as unknown as IdentityUnitOfWork;
  let n = 0;
  const deps: WriterDeps = {
    clock: { now: () => 5_000 },
    ids: { ulid: () => `id${(n += 1)}`, randomToken: () => 't' },
  };
  return { uow, roles, audit, deps };
}

const config = { adminPortalSubjects: ['user:13'], adminEmails: ['boss@example.test'] };

describe('applyAdminBootstrap (owner decision 7)', () => {
  it('grants admin to a listed Portal subject and audits it once with a system actor', () => {
    const f = fixture();
    const result = applyAdminBootstrap(f.uow, member({ portalSubject: 'user:13' }), config, f.deps);
    expect(result.role).toBe('admin');
    expect(f.roles).toEqual([['m1', 'admin']]);
    expect(f.audit).toHaveLength(1);
    expect(f.audit[0]).toMatchObject({
      action: 'member.role_granted_bootstrap',
      actorKind: 'system',
      actorMemberId: null,
      actorCredentialId: null,
      subjectId: 'm1',
      visibility: 'admin',
      detail: { via: 'portal_subject' },
    });
  });

  it('grants admin to a listed, verified e-mail, compared case-insensitively', () => {
    const f = fixture();
    const result = applyAdminBootstrap(
      f.uow,
      member({ email: 'Boss@Example.TEST', emailVerifiedAt: 4_000 }),
      config,
      f.deps,
    );
    expect(result.role).toBe('admin');
    expect(f.audit[0]?.detail).toMatchObject({ via: 'email' });
  });

  it('ignores a listed e-mail that is not verified yet (review S1: the address was only typed at /join)', () => {
    const f = fixture();
    const unverified = member({ email: 'boss@example.test', emailVerifiedAt: null });
    expect(isBootstrapAdmin(unverified, config)).toBe(false);
    expect(applyAdminBootstrap(f.uow, unverified, config, f.deps).role).toBe('member');
    expect(f.roles).toEqual([]);
    expect(f.audit).toEqual([]);
  });

  it('leaves unlisted members and members without identity values alone', () => {
    const f = fixture();
    for (const m of [
      member(),
      member({ portalSubject: 'user:14' }),
      member({ email: 'other@example.test', emailVerifiedAt: 4_000 }),
    ]) {
      expect(applyAdminBootstrap(f.uow, m, config, f.deps).role).toBe('member');
    }
    expect(f.roles).toEqual([]);
    expect(f.audit).toEqual([]);
  });

  it('never demotes and writes nothing for an admin, listed or not', () => {
    const f = fixture();
    expect(applyAdminBootstrap(f.uow, member({ role: 'admin' }), config, f.deps).role).toBe(
      'admin',
    );
    expect(
      applyAdminBootstrap(
        f.uow,
        member({ role: 'admin', portalSubject: 'user:13' }),
        config,
        f.deps,
      ).role,
    ).toBe('admin');
    // An empty list never demotes either.
    expect(
      applyAdminBootstrap(
        f.uow,
        member({ role: 'admin' }),
        { adminPortalSubjects: [], adminEmails: [] },
        f.deps,
      ).role,
    ).toBe('admin');
    expect(f.roles).toEqual([]);
    expect(f.audit).toEqual([]);
  });

  it('isBootstrapAdmin ignores null identity values', () => {
    expect(isBootstrapAdmin(member(), config)).toBe(false);
    expect(isBootstrapAdmin(member({ portalSubject: 'USER:13' }), config)).toBe(true);
  });
});
