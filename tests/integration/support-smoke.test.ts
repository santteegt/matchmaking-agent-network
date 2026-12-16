import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SKILL_VERSION } from '@mm/contracts';
import { admin, agent, csrfFor, webMember } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { DAY } from '../support/clock.js';

/**
 * Test-support smoke test (T017): the harness itself works, so a failing acceptance test points at
 * the product and not at the support code.
 */
describe('[foundation] test support', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp();
  });

  afterEach(async () => {
    await t.close();
  });

  it('serves /healthz with X-Skill-Version', async () => {
    const res = await t.request('GET', '/healthz');
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ ok: true });
    expect(res.headers.get('x-skill-version')).toBe(SKILL_VERSION);
  });

  it('creates actors directly in the database with hashed tokens', () => {
    const seller = agent(t, { handle: 'moonfox', contactAfterDeal: 'moonfox on signal' });
    const buyer = agent(t, { handle: 'quietoak' });
    const web = webMember(t, { handle: 'brightfin' });
    const root = admin(t, { handle: 'overseer' });

    expect(t.count('members')).toBe(4);
    expect(t.count('credentials')).toBe(4);
    expect(seller.token).toMatch(/^mmk_[A-Za-z0-9_-]{43}$/);
    expect(web.token).toMatch(/^mms_[A-Za-z0-9_-]{43}$/);

    const row = t.row<{ token_hash: string; token_prefix: string; scopes: string; kind: string }>(
      'SELECT token_hash, token_prefix, scopes, kind FROM credentials WHERE id = ?',
      seller.credentialId,
    );
    expect(row?.token_hash).toBe(t.hasher.sha256Hex(seller.token));
    expect(row?.token_prefix).toBe(seller.token.slice(0, 8));
    expect(row?.kind).toBe('agent');
    expect(JSON.parse(row?.scopes ?? '[]')).toEqual([
      'read',
      'listings:write',
      'negotiate',
      'decide',
    ]);

    expect(t.row("SELECT contact_after_deal AS c FROM members WHERE handle = 'moonfox'")?.c).toBe(
      'moonfox on signal',
    );
    expect(t.row("SELECT role FROM members WHERE handle = 'overseer'")?.role).toBe('admin');
    expect(
      JSON.parse(t.row('SELECT scopes FROM credentials WHERE id = ?', root.credentialId)?.scopes),
    ).toContain('admin');
    const session = t.row<{ kind: string; expires_at: number }>(
      'SELECT kind, expires_at FROM credentials WHERE id = ?',
      web.credentialId,
    );
    expect(session?.kind).toBe('web_session');
    expect((session?.expires_at ?? 0) - t.clock.now()).toBe(12 * 3_600_000);
    expect(web.csrf).toBe(csrfFor(web.token));
    expect(buyer.memberId).not.toBe(seller.memberId);
  });

  it('drives time with the fake clock', () => {
    const start = t.clock.now();
    t.clock.advance(DAY);
    expect(t.clock.now() - start).toBe(DAY);
    t.clock.set('2026-12-01T00:00:00Z');
    expect(t.clock.iso()).toBe('2026-12-01T00:00:00.000Z');
  });

  it('removes the database file on close', async () => {
    const other = await createTestApp();
    expect(existsSync(other.dbPath)).toBe(true);
    await other.close();
    expect(existsSync(other.dbPath)).toBe(false);
  });
});
