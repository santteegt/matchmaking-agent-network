import { describe, expect, it } from 'vitest';
import { csrfMatches, csrfToken } from '../../apps/service/src/web/csrf.js';
import { Untrusted } from '../../apps/service/src/web/components/Untrusted.js';

describe('[US2] web helpers', () => {
  it('Untrusted labels member text and escapes markup (FR-035)', () => {
    const html = String(
      Untrusted({ handle: 'quietoak', text: '<script>alert(1)</script> & "quotes"' }),
    );
    expect(html).toContain('Written by @quietoak, not by the service');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('class="untrusted"');
  });

  it('derives the CSRF token as base64url HMAC-SHA256 of the session token and compares it', () => {
    const token = 'mms_example';
    const csrf = csrfToken(token);
    expect(csrf).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(csrfToken(token)).toBe(csrf);
    expect(csrfToken('mms_other')).not.toBe(csrf);
    expect(csrfMatches(token, csrf)).toBe(true);
    expect(csrfMatches(token, undefined)).toBe(false);
    expect(csrfMatches(token, '')).toBe(false);
    expect(csrfMatches(token, `${csrf}x`)).toBe(false);
    expect(csrfMatches('mms_other', csrf)).toBe(false);
  });
});
