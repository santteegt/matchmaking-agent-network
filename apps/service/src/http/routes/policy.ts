import { Policy, PolicyPut } from '@mm/contracts';
import { getPolicy, setPolicy } from '@mm/core';
import { authenticate, requireScope } from '../auth.js';
import { runMutation } from '../mutation.js';
import { createRoute, z } from '../openapi.js';
import { asTyped, errorResponses, result, runRead, useCaseContext } from '../routeKit.js';
import type { RouteRegistrar } from './index.js';

const ListingParams = z.object({
  listingId: z.string().openapi({ param: { name: 'listingId', in: 'path' } }),
});

const read = createRoute({
  method: 'get',
  path: '/v1/listings/{listingId}/policy',
  tags: ['listings'],
  summary:
    "The caller's own private policy for this listing (FR-012). 404 if the caller has none; never returns another member's policy, to admins either.",
  security: [{ bearerAuth: ['read'] }],
  middleware: [authenticate, requireScope('read')] as const,
  request: { params: ListingParams },
  responses: {
    200: { description: 'OK', content: { 'application/json': { schema: Policy } } },
    ...errorResponses(401, 403, 404),
  },
});

const put = createRoute({
  method: 'put',
  path: '/v1/listings/{listingId}/policy',
  tags: ['listings'],
  summary:
    "Set the caller's private policy (owner of the listing, or a counterparty's own limits). Scope listings:write.",
  security: [{ bearerAuth: ['listings:write'] }],
  middleware: [authenticate, requireScope('listings:write')] as const,
  request: {
    params: ListingParams,
    body: { required: true, content: { 'application/json': { schema: PolicyPut } } },
  },
  responses: {
    200: { description: 'OK', content: { 'application/json': { schema: Policy } } },
    ...errorResponses(401, 403, 404, 422),
  },
});

/** T100: `GET` and `PUT /v1/listings/{listingId}/policy`; values reach only their owner (FR-012). */
export const policyRoutes: RouteRegistrar = (app, deps) => {
  app.openapi(read, (c) =>
    asTyped(runRead(c, (uow) => getPolicy(uow, c.get('actor'), c.req.valid('param').listingId))),
  );
  app.openapi(put, (c) => {
    const { listingId } = c.req.valid('param');
    const body = c.req.valid('json');
    return asTyped(
      runMutation(c, {}, (uow, actor, ctx) =>
        result(setPolicy(uow, actor, listingId, body, useCaseContext(deps, ctx)), 200),
      ),
    );
  });
};
