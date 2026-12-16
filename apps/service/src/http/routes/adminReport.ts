import { PilotReport, PilotReportQuery } from '@mm/contracts';
import { pilotReport } from '@mm/core';
import { authenticate, requireScope } from '../auth.js';
import { createRoute } from '../openapi.js';
import { asTyped, errorResponses, runRead } from '../routeKit.js';
import type { RouteRegistrar } from './index.js';

const route = createRoute({
  method: 'get',
  path: '/v1/admin/report',
  tags: ['admin'],
  summary: 'Pilot metrics computed from audit and events (SC-003, SC-006).',
  security: [{ bearerAuth: ['admin'] }],
  middleware: [authenticate, requireScope('admin')] as const,
  request: { query: PilotReportQuery },
  responses: {
    200: { description: 'OK', content: { 'application/json': { schema: PilotReport } } },
    ...errorResponses(401, 403, 422),
  },
});

/** T122: `GET /v1/admin/report`, a read over the audit trail, events, decisions and deals. */
export const adminReportRoutes: RouteRegistrar = (app) => {
  app.openapi(route, (c) => {
    const { since } = c.req.valid('query');
    return asTyped(runRead(c, (uow) => pilotReport(uow, c.get('actor'), since)));
  });
};
