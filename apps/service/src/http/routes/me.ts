import { ErrorSchema, Me, SKILL_VERSION } from '@mm/contracts';
import { isDomainError } from '@mm/core';
import { identityUow, me } from '../../identityCore.js';
import { isoOrNull } from '../../identityContext.js';
import { authenticate } from '../auth.js';
import { createRoute } from '../openapi.js';
import type { RouteRegistrar } from './index.js';

const route = createRoute({
  method: 'get',
  path: '/v1/me',
  tags: ['onboarding'],
  summary: 'Who the caller is (handle, credential, scopes). Never returns real identity.',
  // Required scopes go in the `bearerAuth` array (valid OpenAPI 3.1 for non-OAuth schemes); the
  // skill renderer prints them. An empty array means any valid credential.
  security: [{ bearerAuth: [] }],
  middleware: [authenticate],
  responses: {
    200: { description: 'OK', content: { 'application/json': { schema: Me } } },
    401: {
      description: 'Missing, unknown, revoked or expired credential',
      content: { 'application/json': { schema: ErrorSchema } },
    },
    403: {
      description: 'Disabled credential, or a member who has not chosen a handle yet',
      content: { 'application/json': { schema: ErrorSchema } },
    },
  },
});

/**
 * `GET /v1/me` (tasks T078; FR-004, FR-006): any valid credential. Returns the handle, community,
 * role, the calling credential, the configured limits and the skill version; never an identity field
 * (no e-mail, Discord handle or Portal subject).
 */
export const meRoutes: RouteRegistrar = (app, deps) => {
  app.openapi(route, (c) => {
    const actor = c.get('actor');
    const result = deps.repository.transactions.read((uow) =>
      me(identityUow(uow), actor, { limits: deps.config.limits, skillVersion: SKILL_VERSION }),
    );
    if (isDomainError(result)) throw result;
    const { credential } = result;
    return c.json(
      {
        handle: result.handle,
        community_id: result.communityId,
        role: result.role,
        credential: {
          id: credential.id,
          kind: credential.kind,
          label: credential.label,
          prefix: credential.tokenPrefix,
          scopes: credential.scopes,
          last_checkin_at: isoOrNull(credential.lastCheckinAt),
          revoked_at: isoOrNull(credential.revokedAt),
          disabled_at: isoOrNull(credential.disabledAt),
        },
        limits: result.limits,
        skill_version: result.skillVersion,
      },
      200,
    );
  });
};
