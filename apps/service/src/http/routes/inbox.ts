import { AckRequest, AckResult, InboxPage } from '@mm/contracts';
import { ack, readInbox } from '@mm/core';
import { authenticate, requireScope } from '../auth.js';
import { runCheckin, runMutation } from '../mutation.js';
import { createRoute, z } from '../openapi.js';
import { asTyped, BEARER, errorResponses, result } from '../routeKit.js';
import type { RouteRegistrar } from './index.js';

const acknowledge = createRoute({
  method: 'post',
  path: '/v1/inbox/ack',
  tags: ['inbox'],
  summary:
    'Mark events received and optionally owner-notified (FR-033, FR-034). Changes nothing else; never approves.',
  security: [{ bearerAuth: ['read'] }],
  middleware: [authenticate, requireScope('read')] as const,
  request: {
    body: { content: { 'application/json': { schema: AckRequest } }, required: true },
  },
  responses: {
    200: { description: 'OK', content: { 'application/json': { schema: AckResult } } },
    ...errorResponses(401, 403, 422),
  },
});

const read = createRoute({
  method: 'get',
  path: '/v1/inbox',
  tags: ['inbox'],
  summary: 'Events after a cursor, in creation order (FR-032). Repeats are harmless.',
  security: BEARER,
  middleware: [authenticate, requireScope('read')] as const,
  request: {
    query: z.object({
      after: z.coerce
        .number()
        .int()
        .min(0)
        .optional()
        .openapi({ description: 'Last seq already processed' }),
      limit: z.coerce.number().int().min(1).max(100).optional(),
    }),
  },
  responses: {
    200: { description: 'OK', content: { 'application/json': { schema: InboxPage } } },
    ...errorResponses(401, 403, 422, 429),
  },
});

/**
 * T062: `GET /v1/inbox` through the check-in runner (`checkins_per_minute`). It writes only
 * `first_delivered_at` and never commits negotiation state. T090: `POST /v1/inbox/ack` through the
 * mutation runner without a rate key (an acknowledgement is receipt bookkeeping; FR-033).
 */
export const registerInboxRoutes: RouteRegistrar = (app) => {
  app.openapi(read, (c) => {
    const q = c.req.valid('query');
    return asTyped(
      runCheckin(c, (uow, actor, ctx) =>
        result(readInbox(uow, actor, { after: q.after, limit: q.limit }, ctx.now), 200),
      ),
    );
  });

  app.openapi(acknowledge, (c) => {
    const body = c.req.valid('json');
    return asTyped(
      runMutation(c, {}, (uow, actor, ctx) => result(ack(uow, actor, body, ctx.now), 200)),
    );
  });
};
