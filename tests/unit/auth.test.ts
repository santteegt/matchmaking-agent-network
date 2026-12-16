import { describe, expect, it } from 'vitest';
import { SKILL_VERSION } from '@mm/contracts';
import {
  authenticate,
  createAuthenticate,
  requireScope,
} from '../../apps/service/src/http/auth.js';
import type { RouteRegistrar } from '../../apps/service/src/http/routes/index.js';
import {
  T0,
  createHarness,
  seedAgent,
  seedCredential,
  seedMember,
} from './helpers/service-harness.js';

const probes: RouteRegistrar = (app) => {
  app.get('/probe/whoami', authenticate, requireScope('read'), (c) =>
    c.json({ actor: c.get('actor'), handle: c.get('member').handle }),
  );
  app.get('/probe/negotiate', authenticate, requireScope('negotiate'), (c) => c.json({ ok: true }));
  app.get('/probe/admin', authenticate, requireScope('admin'), (c) => c.json({ ok: true }));
  app.get('/probe/pending', createAuthenticate({ allowPendingHandle: true }), (c) =>
    c.json({ status: c.get('member').status }),
  );
};

const setup = () => createHarness({ routes: [probes] });

async function expectEnvelope(res: Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(res.headers.get('x-skill-version')).toBe(SKILL_VERSION);
  const body = (await res.json()) as { code: string; message: string; request_id: string };
  expect(body.code).toBe(code);
  expect(body.request_id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  expect(res.headers.get('x-request-id')).toBe(body.request_id);
  return body;
}

describe('[foundation] authentication (T038)', () => {
  it('resolves a bearer agent token and sets the actor', async () => {
    const h = setup();
    const { member, credential } = seedAgent(h, { handle: 'moonfox' });
    const res = await h.request('GET', '/probe/whoami', { token: credential.token });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { actor: Record<string, unknown>; handle: string };
    expect(body.handle).toBe('moonfox');
    expect(body.actor).toMatchObject({
      kind: 'agent',
      memberId: member.id,
      credentialId: credential.id,
      role: 'member',
      communityId: 'raidguild',
    });
    expect(body.actor.scopes).toEqual(['read', 'listings:write', 'negotiate', 'decide']);
    expect(h.audit()).toHaveLength(0);
  });

  it('resolves a web session from a bearer mms_ token; the API ignores the mm_session cookie (review S11)', async () => {
    const h = setup();
    const member = seedMember(h);
    const session = seedCredential(h, member, { kind: 'web_session' });
    const viaCookie = await h.request('GET', '/probe/whoami', { cookie: session.token });
    await expectEnvelope(viaCookie, 401, 'unauthorized');
    const viaBearer = await h.request('GET', '/probe/whoami', { token: session.token });
    expect(viaBearer.status).toBe(200);
    expect(((await viaBearer.json()) as { actor: { kind: string } }).actor.kind).toBe('web');
  });

  it('refuses missing, malformed and unknown credentials with 401 unauthorized and no audit row', async () => {
    const h = setup();
    seedAgent(h);
    await expectEnvelope(await h.request('GET', '/probe/whoami'), 401, 'unauthorized');
    await expectEnvelope(
      await h.request('GET', '/probe/whoami', { headers: { authorization: 'Basic abc' } }),
      401,
      'unauthorized',
    );
    await expectEnvelope(
      await h.request('GET', '/probe/whoami', { headers: { authorization: 'Bearer not-a-token' } }),
      401,
      'unauthorized',
    );
    await expectEnvelope(
      await h.request('GET', '/probe/whoami', { token: `mmk_${'A'.repeat(43)}` }),
      401,
      'unauthorized',
    );
    await expectEnvelope(
      await h.request('GET', '/probe/whoami', { cookie: `mms_${'B'.repeat(43)}` }),
      401,
      'unauthorized',
    );
    expect(h.audit()).toHaveLength(0);
  });

  it('refuses a revoked credential with 401 credential_revoked and audits it for admins', async () => {
    const h = setup();
    const { member, credential } = seedAgent(h, { revokedAt: T0 - 1000 });
    const res = await h.request('GET', '/probe/whoami', { token: credential.token });
    const body = await expectEnvelope(res, 401, 'credential_revoked');
    const rows = h.audit();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'credential.refused_revoked',
      visibility: 'admin',
      subjectKind: 'credential',
      subjectId: credential.id,
      actorKind: 'agent',
      actorMemberId: member.id,
      actorCredentialId: credential.id,
      requestId: body.request_id,
      at: T0,
    });
    expect(JSON.stringify(rows[0]!.detail)).not.toContain(credential.token);
  });

  it('refuses a disabled credential with 403 credential_disabled and audits it', async () => {
    const h = setup();
    const { credential } = seedAgent(h, { disabledAt: T0 - 1000 });
    await expectEnvelope(
      await h.request('GET', '/probe/whoami', { token: credential.token }),
      403,
      'credential_disabled',
    );
    const rows = h.audit();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'credential.refused_disabled', visibility: 'admin' });
  });

  it('refuses an expired credential with 401 unauthorized, including at the exact expiry instant', async () => {
    const h = setup();
    const { credential } = seedAgent(h, { kind: 'web_session', expiresAt: T0 + 60_000 });
    const ok = await h.request('GET', '/probe/whoami', { token: credential.token });
    expect(ok.status).toBe(200);
    h.clock.set(T0 + 60_000);
    await expectEnvelope(
      await h.request('GET', '/probe/whoami', { token: credential.token }),
      401,
      'unauthorized',
    );
    const rows = h.audit();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'credential.refused_expired',
      visibility: 'admin',
      actorKind: 'web',
      at: T0 + 60_000,
    });
  });

  it('revoked wins over disabled and expired', async () => {
    const h = setup();
    const { credential } = seedAgent(h, {
      revokedAt: T0 - 3,
      disabledAt: T0 - 2,
      expiresAt: T0 - 1,
    });
    await expectEnvelope(
      await h.request('GET', '/probe/whoami', { token: credential.token }),
      401,
      'credential_revoked',
    );
    expect(h.audit().map((a) => a.action)).toEqual(['credential.refused_revoked']);
  });

  it('refuses a member in pending_handle with 403 insufficient_scope, unless the route allows it', async () => {
    const h = setup();
    const member = seedMember(h, { status: 'pending_handle' });
    const session = seedCredential(h, member, { kind: 'web_session' });
    await expectEnvelope(
      await h.request('GET', '/probe/whoami', { token: session.token }),
      403,
      'insufficient_scope',
    );
    const allowed = await h.request('GET', '/probe/pending', { token: session.token });
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({ status: 'pending_handle' });
  });

  it('does not find a credential of another community', async () => {
    const other = createHarness({ config: { communityId: 'other' } });
    const { credential } = seedAgent(other);
    const h = setup();
    seedAgent(h);
    await expectEnvelope(
      await h.request('GET', '/probe/whoami', { token: credential.token }),
      401,
      'unauthorized',
    );
  });
});

