import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Supply chain pin (MVP review 2026-11-09, S16): the vendored htmx is identified by its content,
 * not only by its banner. A changed file fails here until the hash below is updated on purpose.
 *
 * To upgrade htmx: download `htmx.org@<version>/dist/htmx.min.js` from the npm registry (or the
 * jsDelivr mirror of that package), compare it with the upstream file, copy it to
 * `apps/service/static/htmx.min.js`, run `shasum -a 256` on it and paste the hex here together
 * with the new version.
 */
const HTMX_VERSION = '2.0.4';
const HTMX_SHA256 = 'e209dda5c8235479f3166defc7750e1dbcd5a5c1808b7792fc2e6733768fb447';

describe('[foundation] vendored htmx', () => {
  it(`is exactly htmx ${HTMX_VERSION} (sha256 pinned)`, () => {
    const file = resolve(__dirname, '../../apps/service/static/htmx.min.js');
    const bytes = readFileSync(file);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(HTMX_SHA256);
    expect(bytes.toString('utf8')).toContain(`version:"${HTMX_VERSION}"`);
  });
});
