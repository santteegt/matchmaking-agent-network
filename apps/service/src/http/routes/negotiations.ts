import { Negotiation, NegotiationOpen, NegotiationStatus, NegotiationSummary } from '@mm/contracts';
import { getNegotiation, listNegotiations, openNegotiation } from '@mm/core';
import { authenticate, requireScope } from '../auth.js';
import { runMutation } from '../mutation.js';
import { createRoute, z } from '../openapi.js';
import {
  asTyped,
  BEARER,
  errorResponses,
  negotiationSettings,
  result,
  runRead,
  useCaseContext,
} from '../routeKit.js';
import type { RouteRegistrar } from './index.js';

export const NegotiationParams = z.object({
  negotiationId: z.string().openapi({ param: { name: 'negotiationId', in: 'path' } }),
});

const list = createRoute({
  method: 'get',
  path: '/v1/negotiations',
  tags: ['negotiations'],
  summary: "The caller's negotiations.",
  security: BEARER,
  middleware: [authenticate, requireScope('read')] as const,
  request: {
    query: z.object({
      status: NegotiationStatus.optional(),
      active: z.enum(['true', 'false']).optional(),
    }),
  },
  responses: {
    200: {
      description: 'OK',
      content: {
        'application/json': { schema: z.object({ items: z.array(NegotiationSummary) }) },
      },
    },
    ...errorResponses(401, 403, 422),
  },
});

const open = createRoute({
  method: 'post',
  path: '/v1/negotiations',
  tags: ['negotiations'],
  summary:
    'Open a private negotiation on a listing (FR-016), optionally with version 1 and a first message. Scope negotiate.',
  description:
    'Refused with 422 guard_violation (rule) when the terms change currency, repeat the live current version, or move the price beyond GUARD_PRICE_FACTOR.',
  security: BEARER,
  middleware: [authenticate, requireScope('negotiate')] as const,
  request: {
    body: { required: true, content: { 'application/json': { schema: NegotiationOpen } } },
  },
  responses: {
    201: { description: 'Created', content: { 'application/json': { schema: Negotiation } } },
    ...errorResponses(401, 403, 404, 409, 422, 429),
  },
});

const getOne = createRoute({
  method: 'get',
  path: '/v1/negotiations/{negotiationId}',
  tags: ['negotiations'],
  summary:
    'Participant view (versions, messages, endorsements, decisions). 404 for non-participants.',
  security: BEARER,
  middleware: [authenticate, requireScope('read')] as const,
  request: { params: NegotiationParams },
  responses: {
    200: { description: 'OK', content: { 'application/json': { schema: Negotiation } } },
    ...errorResponses(401, 403, 404),
  },
});

/** T058: `GET/POST /v1/negotiations`, `GET /v1/negotiations/{negotiationId}` (reads never write). */
export const registerNegotiationRoutes: RouteRegistrar = (app, deps) => {
  app.openapi(list, (c) => {
    const q = c.req.valid('query');
    return asTyped(
      runRead(c, (uow, now) =>
        listNegotiations(
          uow,
          c.get('actor'),
          {
            status: q.status,
            active: q.active === undefined ? undefined : q.active === 'true',
          },
          now,
        ),
      ),
    );
  });

  app.openapi(open, (c) => {
    const body = c.req.valid('json');
    return asTyped(
      runMutation(c, { rateLimit: { key: 'turns_per_hour' } }, (uow, actor, ctx) =>
        result(
          openNegotiation(uow, actor, body, negotiationSettings(deps), useCaseContext(deps, ctx)),
          201,
        ),
      ),
    );
  });

  app.openapi(getOne, (c) => {
    const { negotiationId } = c.req.valid('param');
    return asTyped(
      runRead(c, (uow, now) => getNegotiation(uow, c.get('actor'), negotiationId, now)),
    );
  });
};
