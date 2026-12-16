import { afterEach, describe, expect, it } from 'vitest';
import { admin } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { MINUTE } from '../support/clock.js';
import { issueInvite } from '../support/identity.js';
import { launchToken } from '../support/portal.js';
import { WEB_IDENTITY, WebBrowser } from '../support/web.js';
import { GUEST_LIMITS } from '../../apps/service/src/web/guestLimits.js';
import { MAX_BODY_BYTES } from '../../apps/service/src/http/app.js';

/**
 * MVP review 2026-11-09, S7: the flows that run before a credential exists are bounded per client
 * address, `/signin` also per target e-mail, and every request body is capped.
 */

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

// Behind the one trusted proxy: the proxy appends the peer address, so it is the last entry; anything
// before it is client-supplied (review F2).
const from = (ip: string) => ({ headers: { 'X-Forwarded-For': `198.18.0.1, ${ip}` } });

describe('[US2] guest flows are rate limited', () => {
  it('caps sign-in links per e-mail: the fourth request in 15 minutes sends nothing and answers the same', async () => {
    t = await createTestApp({ config: { TRUST_PROXY: true } });
    const root = admin(t, { handle: 'overseer' });
    const invite = await issueInvite(root);
    const joined = new WebBrowser(t);
    await joined.submit(WEB_IDENTITY.join, {
      code: invite.code,
      handle: 'moonfox',
      email: 'moon@example.test',
    });
    t.mailer.clear();

    const texts: string[] = [];
    for (let i = 0; i < GUEST_LIMITS.signin_email + 2; i += 1) {
      // Different addresses and casing: the cap follows the e-mail, not the client.
      const res = await new WebBrowser(t).submit(
        WEB_IDENTITY.signin,
        { email: i % 2 ? 'Moon@Example.test' : 'moon@example.test' },
        from(`198.51.100.${i}`),
      );
      expect(res.status).toBe(200);
      texts.push(res.text);
    }
    expect(new Set(texts).size).toBe(1);
    expect(t.mailer.sent).toHaveLength(GUEST_LIMITS.signin_email);
    expect(t.count('magic_link_tokens', "purpose = 'sign_in'")).toBe(GUEST_LIMITS.signin_email);

    // The next window allows links again.
    t.clock.advance(15 * MINUTE);
    await new WebBrowser(t).submit(WEB_IDENTITY.signin, { email: 'moon@example.test' });
    expect(t.mailer.sent).toHaveLength(GUEST_LIMITS.signin_email + 1);
  });

  it('caps sign-in attempts per client address with 429 and Retry-After; another address is unaffected', async () => {
    t = await createTestApp({ config: { TRUST_PROXY: true } });
    for (let i = 0; i < GUEST_LIMITS.signin_ip; i += 1) {
      const res = await new WebBrowser(t).submit(
        WEB_IDENTITY.signin,
        { email: `nobody${i}@example.test` },
        from('203.0.113.7'),
      );
      expect(res.status).toBe(200);
    }
    const over = await new WebBrowser(t).submit(
      WEB_IDENTITY.signin,
      { email: 'nobody@example.test' },
      from('203.0.113.7'),
    );
    expect(over.status).toBe(429);
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(over.headers.get('cache-control')).toBe('no-store');
    const other = await new WebBrowser(t).submit(
      WEB_IDENTITY.signin,
      { email: 'nobody@example.test' },
      from('203.0.113.8'),
    );
    expect(other.status).toBe(200);
  });

  it('caps join, link and Portal callback attempts per client address', async () => {
    t = await createTestApp({ config: { TRUST_PROXY: true } });
    const ip = from('192.0.2.9');
    for (let i = 0; i < GUEST_LIMITS.join_ip; i += 1) {
      const res = await new WebBrowser(t).submit(
        WEB_IDENTITY.join,
        { code: 'nope', handle: `h${i}`, email: `a${i}@example.test` },
        ip,
      );
      expect(res.status).not.toBe(429);
    }
    expect(
      (
        await new WebBrowser(t).submit(
          WEB_IDENTITY.join,
          { code: 'nope', handle: 'hx', email: 'ax@example.test' },
          ip,
        )
      ).status,
    ).toBe(429);

    for (let i = 0; i < GUEST_LIMITS.link_ip; i += 1) {
      const res = await new WebBrowser(t).submit(
        WEB_IDENTITY.authLink,
        { token: 'x'.repeat(43) },
        ip,
      );
      expect(res.status).toBe(410);
    }
    expect(
      (await new WebBrowser(t).submit(WEB_IDENTITY.authLink, { token: 'x'.repeat(43) }, ip)).status,
    ).toBe(429);

    for (let i = 0; i < GUEST_LIMITS.portal_ip; i += 1) {
      const res = await new WebBrowser(t).get(`${WEB_IDENTITY.portalCallback}?token=bad`, {
        follow: false,
        ...ip,
      });
      expect(res.status).toBe(303);
    }
    const over = await new WebBrowser(t).get(`${WEB_IDENTITY.portalCallback}?token=bad`, {
      follow: false,
      ...ip,
    });
    expect(over.status).toBe(429);
    // A valid launch from another address still works.
    const fine = await new WebBrowser(t).get(
      `${WEB_IDENTITY.portalCallback}?token=${await launchToken(t)}`,
      { follow: false, ...from('192.0.2.10') },
    );
    expect(fine.status).toBe(303);
  });
});

describe('[foundation] request bodies are capped', () => {
  it('refuses a body over the cap with 413 payload_too_large on the API and the web alike', async () => {
    t = await createTestApp({ config: { TRUST_PROXY: true } });
    const big = 'a'.repeat(MAX_BODY_BYTES + 1);
    const api = await t.request('POST', '/v1/listings', {
      body: { description: big },
      idempotencyKey: 'k1',
    });
    expect(api.status).toBe(413);
    expect(api.data).toMatchObject({ code: 'payload_too_large' });
    const web = await new WebBrowser(t).submit(WEB_IDENTITY.signin, { email: big });
    expect(web.status).toBe(413);
    // Just under the cap is read normally (and then refused for what it says, not its size).
    const under = await t.request('POST', '/v1/listings', {
      body: { description: 'a'.repeat(MAX_BODY_BYTES - 200) },
      idempotencyKey: 'k2',
    });
    expect(under.status).toBe(401);
  });
});
