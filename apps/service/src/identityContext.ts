import type { IdentityContext } from './identityCore.js';
import type { AppDeps } from './http/context.js';

/** The use-case context for one request: injected facilities plus the identity configuration. */
export function identityContext(
  deps: Pick<AppDeps, 'config' | 'clock' | 'ids' | 'hasher'>,
  requestId?: string | null,
): IdentityContext {
  const { config } = deps;
  return {
    deps: { clock: deps.clock, ids: deps.ids, hasher: deps.hasher },
    config: {
      adminPortalSubjects: config.adminPortalSubjects,
      adminEmails: config.adminEmails,
      defaultMaxCredentials: config.defaultMaxCredentials,
      appBaseUrl: `${config.publicOrigin}${config.basePath}`,
    },
    requestId: requestId ?? null,
  };
}

/** ISO 8601 with milliseconds, the way the API renders timestamps. */
export const iso = (ms: number): string => new Date(ms).toISOString();
export const isoOrNull = (ms: number | null): string | null => (ms === null ? null : iso(ms));
