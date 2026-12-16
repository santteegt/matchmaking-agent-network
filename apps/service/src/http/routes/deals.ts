import { Deal } from '@mm/contracts';
import { listDeals } from '@mm/core';
import { authenticate, requireScope } from '../auth.js';
import { createRoute, z } from '../openapi.js';
import { asTyped, BEARER, errorResponses, runRead } from '../routeKit.js';
import type { RouteRegistrar } from './index.js';

const list = createRoute({
  method: 'get',
  path: '/v1/deals',
  tags: ['deals'],
  summary: 'Deals the caller is party to (FR-029, FR-029a).',
  security: BEARER,
  middleware: [authenticate, requireScope('read')] as const,
  responses: {
    200: {
      description: 'OK',
      content: { 'application/json': { schema: z.object({ items: z.array(Deal) }) } },
    },
    ...errorResponses(401, 403),
  },
});

/** T062: `GET /v1/deals`; the counterparty contact is read live (FR-029a). */
export const registerDealRoutes: RouteRegistrar = (app) => {
  app.openapi(list, (c) => asTyped(runRead(c, (uow) => listDeals(uow, c.get('actor')))));
};
