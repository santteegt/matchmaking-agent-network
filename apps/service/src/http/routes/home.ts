import { Home, SKILL_VERSION } from '@mm/contracts';
import { home } from '@mm/core';
import { authenticate, requireScope } from '../auth.js';
import { runCheckin } from '../mutation.js';
import { createRoute } from '../openapi.js';
import { asTyped, errorResponses, ok } from '../routeKit.js';
import type { RouteRegistrar } from './index.js';

const route = createRoute({
  method: 'get',
  path: '/v1/home',
  tags: ['inbox'],
  summary:
    'Check-in summary (FR-031). Counts as a check-in for rate limiting; updates last check-in time.',
  security: [{ bearerAuth: ['read'] }],
  middleware: [authenticate, requireScope('read')] as const,
  responses: {
    200: { description: 'OK', content: { 'application/json': { schema: Home } } },
    ...errorResponses(401, 403, 429),
  },
});

/**
 * `GET /v1/home` (tasks T090): the check-in summary through the check-in runner
 * (`checkins_per_minute`). Its only write is the credential's check-in bookkeeping.
 */
export const homeRoutes: RouteRegistrar = (app, deps) => {
  app.openapi(route, (c) =>
    asTyped(
      runCheckin(c, (uow, actor, ctx) =>
        ok(
          home(uow, actor, { skillVersion: SKILL_VERSION, limits: deps.config.limits }, ctx.now),
          200,
        ),
      ),
    ),
  );
};
