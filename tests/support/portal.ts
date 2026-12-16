import {
  signLaunchToken,
  type LaunchTokenOptions,
} from '../../apps/service/src/dev/launchToken.js';
import type { TestApp } from './app.js';

/**
 * Portal launch tokens for tests (tasks T064). `signLaunchToken` is the service's own signer
 * (`apps/service/src/dev/launchToken.ts`, shared with the `portal:dev-token` CLI of T124): HS256 with
 * defaults `typ: "portal_module_launch"`, `aud` and `moduleSlug` = the module slug, `iss` = the Portal
 * issuer, `sub: "user:13"`, a random `jti`, `iat` now, `exp` now + 120 s, and overrides for the secret,
 * the algorithm and every claim.
 */
export { signLaunchToken, type LaunchTokenOptions };

/** A launch token signed for the test app: its secret, issuer and slug, and its fake clock as "now". */
export function launchToken(t: TestApp, overrides: LaunchTokenOptions = {}): Promise<string> {
  return signLaunchToken({
    secret: t.config.portal!.launchSecret,
    issuer: t.config.portal!.issuer,
    moduleSlug: t.config.portal!.moduleSlug,
    now: Math.floor(t.clock.now() / 1000),
    ...overrides,
  });
}
