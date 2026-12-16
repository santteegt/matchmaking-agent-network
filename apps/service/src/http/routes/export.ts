import { MemberExport } from '@mm/contracts';
import { exportMember } from '@mm/core';
import { authenticate, requireScope } from '../auth.js';
import { JSON_CONTENT_TYPE, stamp } from '../errors.js';
import { createRoute } from '../openapi.js';
import { asTyped, errorResponses, useCaseContext } from '../routeKit.js';
import type { RouteRegistrar } from './index.js';

const route = createRoute({
  method: 'get',
  path: '/v1/export',
  tags: ['deals'],
  summary: 'Member self-export as one JSON document (FR-043).',
  security: [{ bearerAuth: ['read'] }],
  middleware: [authenticate, requireScope('read')] as const,
  responses: {
    200: { description: 'OK', content: { 'application/json': { schema: MemberExport } } },
    ...errorResponses(401, 403),
  },
});

/**
 * T100: `GET /v1/export`. One transaction gives a consistent snapshot; it is an immediate one
 * because the export is audited (`member.export`) and that row is its only write.
 */
export const exportRoutes: RouteRegistrar = (app, deps) => {
  app.openapi(route, (c) => {
    const body = deps.repository.transactions.immediate((uow) =>
      exportMember(
        uow,
        c.get('actor'),
        deps.config.communityId,
        useCaseContext(deps, { requestId: c.get('requestId'), now: deps.clock.now() }),
      ),
    );
    stamp(c);
    return asTyped(c.body(JSON.stringify(body), 200, { 'Content-Type': JSON_CONTENT_TYPE }));
  });
};