describe('[foundation] requireScope (T038, research R7)', () => {
  it('answers 403 insufficient_scope when a scope is missing, and passes when held', async () => {
    const h = setup();
    const { credential } = seedAgent(h, { scopes: ['read'] });
    await expectEnvelope(
      await h.request('GET', '/probe/negotiate', { token: credential.token }),
      403,
      'insufficient_scope',
    );
    const withScope = seedAgent(h, { scopes: ['read', 'negotiate'] }).credential;
    expect((await h.request('GET', '/probe/negotiate', { token: withScope.token })).status).toBe(
      200,
    );
  });

  it('counts admin only when the member role is admin', async () => {
    const h = setup();
    const memberWithAdminScope = seedAgent(h, {
      scopes: ['read', 'admin'],
      role: 'member',
    }).credential;
    await expectEnvelope(
      await h.request('GET', '/probe/admin', { token: memberWithAdminScope.token }),
      403,
      'insufficient_scope',
    );
    const whoami = await h.request('GET', '/probe/whoami', { token: memberWithAdminScope.token });
    expect(((await whoami.json()) as { actor: { scopes: string[] } }).actor.scopes).toEqual([
      'read',
    ]);

    const adminWithoutScope = seedAgent(h, { scopes: ['read'], role: 'admin' }).credential;
    await expectEnvelope(
      await h.request('GET', '/probe/admin', { token: adminWithoutScope.token }),
      403,
      'insufficient_scope',
    );

    const admin = seedAgent(h, { scopes: ['read', 'admin'], role: 'admin' }).credential;
    expect((await h.request('GET', '/probe/admin', { token: admin.token })).status).toBe(200);
  });
});
